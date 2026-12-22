"""CO2 mass balance and decay fits. Numeric time coordinates are in hours."""

from __future__ import annotations

import itertools
from bisect import bisect_right
from collections.abc import Iterable
from math import exp, fsum, isfinite, log, sqrt
from statistics import fmean, median

Point = tuple[float, float]


def calculate_decay_ach(start_ppm, end_ppm, t_hours, baseline_ppm=420.0):
    """Compute the two-point decay rate in inverse hours."""
    if not all(map(isfinite, (start_ppm, end_ppm, t_hours, baseline_ppm))) or not (
        start_ppm > end_ppm > baseline_ppm >= 0 and t_hours > 0
    ):
        raise ValueError("Expected a falling concentration above baseline over a positive interval")
    return -log((end_ppm - baseline_ppm) / (start_ppm - baseline_ppm)) / t_hours


def _log_fit(times, values, base):
    """Regress log excess on elapsed hours, including a free intercept."""
    valid = [(t, v) for t, v in zip(times, values, strict=True) if v > base]
    if len(valid) < 2:
        raise ValueError("At least two measurements must exceed the baseline")
    if len(valid) == 2:
        (t0, v0), (t1, v1) = valid
        rate = calculate_decay_ach(v0, v1, t1 - t0, base)
        intercept = log(v0 - base) + t0 * rate
    else:
        x = [t for t, _ in valid]
        y = [log(v - base) for _, v in valid]
        mx, my = fmean(x), fmean(y)
        rate = -fsum((t - mx) * (v - my) for t, v in zip(x, y, strict=True)) / fsum(
            (t - mx) ** 2 for t in x
        )
        intercept = my + rate * mx
    if rate <= 0 or not isfinite(rate) or intercept > 100:
        raise ValueError("No measurable exponential decay")
    return rate, exp(intercept)


def _refine(times, values, baseline, iterations):
    """Profile out the intercept and amplitude, leaving a bounded 1-D search.

    At each candidate rate regress ppm on exp(-rate*t). If the intercept
    hits a bound, recompute the least-squares amplitude on that boundary.
    Keep only improvements, including when the iteration budget is exhausted.
    """
    floor, ceiling = 350.0, min(values) - 1.0
    if ceiling < floor:
        raise ValueError("Measurements too low for baseline refinement")
    mean = fmean(values)
    best = (float("inf"), 0.0, 0.0, 0.0)

    def evaluate(rate):
        nonlocal best
        x = [exp(-rate * t) for t in times]
        mx = fmean(x)
        variance = fsum((v - mx) ** 2 for v in x)
        if not variance:
            return float("inf")
        amplitude = fsum((v - mx) * (y - mean) for v, y in zip(x, values, strict=True)) / variance
        base = mean - amplitude * mx
        if not floor <= base <= ceiling:
            base = min(ceiling, max(floor, base))
            amplitude = fsum(v * (y - base) for v, y in zip(x, values, strict=True)) / fsum(
                v * v for v in x
            )
        if amplitude <= 0:
            return float("inf")
        error = fsum((y - base - amplitude * v) ** 2 for v, y in zip(x, values, strict=True))
        if error < best[0]:
            best = (error, rate, base, amplitude)
        return error

    lower, upper = 1e-6, 100.0
    try:
        seed, _ = _log_fit(times, values, min(ceiling, max(floor, baseline)))
    except ValueError:
        seed = 1 / times[-1]
    evaluate(min(upper, max(lower, seed)))
    # A log scale resolves both very slow leakage and rapid ventilation.
    left, right = log(lower), log(upper)
    ratio = (sqrt(5) - 1) / 2
    a, b = right - ratio * (right - left), left + ratio * (right - left)
    fa, fb = evaluate(exp(a)), evaluate(exp(b))
    for _ in range(iterations):
        if right - left < 1e-11:
            break
        if fa <= fb:
            right, b, fb = b, a, fa
            a = right - ratio * (right - left)
            fa = evaluate(exp(a))
        else:
            left, a, fa = a, b, fb
            b = left + ratio * (right - left)
            fb = evaluate(exp(b))
    if not isfinite(best[0]):
        raise ValueError("No measurable exponential decay")
    return best[1:]


def fit_exponential_decay(
    points: Iterable[Point],
    baseline_ppm: float = 420.0,
    refine: bool = False,
    max_iterations: int = 100,
):
    """Fit sorted (hour, ppm) pairs. Keep the original time coordinates."""
    points = list(points)
    if len(points) < 2 or not isfinite(baseline_ppm) or baseline_ppm < 0 or max_iterations < 0:
        raise ValueError("Invalid baseline, iteration limit or insufficient decay data")
    times = [t - points[0][0] for t, _ in points]
    values = [v for _, v in points]
    if any(not isfinite(t) or not isfinite(v) or v <= 0 for t, v in points) or any(
        t <= s for s, t in itertools.pairwise(times)
    ):
        raise ValueError("Expected finite measurements with strictly increasing times")
    mean = fmean(values)
    sst = fsum((v - mean) ** 2 for v in values)
    if not sst or values[-1] >= values[0]:
        raise ValueError("Select a falling CO2 trace")
    if refine and len(points) >= 3:
        ach, baseline_ppm, amplitude = _refine(times, values, baseline_ppm, max_iterations)
    else:
        ach, amplitude = _log_fit(times, values, baseline_ppm)
    curve = [
        (point[0], baseline_ppm + amplitude * exp(-ach * t))
        for point, t in zip(points, times, strict=True)
    ]
    residuals = [v - y for v, (_, y) in zip(values, curve, strict=True)]
    sse = fsum(r * r for r in residuals)
    return {
        "ach": ach,
        "fitted_baseline_ppm": baseline_ppm,
        "fitted_start_ppm": baseline_ppm + amplitude,
        "r_squared": 1 - sse / sst,
        "sse": sse,
        "sst": sst,
        "diff_sum": fsum(residuals),
        "fitted_curve": curve,
    }


def time_mean(series, start, end):
    """Mean of a step function over covered time, with None marking outages."""
    return time_mean_and_coverage(series, start, end)[0]


def time_mean_and_coverage(series, start, end):
    """Return a time-weighted mean and the duration backed by valid states."""
    integral = duration = 0.0
    first = max(0, bisect_right(series, start, key=lambda point: point[0]) - 1)
    for i in range(first, len(series)):
        t, value = series[i]
        if t >= end:
            break
        if value is None:
            continue
        next_t = series[i + 1][0] if i + 1 < len(series) else end
        dt = min(next_t, end) - max(t, start)
        if dt > 0:
            integral += value * dt
            duration += dt
    return (integral / duration if duration else None), duration


def _blocked(series, times):
    """Flag occupied samples and transitions occurring between measurements."""
    events = iter(series or [])
    event = next(events, None)
    active = event is not None
    last = times[0]
    for t in times:
        crossed = False
        while event and event[0] <= t:
            active = event[1] not in (False, 0, "off", "closed")
            crossed |= active and event[0] > last
            event = next(events, None)
        yield active, crossed
        last = t


def detect_decay_windows(
    points,
    baseline_ppm=420.0,
    *,
    min_duration_hours=2.0,
    min_drop_ppm=120.0,
    min_r2=0.90,
    noise_ppm=10.0,
    occupancy=None,
    window=None,
    wind=None,
    max_gap_hours=None,
):
    """Return chronological clean falls and their median ACH.

    Inputs are chronological change events in hours. Missing ppm splits a trace.
    Binary series use on/open for exclusions. A short open-close cycle also
    breaks a fall even when no CO2 event occurred during the cycle.
    """
    points = list(points)
    if len(points) < 3:
        return {"windows": [], "median_ach": None}
    times = [p[0] for p in points]
    if max_gap_hours is None:
        gaps = [b - a for a, b in itertools.pairwise(times)]
        max_gap_hours = max(0.5, 3 * median(gaps))
    windows = []
    wind_times = [p[0] for p in wind or []]

    def finish(run):
        if len(run) < 3:
            return
        start, first = run[0]
        end, last = run[-1]
        if end - start + 1e-10 < min_duration_hours or first - last < min_drop_ppm:
            return
        try:
            fit = fit_exponential_decay(run, baseline_ppm, refine=True)
        except ValueError:
            return
        if not 0.05 <= fit["ach"] <= 10 or fit["r_squared"] < min_r2:
            return
        avg = None
        if wind_times:
            lo = max(0, bisect_right(wind_times, start) - 1)
            hi = bisect_right(wind_times, end)
            avg = time_mean(wind[lo:hi], start, end)
        windows.append(
            {
                "start": start,
                "end": end,
                "duration_hours": end - start,
                "start_ppm": first,
                "end_ppm": last,
                "drop_ppm": first - last,
                "ach": fit["ach"],
                "r_squared": fit["r_squared"],
                "fitted_baseline_ppm": fit["fitted_baseline_ppm"],
                "avg_wind_speed": avg,
            }
        )

    run = []
    low = 0.0
    for (t, v), (occupied, visit), (opened, opening) in zip(
        points, _blocked(occupancy, times), _blocked(window, times), strict=True
    ):
        blocked = occupied or opened or v is None or not isfinite(v)
        if run and (
            blocked or visit or opening or t - run[-1][0] > max_gap_hours or v > low + noise_ppm
        ):
            finish(run)
            run = []
        if blocked:
            continue
        if run and v >= run[0][1]:
            run = []
        low = min(low, v) if run else v
        run.append((t, v))
    finish(run)
    return {
        "windows": windows,
        "median_ach": median(w["ach"] for w in windows) if windows else None,
    }


def calculate_average_ach(
    rooms,
    daily_co2_liters=1000.0,
    outdoor_co2_ppm=420.0,
    daily_co2_low_liters=700.0,
    daily_co2_high_liters=1300.0,
    ppm_uncertainty=100.0,
    building_volume_m3=None,
):
    """Volume-weighted mass balance. Null denotes an undefined positive rate."""
    rooms = list(rooms)
    production = (daily_co2_low_liters, daily_co2_liters, daily_co2_high_liters)
    if not rooms or any(not isfinite(r["volume_m3"]) or r["volume_m3"] <= 0 for r in rooms):
        raise ValueError("Positive room volumes are required")
    if (
        any(not isfinite(x) or x < 0 for x in (*production, outdoor_co2_ppm, ppm_uncertainty))
        or daily_co2_low_liters > daily_co2_high_liters
    ):
        raise ValueError("Invalid production, outdoor concentration or uncertainty")
    room_volume = fsum(r["volume_m3"] for r in rooms)
    volume = building_volume_m3 if building_volume_m3 is not None else room_volume
    if not isfinite(volume) or volume < room_volume:
        raise ValueError("Building volume must cover all monitored rooms")
    mean = None
    if all(r["mean_co2_ppm"] is not None and isfinite(r["mean_co2_ppm"]) for r in rooms):
        mean = fsum(r["mean_co2_ppm"] * r["volume_m3"] for r in rooms) / room_volume

    def rate(liters, shift=0):
        if mean is None or (excess := mean + shift - outdoor_co2_ppm) <= 0:
            return None
        return (liters / 24.0) / (volume * 1000.0 * 1e-6 * excess)

    return {
        "weighted_mean_co2_ppm": mean,
        "total_volume_m3": volume,
        "outdoor_co2_ppm": outdoor_co2_ppm,
        "ach": rate(daily_co2_liters),
        "production_ach_low": rate(daily_co2_low_liters),
        "production_ach_high": rate(daily_co2_high_liters),
        "sensor_ach_low": rate(daily_co2_liters, ppm_uncertainty),
        "sensor_ach_high": rate(daily_co2_liters, -ppm_uncertainty),
        "ach_low": rate(daily_co2_low_liters, ppm_uncertainty),
        "ach_high": rate(daily_co2_high_liters, -ppm_uncertainty),
    }


def calculate_ventilation_heat_loss(ach, volume_m3, delta_t_k):
    """Return the heat loss coefficient and signed sensible heat flow."""
    if not all(map(isfinite, (ach, volume_m3, delta_t_k))) or ach < 0 or volume_m3 <= 0:
        raise ValueError("Invalid ACH, volume or temperature difference")
    coefficient = 0.336 * ach * volume_m3
    return {"w_per_k": coefficient, "watts": coefficient * delta_t_k}
