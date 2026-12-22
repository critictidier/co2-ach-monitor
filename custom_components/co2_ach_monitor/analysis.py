"""Convert Recorder events to WebSocket and sensor results off the event loop."""

from heapq import merge
from itertools import groupby, pairwise
from math import ceil, fsum
from operator import itemgetter
from statistics import quantiles

from .const import GATES
from .math_engine import (
    calculate_average_ach,
    calculate_ventilation_heat_loss,
    detect_decay_windows,
    fit_exponential_decay,
    time_mean,
    time_mean_and_coverage,
)

_MINUTE_MS = 60000
_DAY_MS = 86400000
_MAX_CHART_POINTS = 720


def volume_info(config):
    """Distinguish the sampled volume from the air volume being ventilated."""
    rooms = config["rooms"]
    total = fsum(room["volume_m3"] for room in rooms)
    building = config.get("building_volume_m3")
    return {
        "building_volume_m3": building,
        "room_volume_total_m3": total,
        "effective_volume_m3": building if building is not None else total,
        "partial_coverage_warning": building is None and len(rooms) == 1 and total < 50,
    }


def outdoor_baseline(points, start, end, fallback, outdoor_source_type):
    """Choose a baseline independently for each selection, day or wind spell."""
    mean, covered = time_mean_and_coverage(points or [], start, end)
    duration = end - start
    use_mean = mean is not None and covered >= duration / 4
    return {
        "baseline_ppm": mean if use_mean else fallback,
        "baseline_source": outdoor_source_type if use_mean else "fallback",
        "outdoor_coverage_pct": min(100.0, 100 * covered / duration)
        if points is not None
        else None,
    }


def _hourly_outdoor(points, start_ms, end_ms):
    """Clip the first hour and stop each model value at the next UTC hour."""
    result = []
    stop = None
    for ts, ppm in points:
        if stop is not None and stop < ts:
            result.append([stop, None])
        result.append([max(start_ms, ts), ppm])
        stop = ts + 3600000
    if stop is not None and stop < end_ms:
        result.append([stop, None])
    return result


def _chart_points(points, start_ms, end_ms):
    """Thin a dense [ms, value] step function for drawing.

    Each bucket holds its time-weighted mean, so means that clients derive from
    the chart still agree. Outages keep their exact limits, as do the first and
    last measurement of every uninterrupted stretch.
    """
    if len(points) <= _MAX_CHART_POINTS:
        return points
    span = end_ms - start_ms
    if span <= 3 * _DAY_MS:
        width = 2 * _MINUTE_MS
    elif span <= 10 * _DAY_MS:
        width = 5 * _MINUTE_MS
    else:
        width = max(15 * _MINUTE_MS, ceil(span / 2880))
    # Short intervals keep as much detail as the limit allows.
    width = min(width, max(1, ceil(span / _MAX_CHART_POINTS)))
    result = []
    for missing, group in groupby(points, key=lambda point: point[1] is None):
        if missing:
            result.extend(group)
        else:
            result.extend(_bucket_means(list(group), start_ms, width))
    return result if len(result) < len(points) else points


def _bucket_means(points, start_ms, width):
    """Average one uninterrupted stretch without its exact first and last point."""
    pieces = []  # Start, end, value. Split where a state crosses into another bucket.
    for (ts, value), (following, _) in pairwise(points[1:]):
        edge = ts + width - (ts - start_ms) % width
        whole = following - (following - start_ms) % width
        # A state held over several buckets needs only one point for all of them.
        limits = (ts, min(edge, following), max(min(edge, following), whole), following)
        pieces.extend((a, b, value) for a, b in pairwise(limits) if a < b)
    result = [points[0]]
    for _, group in groupby(pieces, key=lambda piece: (piece[0] - start_ms) // width):
        group = list(group)
        first, end = group[0][0], group[-1][1]
        mean = fsum(value * (b - a) for a, b, value in group) / (end - first)
        result.append([first, round(mean, 3)])
    return [*result, points[-1]] if len(points) > 1 else result


def _synchronized(series, factors=None):
    """Merge irregular samples, carrying states forward until an explicit gap.

    With volume factors compute a whole-building trace. For binary events
    require every configured occupancy and opening sensor to be clear.
    """
    if not series:
        return []

    def tagged(i, points):
        for t, v in points:
            yield t, i, v

    streams = [tagged(i, points) for i, points in enumerate(series)]
    current = [None] * len(series)
    result = []
    for t, events in groupby(merge(*streams, key=itemgetter(0)), key=itemgetter(0)):
        for _, index, value in events:
            current[index] = value
        if factors is None:
            value = any(state not in (False, "off", "closed") for state in current)
        elif None in current:
            value = None
        else:
            value = sum(v * w for v, w in zip(current, factors, strict=True))
        result.append((t, value))
    return result


def analyze(config, data, start, end, fit=None, subperiods=None, model_points=()):
    """Use elapsed hours internally and epoch milliseconds on the wire."""
    start_ms = round(start.timestamp() * 1000)
    end_ms = round(end.timestamp() * 1000)
    if end_ms <= start_ms:
        raise ValueError("Selection must span at least one millisecond")
    duration = (end - start).total_seconds() / 3600

    def milliseconds(t):
        return start_ms + round(t * 3600000)

    def wire(points):
        # Keep one break marker per outage without introducing synthetic zeros.
        result = []
        for t, value in points:
            if value is not None or (result and result[-1][1] is not None):
                result.append([milliseconds(t), value])
        return result

    def chart(points):
        return _chart_points(wire(points), start_ms, end_ms)

    def source(name):
        return data.get(config.get(name), [])

    def mean(points):
        return time_mean(points, 0, duration)

    mode = config["outdoor_co2_mode"]
    outdoor_wire = None
    if mode == "open_meteo":
        outdoor_wire = _hourly_outdoor(model_points, start_ms, end_ms)
    elif mode == "sensor":
        outdoor_wire = wire(source("outdoor_co2_entity"))

    def baseline_for(left, right):
        return outdoor_baseline(
            outdoor_wire,
            left,
            right,
            config["baseline_ppm"],
            outdoor_source_type="open_meteo" if mode == "open_meteo" else "outdoor_sensor",
        )

    baseline_info = baseline_for(start_ms, end_ms)
    baseline = baseline_info["baseline_ppm"]
    wind = source("wind_speed_entity")
    rooms = config["rooms"]
    volumes = volume_info(config)
    volume = volumes["effective_volume_m3"]
    traces = {r["id"]: data.get(r["co2_entity"], []) for r in rooms}
    traces["building"] = _synchronized(
        list(traces.values()), [r["volume_m3"] / volumes["room_volume_total_m3"] for r in rooms]
    )

    if fit is not None:
        room_id = fit.get("room_id", "building")
        if room_id not in traces:
            raise ValueError("Unknown room")
        points = traces[room_id]
        if any(v is None for _, v in points):
            raise ValueError("Select an interval without unavailable measurements")
        result = fit_exponential_decay(
            points, fit.get("baseline_ppm", baseline), fit.get("refine", False)
        )
        result["fitted_curve"] = wire(result["fitted_curve"])
        return {**result, "avg_wind_speed": mean(wind)}

    readings = [value for _, value in traces["building"] if value is not None]
    floor = quantiles(readings, n=20, method="inclusive")[0] if len(readings) >= 10 else None
    if subperiods is not None:
        # The client knows its local calendar and the selected wind spell boundaries.
        baselines = []
        for period in subperiods:
            left, right = period["start_ms"], period["end_ms"]
            if not start_ms <= left < right <= end_ms:
                raise ValueError("Subperiods must lie within the requested interval")
            info = baseline_for(left, right)
            baselines.append({**period, **info})
        baseline_info["subperiod_baselines"] = baselines

    def decay(room_id, group):
        ids = {r[k] for r in group for k in GATES if r.get(k)}
        # An unrecorded gate cannot establish absence or a closed opening.
        gates = _synchronized([data.get(key) or [(0, True)] for key in ids])
        detected = detect_decay_windows(
            traces[room_id],
            baseline,
            occupancy=gates,
            wind=wind,
            min_drop_ppm=config["min_drop_ppm"],
            min_duration_hours=config["min_duration_hours"],
            min_r2=config["min_r2"],
        )
        for window in detected["windows"]:
            window["start_ms"] = milliseconds(window.pop("start"))
            window["end_ms"] = milliseconds(window.pop("end"))
        return {"decay_ach": detected["median_ach"], "windows": detected["windows"]}

    summaries = []
    for room in rooms:
        trace = traces[room["id"]]
        summaries.append(
            {
                **{k: room[k] for k in ("id", "name", "color", "volume_m3")},
                "co2": chart(trace),
                "mean_co2_ppm": mean(trace),
                **decay(room["id"], [room]),
            }
        )
    building = (
        decay("building", rooms)
        if len(rooms) > 1
        else {k: summaries[0][k] for k in ("decay_ach", "windows")}
    )
    average = calculate_average_ach(
        summaries,
        building_volume_m3=volumes["building_volume_m3"],
        outdoor_co2_ppm=baseline,
        **{
            k: config[k]
            for k in (
                "daily_co2_liters",
                "daily_co2_low_liters",
                "daily_co2_high_liters",
                "ppm_uncertainty",
            )
        },
    )
    indoor = source("indoor_temp_entity")
    outside = source("outdoor_temp_entity")
    inside_mean, outside_mean = mean(indoor), mean(outside)
    design = config["design_delta_t_k"]
    delta = design if inside_mean is None or outside_mean is None else inside_mean - outside_mean
    rate = average["ach"] if average["ach"] is not None else building["decay_ach"]
    loss = (
        calculate_ventilation_heat_loss(rate, volume, delta)
        if rate is not None
        else {"watts": None, "w_per_k": None}
    )
    return {
        "start_iso": start.isoformat(),
        "end_iso": end.isoformat(),
        "rooms": summaries,
        "outdoor_co2_mode": mode,
        "indoor_floor_ppm": floor,
        "baseline_offset_warning": (
            baseline_info["baseline_source"] in ("outdoor_sensor", "open_meteo")
            and floor is not None
            and baseline - floor > 15.0
        ),
        **baseline_info,
        **volumes,
        "total_volume_m3": volume,
        "weighted_co2": chart(traces["building"]),
        "outdoor_co2": _chart_points(outdoor_wire or [], start_ms, end_ms),
        "wind_speed": chart(wind),
        "indoor_temp": chart(indoor),
        "outdoor_temp": chart(outside),
        **building,
        "average": average,
        "heat_loss": {
            **loss,
            "ach": rate,
            "delta_t_k": delta,
            "design_delta_t_k": design,
            "design_watts": loss["w_per_k"] * design if rate is not None else None,
        },
    }
