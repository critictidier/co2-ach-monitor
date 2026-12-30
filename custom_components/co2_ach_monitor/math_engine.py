"""CO2 mass balance and decay fits. Numeric time coordinates are in hours."""

from __future__ import annotations

import itertools
from bisect import bisect_right
from collections import deque
from collections.abc import Iterable
from math import ceil, copysign, exp, fsum, isfinite, log, sqrt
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


def _brent(evaluate, left, right, seed, iterations, tol=1e-6):
    """Bounded Brent minimization. Fall back to a golden step outside the bracket."""
    x = w = v = seed
    fx = fw = fv = evaluate(x)
    step = previous = 0.0
    golden = (3 - sqrt(5)) / 2
    for _ in range(iterations):
        middle = (left + right) / 2
        if abs(x - middle) <= 2 * tol - (right - left) / 2:
            break
        parabolic = False
        if abs(previous) > tol and isfinite(fv):
            r = (x - w) * (fx - fv)
            q = (x - v) * (fx - fw)
            p = (x - v) * q - (x - w) * r
            q = 2 * (q - r)
            if q > 0:
                p = -p
            q = abs(q)
            if abs(p) < abs(q * previous / 2) and q * (left - x) < p < q * (right - x):
                previous, step = step, p / q
                if min(x + step - left, right - x - step) < 2 * tol:
                    step = copysign(tol, middle - x)
                parabolic = True
        if not parabolic:
            previous = (left if x >= middle else right) - x
            step = golden * previous
        u = x + copysign(max(abs(step), tol), step)
        fu = evaluate(u)
        if fu <= fx:
            if u < x:
                right = x
            else:
                left = x
            v, fv, w, fw, x, fx = w, fw, x, fx, u, fu
        else:
            if u < x:
                left = u
            else:
                right = u
            if fu <= fw or w == x:
                v, fv, w, fw = w, fw, u, fu
            elif fu <= fv or v in (x, w):
                v, fv = u, fu


def _refine(times, values, mean, floor, ceiling, seed, iterations):
    """Profile out amplitude and baseline using one pass per trial log rate."""
    n = len(times)
    yc = [v - mean for v in values]
    best = (float("inf"), 0.0, 0.0, 0.0)

    def evaluate(log_rate):
        nonlocal best
        rate = exp(log_rate)
        sx = sxx = sxy = 0.0
        for t, y in zip(times, yc, strict=True):
            x = exp(-rate * t)
            sx += x
            sxx += x * x
            sxy += x * y
        variance = sxx - sx * sx / n
        if variance <= 0 or sxy <= 0:
            return float("inf")
        amplitude = sxy / variance
        base = mean - amplitude * sx / n
        # Compare SSE minus the constant total sum of squares.
        if floor <= base <= ceiling:
            error = -amplitude * sxy
        else:
            base = min(ceiling, max(floor, base))
            offset = mean - base
            cross = sxy + offset * sx
            amplitude = cross / sxx
            error = n * offset * offset - amplitude * cross
        if error < best[0]:
            best = (error, rate, base, amplitude)
        return error

    lower, upper = 1e-6, 100.0
    _brent(evaluate, log(lower), log(upper), log(min(upper, max(lower, seed))), iterations)
    if not isfinite(best[0]):
        raise ValueError("No measurable exponential decay")
    return best[1:]


def fit_exponential_decay(
    points: Iterable[Point],
    baseline_ppm: float = 420.0,
    refine: bool = False,
    max_iterations: int = 100,
    *,
    include_curve: bool = True,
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
    free = refine and len(points) >= 3
    try:
        fixed, fixed_amp = _log_fit(times, values, baseline_ppm)
    except ValueError:
        if not free:
            raise
        fixed = None
    base = baseline_ppm
    hit_bound = False
    if free:
        ceiling = max(0.0, min(values) - 1.0)
        floor = min(350.0, ceiling)
        seed = fixed or 1 / times[-1]
        ach, base, amplitude = _refine(times, values, mean, floor, ceiling, seed, max_iterations)
        hit_bound = min(base - floor, ceiling - base) <= 1e-4
    else:
        ach, amplitude = fixed, fixed_amp
    # Recompute exact residuals only for the winner, avoiding cancellation near R²=1.
    curve = [] if include_curve else None
    residuals = []
    for (stamp, value), t in zip(points, times, strict=True):
        predicted = base + amplitude * exp(-ach * t)
        residuals.append(value - predicted)
        if curve is not None:
            curve.append((stamp, predicted))
    sse = fsum(r * r for r in residuals)
    drift = round(base - baseline_ppm, 1)
    unstable = hit_bound or abs(drift) > 80
    if not unstable and fixed is not None and abs(fixed - ach) > 0.4 * ach:
        # Similar goodness of fit despite very different inferred ventilation rates.
        fixed_sse = fsum(
            (y - baseline_ppm - fixed_amp * exp(-fixed * t)) ** 2
            for t, y in zip(times, values, strict=True)
        )
        unstable = abs(fixed_sse - sse) <= 0.01 * sst
    return {
        "ach": ach,
        "fitted_baseline_ppm": base,
        "fitted_start_ppm": base + amplitude,
        "fixed_outdoor_ach": fixed,
        "baseline_drift_ppm": drift,
        "baseline_hit_bound": hit_bound,
        "baseline_unstable": unstable,
        "r_squared": 1 - sse / sst,
        "sse": sse,
        "sst": sst,
        "diff_sum": fsum(residuals),
        **({"fitted_curve": curve} if include_curve else {}),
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


def gate_state(value, cause):
    """Return an exclusion code. Unknown never establishes an all-clear."""
    if value in (False, "off", "closed"):
        return None
    if value in (True, "on", "open"):
        return cause
    return "sensor_missing"


def _blocked(series, times, cause):
    """Track active gates and short visits between consecutive CO₂ events."""
    events = iter(series or ())
    event = next(events, None)
    active = "sensor_missing" if series is not None else None
    last = times[0] if times else 0
    for t in times:
        crossed = None
        while event and event[0] <= t:
            active = gate_state(event[1], cause)
            if active and event[0] > last:
                crossed = active
            event = next(events, None)
        yield active, crossed
        last = t


def bridge_outages(points):
    """Remove isolated, brief CO₂ dropouts. Gate events are processed separately."""
    for i, point in enumerate(points):
        if point[1] is None and 0 < i < len(points) - 1:
            before, first = points[i - 1]
            after, last = points[i + 1]
            if (
                first is not None
                and last is not None
                and 0 <= after - point[0] <= 15 / 3600 + 1e-10
                and after - before <= 3 / 60 + 1e-10
                and abs(last - first) <= 5
            ):
                continue
        yield point


FIT_FIELDS = (
    "ach",
    "r_squared",
    "fitted_baseline_ppm",
    "fitted_start_ppm",
    "fixed_outdoor_ach",
    "baseline_drift_ppm",
    "baseline_hit_bound",
    "baseline_unstable",
)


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
    include_diagnostics: bool = False,
    candidate_bucket=None,
):
    """Detect falls in chronological change events (hours), fitting raw readings.

    None means no gate configured, an empty gate history means unknown. Retain
    at most three rejected falls per day or caller-supplied calendar bucket.
    """
    if not isinstance(points, (list, tuple)):
        points = list(points)
    points = list(bridge_outages(points))
    times = [p[0] for p in points]
    if max_gap_hours is None:
        gaps = [b - a for a, b in itertools.pairwise(times)]
        max_gap_hours = max(1.5, 3 * median(gaps)) if gaps else 1.5
    windows = []
    rejected = {}
    if candidate_bucket is None:

        def candidate_bucket(t):
            return ceil(t / 24)

    def finish(run, arg_low, ended_by, suppressed=None):
        if arg_low < 2:
            return
        start, first = run[0]
        end, last = run[arg_low]
        hours, drop = end - start, first - last
        if drop <= 0 or (suppressed and drop < min_drop_ppm):
            return
        fit = None
        if suppressed:
            reason = suppressed
        elif hours + 1e-10 < min_duration_hours and ended_by not in ("rise", "end"):
            reason = ended_by
        elif drop < min_drop_ppm:
            reason = "small_drop"
        elif hours + 1e-10 < min_duration_hours:
            reason = "too_short"
        else:
            try:
                fit = fit_exponential_decay(
                    run[: arg_low + 1], baseline_ppm, refine=True, include_curve=False
                )
            except ValueError:
                reason = "poor_fit"
            else:
                if fit["r_squared"] < min_r2:
                    reason = "poor_fit"
                elif not 0.05 <= fit["ach"] <= 10:
                    reason = "rate_out_of_range"
                else:
                    windows.append(
                        {
                            "start": start,
                            "end": end,
                            "duration_hours": hours,
                            "start_ppm": first,
                            "end_ppm": last,
                            "drop_ppm": drop,
                            **{key: fit[key] for key in FIT_FIELDS},
                            "avg_wind_speed": time_mean(wind, start, end) if wind else None,
                        }
                    )
                    return
        if include_diagnostics:
            bucket = rejected.setdefault(candidate_bucket(end), [])
            bucket.append(
                {
                    "start": start,
                    "end": end,
                    "duration_hours": hours,
                    "drop_ppm": drop,
                    "reason": reason,
                    "ended_by": ended_by,
                    "ach": fit["ach"] if fit else None,
                    "r_squared": fit["r_squared"] if fit else None,
                }
            )
            bucket.sort(key=lambda item: item["drop_ppm"], reverse=True)
            del bucket[3:]

    run = []
    arg_low = 0
    previous_gate = None
    # The rolling mean decides only where a rise begins. At sparse sampling
    # rates the reference reduces to a single reading.
    recent = deque()
    total = low = 0.0
    for (t, v), (occupied, visit), (opened, opening) in zip(
        points,
        _blocked(occupancy, times, "occupied"),
        _blocked(window, times, "window_open"),
        strict=True,
    ):
        gate = "sensor_missing" if "sensor_missing" in (occupied, opened) else occupied or opened
        missing = v is None or not isfinite(v)
        if run:
            # Overlapping gates can repeat a blocking state. Only split a clear
            # run for a brief visit that starts and ends between samples.
            cause = None
            if previous_gate != gate:
                cause = previous_gate or visit or opening or gate
            elif not gate:
                cause = visit or opening
            if not cause and (missing or t - run[-1][0] > max_gap_hours):
                cause = "gap"
            if cause:
                finish(run, arg_low, cause, previous_gate)
                run = []
        previous_gate = gate
        if missing or (gate and not include_diagnostics):
            continue
        if run:
            while recent and recent[0][0] <= t - 5 / 60 + 1e-10:
                total -= recent.popleft()[1]
            reference = (total + v) / (len(recent) + 1)
            if reference > low + noise_ppm or v >= run[0][1]:
                # An abrupt return to the starting peak also ends the prior
                # run, even before a dense rolling reference has caught up.
                finish(run, arg_low, "rise", gate)
                run = []
        if not run:
            recent.clear()
            total, low, arg_low = 0.0, v, 0
        else:
            low = min(low, reference)
            if v < run[arg_low][1]:
                arg_low = len(run)
        recent.append((t, v))
        total += v
        run.append((t, v))
    if run:
        finish(run, arg_low, "end", previous_gate)
    result = {
        "windows": windows,
        "median_ach": median(w["ach"] for w in windows) if windows else None,
    }
    if include_diagnostics:
        result["rejected_candidates"] = sorted(
            (item for bucket in rejected.values() for item in bucket), key=lambda r: r["end"]
        )
    return result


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
