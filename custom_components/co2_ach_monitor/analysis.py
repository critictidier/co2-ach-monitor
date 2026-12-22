"""Convert Recorder events to WebSocket and sensor results off the event loop."""

from heapq import merge
from itertools import groupby
from operator import itemgetter

from .const import GATES
from .math_engine import (
    calculate_average_ach,
    calculate_ventilation_heat_loss,
    detect_decay_windows,
    fit_exponential_decay,
    time_mean,
)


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


def analyze(config, data, start, end, fit=None):
    """Use elapsed hours internally and epoch milliseconds on the wire."""
    start_ms = round(start.timestamp() * 1000)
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

    def source(name):
        return data.get(config.get(name), [])

    def mean(points):
        return time_mean(points, 0, duration)

    outdoor = source("outdoor_co2_entity")
    baseline = mean(outdoor) or config["baseline_ppm"]
    wind = source("wind_speed_entity")
    rooms = config["rooms"]
    volume = sum(r["volume_m3"] for r in rooms)
    traces = {r["id"]: data.get(r["co2_entity"], []) for r in rooms}
    traces["building"] = _synchronized(
        list(traces.values()), [r["volume_m3"] / volume for r in rooms]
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
                "co2": wire(trace),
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
        "baseline_ppm": baseline,
        "total_volume_m3": volume,
        "weighted_co2": wire(traces["building"]),
        "outdoor_co2": wire(outdoor),
        "wind_speed": wire(wind),
        "indoor_temp": wire(indoor),
        "outdoor_temp": wire(outside),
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
