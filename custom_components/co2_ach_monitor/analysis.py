"""Convert Recorder events to WebSocket and sensor results off the event loop."""

from bisect import bisect_right
from dataclasses import dataclass, field, replace
from heapq import merge
from itertools import groupby
from math import ceil, fsum
from operator import itemgetter
from statistics import median, quantiles

from .const import GATES
from .math_engine import (
    FIT_FIELDS,
    bridge_outages,
    calculate_average_ach,
    calculate_ventilation_heat_loss,
    detect_decay_windows,
    fit_exponential_decay,
    gate_state,
    time_mean,
    time_mean_and_coverage,
)

_HOUR_MS = 3600000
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


def _outdoor_index(points):
    """Index cumulative ppm-ms and covered ms for repeated exact subperiod queries."""
    index = []
    total = covered = 0
    for t, value in points:
        if index:
            previous, state, _, _ = index[-1]
            if state is not None:
                total += state * (t - previous)
                covered += t - previous
        index.append((t, value, total, covered))
    return index


def _integral(index, t):
    i = bisect_right(index, t, key=itemgetter(0)) - 1
    if i < 0:
        return 0, 0
    stamp, value, total, covered = index[i]
    if value is None:
        return total, covered
    return total + value * (t - stamp), covered + t - stamp


def outdoor_baseline(points, start, end, fallback, outdoor_source_type, *, index=None):
    """Choose a baseline independently for each selection, day or wind spell."""
    if index is None:
        mean, covered = time_mean_and_coverage(points or [], start, end)
    else:
        first, before = _integral(index, start)
        last, after = _integral(index, end)
        covered = after - before
        mean = (last - first) / covered if covered else None
    duration = end - start
    use_mean = mean is not None and covered >= duration / 4
    return {
        "baseline_ppm": mean if use_mean else fallback,
        "baseline_source": outdoor_source_type if use_mean else "fallback",
        "outdoor_coverage_pct": min(100.0, 100 * covered / duration)
        if points is not None or index is not None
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
    if stop is not None and stop <= end_ms:
        result.append([stop, None])
    return result


def _chart_points(points, start_ms, end_ms, *, elapsed=False):
    """Stream a step function into time-weighted buckets, preserving breaks and edges."""

    def wire():
        valid = False
        for t, value in points:
            if value is not None or valid:
                yield start_ms + round(t * _HOUR_MS), value
            valid = value is not None

    if len(points) <= _MAX_CHART_POINTS:
        return [[t, v] for t, v in wire()] if elapsed else points
    span = end_ms - start_ms
    if span <= 3 * _DAY_MS:
        width = 2 * _MINUTE_MS
    elif span <= 10 * _DAY_MS:
        width = 5 * _MINUTE_MS
    else:
        width = max(15 * _MINUTE_MS, ceil(span / 2880))
    width = min(width, max(1, ceil(span / _MAX_CHART_POINTS)))
    result = []
    previous = first = bucket = value = None
    integral = 0.0
    for t, v in wire() if elapsed else points:
        if previous is None:
            result.append([t, v])
            if v is not None:
                first = t
        elif v is None:
            if bucket is not None:
                result.append([bucket, round(integral / (previous - bucket), 3)])
                bucket = None
            if previous != first:
                result.append([previous, value])
            result.append([t, None])
        elif previous != first:
            if bucket is None:
                bucket, integral = previous, 0.0
            edge = bucket + width - (bucket - start_ms) % width
            if t >= edge:
                integral += value * (edge - previous)
                result.append([bucket, round(integral / (edge - bucket), 3)])
                # A held state spanning several whole buckets needs just one point.
                last = t - (t - start_ms) % width
                if last > edge:
                    result.append([edge, value])
                bucket = last if t > last else None
                integral = value * (t - last)
            else:
                integral += value * (t - previous)
        previous, value = (t if v is not None else None), v
    if bucket is not None:
        result.append([bucket, round(integral / (previous - bucket), 3)])
    if previous is not None and previous != first:
        result.append([previous, value])
    if len(result) >= len(points):
        return [[t, v] for t, v in wire()] if elapsed else points
    return result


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
            states = [gate_state(state, True) for state in current]
            value = None if "sensor_missing" in states else any(states)
        elif None in current:
            value = None
        else:
            value = sum(v * w for v, w in zip(current, factors, strict=True))
        result.append((t, value))
    return result


def _utc_days(start, end):
    """Clip the two partial UTC calendar days to the requested interval."""
    return [
        {"start_ms": max(t, start), "end_ms": min(t + _DAY_MS, end)}
        for t in range(start - start % _DAY_MS, end, _DAY_MS)
    ]


def _during(items, left, right):
    """A fall belongs to the day it ends, including the right boundary."""
    key = itemgetter("end_ms")
    return items[bisect_right(items, left, key=key) : bisect_right(items, right, key=key)]


def _no_fall_reason(gates, left, right, minimum):
    """Check for a clear stretch only when there was no meaningful fall."""
    if not gates:
        return "small_drop"
    states = dict.fromkeys(gates, "sensor_missing")
    previous = left
    empty = clear = known = 0
    longest_empty = longest_clear = longest_known = 0
    events = []
    for cause, points in gates.items():
        index = bisect_right(points, left, key=itemgetter(0))
        if index:
            states[cause] = points[index - 1][1]
        for i in range(index, len(points)):
            t, value = points[i]
            if t >= right:
                break
            events.append((t, cause, value))
    for t, cause, value in [*sorted(events, key=itemgetter(0)), (right, None, None)]:
        dt = t - previous
        all_known = "sensor_missing" not in states.values()
        known = known + dt if all_known else 0
        empty = empty + dt if all_known and not states.get("occupied") else 0
        clear = clear + dt if not any(states.values()) else 0
        longest_known = max(longest_known, known)
        longest_empty = max(longest_empty, empty)
        longest_clear = max(longest_clear, clear)
        previous = t
        if cause:
            states[cause] = value
    needed = min(minimum, right - left)
    if longest_known < needed:
        return "sensor_missing"
    if "occupied" in gates and longest_empty < needed:
        return "occupied"
    if "window_open" in gates and longest_clear < needed:
        return "window_open"
    return "small_drop"


@dataclass(slots=True)
class Calendar:
    """Compact inputs for re-slicing cached analyses on the client's local calendar."""

    config: dict
    start: int
    end: int
    outdoor: list | None
    include_decay: bool
    coverage: list = field(default_factory=list)
    gates: dict = field(default_factory=dict)
    rejected: list = field(default_factory=list)
    outdoor_index: list | None = None

    def baseline(self, left, right):
        return outdoor_baseline(
            self.outdoor,
            left,
            right,
            self.config["baseline_ppm"],
            "open_meteo" if self.config["outdoor_co2_mode"] == "open_meteo" else "outdoor_sensor",
            index=self.outdoor_index,
        )

    def daily(self, windows, days):
        rows, rejected = [], []
        for day in days:
            left, right = day["start_ms"], day["end_ms"]
            if left >= right:
                raise ValueError("Each day must have positive duration")
            a, b = max(left, self.start), min(right, self.end)
            _, covered = time_mean_and_coverage(self.coverage, a, b)
            coverage = 100 * covered / (right - left)
            found = _during(windows, left, right)
            primary = found[-1] if found else None
            falls = sorted(
                _during(self.rejected, left, right), key=itemgetter("drop_ppm"), reverse=True
            )
            best = falls[0] if falls else None
            rejected.extend(
                r
                for i, r in enumerate(falls[:3])
                if not i or r["drop_ppm"] >= self.config["min_drop_ppm"] / 2
            )
            reason = None
            if primary:
                status = "detected"
            elif coverage < 50:
                status, reason = "no_readings", "no_data"
            else:
                status = "no_decay"
                if self.include_decay:
                    reason = (
                        best["reason"]
                        if best and best["drop_ppm"] >= min(30, self.config["min_drop_ppm"])
                        else _no_fall_reason(
                            self.gates, a, b, self.config["min_duration_hours"] * _HOUR_MS
                        )
                    )
            rows.append(
                {
                    "start_ms": left,
                    "end_ms": right,
                    "status": status,
                    "ach": primary["ach"] if primary else None,
                    "room_median_ach": primary["room_median_ach"] if primary else None,
                    "window": primary,
                    "reason": reason,
                    "candidate": best if status == "no_decay" else None,
                    "coverage_pct": coverage,
                }
            )
        return {
            "daily_status": rows,
            "rejected_candidates": sorted(rejected, key=itemgetter("end_ms")),
        }

    def project(self, data, days, subperiods, include_decay=True):
        """Preserve exact caller boundaries, without mutating a cached result."""
        if self.include_decay and not include_decay:
            empty = {"decay_ach": None, "windows": [], "last_skip_reason": None}
            data = {**data, **empty, "rooms": [{**r, **empty} for r in data["rooms"]]}
            if data["average"]["ach"] is None:
                data["heat_loss"] = {
                    **data["heat_loss"],
                    "ach": None,
                    "w_per_k": None,
                    "watts": None,
                    "design_watts": None,
                }
            if days is None:
                days = _utc_days(self.start, self.end)
            return replace(self, include_decay=False, rejected=[]).project(
                data, days, subperiods, False
            )
        if days is not None:
            data = {**data, **self.daily(data["windows"], days)}
        if subperiods is not None:
            data = {
                **data,
                "subperiod_baselines": [
                    {**p, **self.baseline(p["start_ms"], p["end_ms"])} for p in subperiods
                ],
            }
        return data


def _room_fit(points, start, end, config, baseline):
    """Use the room KPI's head/tail drop and usable R² checks on raw samples."""
    first = max(0, bisect_right(points, start, key=itemgetter(0)) - 1)
    last = bisect_right(points, end, key=itemgetter(0))
    selected = list(bridge_outages(points[first:last]))
    if len(selected) < 2 or any(v is None for _, v in selected):
        return None
    if selected[0][0] < start:
        selected[0] = (start, selected[0][1])
    span = min(1 / 3, (end - start) / 8)
    head = time_mean(selected, start, start + span)
    tail = time_mean(selected, end - span, end)
    if head is None or tail is None or head - tail < config["min_drop_ppm"]:
        return None
    try:
        result = fit_exponential_decay(selected, baseline, refine=True, include_curve=False)
    except ValueError:
        return None
    if result["r_squared"] < min(0.8, config["min_r2"]):
        return None
    return {k: result[k] for k in FIT_FIELDS}


def analyze(
    config,
    data,
    start,
    end,
    fit=None,
    subperiods=None,
    model_points=(),
    days=None,
    include_decay=True,
    *,
    return_calendar=False,
):
    """Use elapsed hours internally and epoch milliseconds on the wire."""
    start_ms = round(start.timestamp() * 1000)
    end_ms = round(end.timestamp() * 1000)
    if end_ms <= start_ms:
        raise ValueError("Selection must span at least one millisecond")
    duration = (end - start).total_seconds() / 3600

    def milliseconds(t):
        return start_ms + round(t * _HOUR_MS)

    def wire(points):
        result = []
        for t, value in points:
            if value is not None or (result and result[-1][1] is not None):
                result.append([milliseconds(t), value])
        return result

    def chart(points):
        return _chart_points(points, start_ms, end_ms, elapsed=True)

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

    wind = source("wind_speed_entity")
    rooms = config["rooms"]
    volumes = volume_info(config)
    volume = volumes["effective_volume_m3"]
    traces = {r["id"]: data.get(r["co2_entity"], []) for r in rooms}
    single = len(rooms) == 1
    if single:
        traces["building"] = traces[rooms[0]["id"]]
    elif fit is None or fit.get("room_id", "building") == "building":
        traces["building"] = _synchronized(
            list(traces.values()), [r["volume_m3"] / volumes["room_volume_total_m3"] for r in rooms]
        )

    calendar = Calendar(config, start_ms, end_ms, outdoor_wire, include_decay)
    baseline_info = calendar.baseline(start_ms, end_ms)
    baseline = baseline_info["baseline_ppm"]
    if fit is not None:
        room_id = fit.get("room_id", "building")
        if room_id not in traces:
            raise ValueError("Unknown room")
        points = list(bridge_outages(traces[room_id]))
        if any(v is None for _, v in points):
            raise ValueError("Select an interval without unavailable measurements")
        result = fit_exponential_decay(
            points, fit.get("baseline_ppm", baseline), fit.get("refine", False)
        )
        result["fitted_curve"] = wire(result["fitted_curve"])
        return {**result, "avg_wind_speed": mean(wind)}

    if outdoor_wire and len(outdoor_wire) > _MAX_CHART_POINTS:
        calendar.outdoor_index = _outdoor_index(outdoor_wire)
        calendar.outdoor = None  # The index retains the original values.
    if subperiods and any(
        not start_ms <= p["start_ms"] < p["end_ms"] <= end_ms for p in subperiods
    ):
        raise ValueError("Subperiods must lie within the requested interval")
    readings = [value for _, value in traces["building"] if value is not None]
    floor = quantiles(readings, n=20, method="inclusive")[0] if len(readings) >= 10 else None
    utc_days = _utc_days(start_ms, end_ms)

    def decay(room_id, group, context):
        trace = traces[room_id]
        valid = False
        for t, value in trace:
            if (value is not None) != valid:
                valid = not valid
                context.coverage.append((milliseconds(t), 1 if valid else None))
        if not include_decay:
            return {"windows": [], "decay_ach": None, "last_skip_reason": None}
        gates = {}
        for key, cause in zip(GATES, ("occupied", "window_open"), strict=True):
            ids = {r[key] for r in group if r.get(key)}
            if ids:
                histories = [data.get(entity_id) or [] for entity_id in ids]
                events = histories[0] if len(histories) == 1 else _synchronized(histories)
                gates[cause] = events
                context.gates[cause] = [(milliseconds(t), gate_state(v, cause)) for t, v in events]
        detected = detect_decay_windows(
            trace,
            baseline,
            occupancy=gates.get("occupied"),
            window=gates.get("window_open"),
            wind=wind,
            min_drop_ppm=config["min_drop_ppm"],
            min_duration_hours=config["min_duration_hours"],
            min_r2=config["min_r2"],
            include_diagnostics=True,
            # Keep a bounded shortlist for later re-slicing at local midnight.
            candidate_bucket=lambda t: ceil(milliseconds(t) / _HOUR_MS),
        )
        windows = detected["windows"]
        context.rejected = detected["rejected_candidates"]
        for item in (*windows, *context.rejected):
            item["start_ms"] = milliseconds(item.pop("start"))
            item["end_ms"] = milliseconds(item.pop("end"))
        for window in windows:
            if room_id != "building":
                window["room_median_ach"] = window["ach"]
                if single:
                    window["room_fits"] = {room_id: {key: window[key] for key in FIT_FIELDS}}
                continue
            left, right = window["start_ms"], window["end_ms"]
            outdoor = context.baseline(left, right)["baseline_ppm"]
            fits = {
                r["id"]: _room_fit(
                    traces[r["id"]],
                    (left - start_ms) / _HOUR_MS,
                    (right - start_ms) / _HOUR_MS,
                    config,
                    outdoor,
                )
                for r in rooms
            }
            rates = [f["ach"] for f in fits.values() if f]
            window["room_median_ach"] = median(rates) if rates else None
            window["room_fits"] = fits
        latest = context.daily(windows, utc_days[-1:])["daily_status"][0]
        return {
            "decay_ach": detected["median_ach"],
            "windows": windows,
            "last_skip_reason": latest["reason"],
        }

    summaries = []
    for room in rooms:
        trace = traces[room["id"]]
        room_context = (
            calendar if single else Calendar(config, start_ms, end_ms, None, include_decay)
        )
        summaries.append(
            {
                **{k: room[k] for k in ("id", "name", "color", "volume_m3")},
                "co2": chart(trace),
                "mean_co2_ppm": mean(trace),
                **decay(room["id"], [room], room_context),
            }
        )
    building = (
        decay("building", rooms, calendar)
        if not single
        else {k: summaries[0][k] for k in ("decay_ach", "windows", "last_skip_reason")}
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
    temperatures = inside_mean is not None and outside_mean is not None
    result = {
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
        "weighted_co2": summaries[0]["co2"] if single else chart(traces["building"]),
        "outdoor_co2": _chart_points(outdoor_wire or [], start_ms, end_ms),
        "wind_speed": chart(wind),
        "indoor_temp": chart(indoor) if temperatures else [],
        "outdoor_temp": chart(outside) if temperatures else [],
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
    result = calendar.project(result, days if days is not None else utc_days, subperiods)
    return (result, calendar) if return_calendar else result
