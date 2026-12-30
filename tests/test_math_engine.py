"""Numerical checks against the OpenEnergyMonitor guide and synthetic traces."""

from math import exp, log, sin

import pytest

from custom_components.co2_ach_monitor.math_engine import (
    calculate_average_ach,
    calculate_decay_ach,
    calculate_ventilation_heat_loss,
    detect_decay_windows,
    fit_exponential_decay,
    time_mean,
)


def trace(hours=8, rate=0.35, baseline=510, amplitude=620, start=0):
    return [
        (start + i / 12, baseline + amplitude * exp(-rate * i / 12)) for i in range(12 * hours + 1)
    ]


def test_guide_two_point():
    ach = calculate_decay_ach(890, 440, 8)
    assert ach == pytest.approx(-log(20 / 470) / 8)
    assert ach == pytest.approx(0.40, abs=0.006)
    for refine in [False, True]:
        fit = fit_exponential_decay([(10, 890), (18, 440)], refine=refine)
        assert fit["ach"] == pytest.approx(ach)
        assert fit["r_squared"] == pytest.approx(1)
        assert fit["sst"] == 101250
        assert fit["sse"] == pytest.approx(0)
        assert fit["diff_sum"] == pytest.approx(0)


@pytest.mark.parametrize(
    "points",
    [
        [],
        [(0, 900)],
        [(0, 900), (0, 800)],
        [(1, 900), (0, 800)],
        [(0, 800), (1, 800)],
        [(0, 800), (1, 900)],
        [(0, 900), (1, 420)],
        [(0, 900), (1, float("nan"))],
    ],
)
def test_invalid_fit(points):
    with pytest.raises(ValueError):
        fit_exponential_decay(points)


def test_log_ols_uses_interior_measurements_and_valid_points():
    points = [(0, 920), (1, 720), (2, 700), (4, 470), (5, 410)]
    fit = fit_exponential_decay(points)
    # OLS of the first four log-excess measurements about mean time 1.75.
    rate = -sum((t - 1.75) * log(v - 420) for t, v in points[:-1]) / 8.75
    assert fit["ach"] == pytest.approx(rate)
    assert fit["fitted_baseline_ppm"] == 420
    residuals = [v - y for (_, v), (_, y) in zip(points, fit["fitted_curve"], strict=True)]
    assert fit["sse"] == pytest.approx(sum(r * r for r in residuals))
    assert fit["diff_sum"] == pytest.approx(sum(residuals))
    assert fit["r_squared"] == pytest.approx(1 - fit["sse"] / fit["sst"])


@pytest.mark.parametrize(
    ("rate", "base", "guess"),
    [(0.35, 510, 420), (0.06, 400, 510), (0.42, 440, 600), (0.15, 350, 420)],
)
def test_joint_fit(rate, base, guess):
    points = trace(rate=rate, baseline=base, start=100)
    fit = fit_exponential_decay(points, guess, True)
    assert fit["ach"] == pytest.approx(rate, abs=0.00001)
    assert fit["fitted_baseline_ppm"] == pytest.approx(base, abs=0.01)
    assert fit["fitted_start_ppm"] == pytest.approx(points[0][1], abs=0.01)
    assert fit["r_squared"] > 0.999999


def test_refinement_monotone_on_noisy_data():
    points = [(t, v + 4 * sin(9 * t)) for t, v in trace()]
    initial = fit_exponential_decay(points)["sse"]
    for budget in (0, 1, 5, 10, 25, 60, 100):
        fit = fit_exponential_decay(points, refine=True, max_iterations=budget)
        assert fit["sse"] <= initial + 1e-8
        assert 350 <= fit["fitted_baseline_ppm"] <= min(v for _, v in points) - 1
        initial = fit["sse"]
    assert fit["ach"] == pytest.approx(0.35, abs=0.01)
    assert fit["fitted_baseline_ppm"] == pytest.approx(510, abs=2)


def test_guide_average_and_bounds():
    rooms = [{"volume_m3": 85, "mean_co2_ppm": 1010}, {"volume_m3": 100, "mean_co2_ppm": 640}]
    result = calculate_average_ach(rooms)
    assert result["weighted_mean_co2_ppm"] == 810
    assert result["total_volume_m3"] == 185
    assert result["ach"] == pytest.approx(0.58, abs=0.005)
    assert result["production_ach_low"] == pytest.approx(0.40, abs=0.005)
    assert result["production_ach_high"] == pytest.approx(0.75, abs=0.005)
    assert result["sensor_ach_low"] == pytest.approx(0.46, abs=0.005)
    assert result["sensor_ach_high"] == pytest.approx(0.77, abs=0.01)
    assert result["ach_low"] == pytest.approx(0.32, abs=0.005)
    assert result["ach_high"] == pytest.approx(1, abs=0.01)


@pytest.mark.parametrize(("ppm", "ach"), [(602, 1.24), (988, 0.40)])
def test_windy_and_calm(ppm, ach):
    result = calculate_average_ach([{"volume_m3": 185, "mean_co2_ppm": ppm}], ppm_uncertainty=0)
    assert result["ach"] == pytest.approx(ach, abs=0.005)
    assert result["ach_low"] == result["production_ach_low"]
    assert result["ach_high"] == result["production_ach_high"]


@pytest.mark.parametrize(
    ("rate", "delta", "watts"), [(0.6, 23, 858), (1.24, 23, 1773), (1.24, 11, 848)]
)
def test_heat_loss(rate, delta, watts):
    result = calculate_ventilation_heat_loss(rate, 185, delta)
    assert result["w_per_k"] == pytest.approx(0.336 * rate * 185)
    assert result["watts"] == pytest.approx(watts, abs=0.5)


def test_bounds_near_outdoor_and_missing_data():
    room = {"volume_m3": 185, "mean_co2_ppm": 500}
    assert calculate_average_ach([room])["ach_high"] is None
    for ppm in [None, 420, 410]:
        assert calculate_average_ach([{**room, "mean_co2_ppm": ppm}])["ach"] is None
    with pytest.raises(ValueError):
        calculate_average_ach([{**room, "volume_m3": 0}])
    with pytest.raises(ValueError):
        calculate_average_ach([room], ppm_uncertainty=-5)


def test_detect_multiple_windows_and_wind():
    points = trace(4, rate=0.25) + trace(4, rate=0.55, start=5)
    result = detect_decay_windows(points, wind=[(-1, 2), (1, 6), (4.5, 11)])
    first, second = result["windows"]
    assert (first["start"], second["start"]) == (0, 5)
    assert first["avg_wind_speed"] == pytest.approx(5)
    assert second["avg_wind_speed"] == pytest.approx(11)
    assert first["duration_hours"] == 4
    assert result["median_ach"] == pytest.approx(0.4)


@pytest.mark.parametrize(
    "filters",
    [
        {"occupancy": [(0, "on")]},
        {"window": [(0, "open")]},
        {"window": [(0, "on")]},
        {"occupancy": [(0, "off"), (1.51, "on"), (1.52, "off")]},
        {"window": [(0, "closed"), (1.51, "open"), (1.52, "closed")]},
        {"occupancy": [(0, "unknown")]},
        {"min_duration_hours": 4},
        {"min_drop_ppm": 1000},
    ],
)
def test_automatic_exclusions(filters):
    assert detect_decay_windows(trace(3), **filters) == {"windows": [], "median_ach": None}


def test_automatic_drop_noise_and_gap_filters():
    for points in [
        trace(1),
        trace(3, amplitude=50),
        trace(3, rate=0.03, amplitude=3000),
        [(i / 12, 900 if i < 31 else 600) for i in range(37)],
        [(t, v) for t, v in trace(3) if t < 0.6 or t > 2.4],
    ]:
        assert not detect_decay_windows(points)["windows"]
    points = trace(3)
    points[19] = (points[19][0], points[18][1] + 9)
    assert len(detect_decay_windows(points)["windows"]) == 1
    assert not detect_decay_windows(points, noise_ppm=5)["windows"]
    points[19] = (points[19][0], None)
    assert not detect_decay_windows(points)["windows"]


def test_time_mean_excludes_unavailable_periods():
    assert time_mean([(0, 100), (1, None), (3, 200)], 0, 5) == pytest.approx(500 / 3)
    assert time_mean([], 0, 5) is None


def test_high_frequency_noise_reliability():
    from random import Random

    rng = Random(126)
    for frequency, trials in ((60, 100), (720, 12)):
        found = 0
        for _ in range(trials):
            points = [
                (i / frequency, 420 + 300 * exp(-0.35 * i / frequency) + rng.gauss(0, 5))
                for i in range(frequency * 4 + 1)
            ]
            windows = detect_decay_windows(points)["windows"]
            found += any(w["duration_hours"] > 3.5 and abs(w["ach"] - 0.35) < 0.05 for w in windows)
        assert found / trials > 0.95


def test_trim_bounce_and_fit_unsmoothed_readings():
    points = [(i / 60, 450 + 510 * exp(-0.4 * i / 60)) for i in range(241)]
    points[121] = (121 / 60, points[120][1] + 12)
    bounce = [(4 + i / 60, points[-1][1] + i) for i in range(1, 10)]
    (window,) = detect_decay_windows(points + bounce)["windows"]
    assert window["end"] == 4 and window["end_ppm"] == points[-1][1]
    direct = fit_exponential_decay(points, refine=True, include_curve=False)
    assert "fitted_curve" not in direct
    for key in (
        "ach",
        "r_squared",
        "fitted_start_ppm",
        "fixed_outdoor_ach",
        "baseline_unstable",
        "baseline_drift_ppm",
        "baseline_hit_bound",
    ):
        assert direct[key] == window[key]
    rise = [(4 + i / 60, points[-1][1] + 4 * i) for i in range(1, 40)]
    assert detect_decay_windows(points + rise)["windows"][0]["end"] == 4


def test_gap_floor_and_explicit_limit():
    points = [(t, v) for t, v in trace(3) if t < 1.1 or t > 1.9]
    assert detect_decay_windows(points)["windows"]
    assert not detect_decay_windows(points, max_gap_hours=0.5)["windows"]


def test_short_outage_guards_and_gate_events():
    from custom_components.co2_ach_monitor.math_engine import bridge_outages

    valid = [(0, 800), (165 / 3600, None), (180 / 3600, 795)]
    assert list(bridge_outages(valid)) == [valid[0], valid[2]]
    for invalid in (
        [valid[0], (164 / 3600, None), valid[2]],
        [valid[0], valid[1], (180 / 3600, 794)],
        [valid[0], (170 / 3600, None), (181 / 3600, 800)],
        [valid[0], valid[1], (166 / 3600, None), valid[2]],
        valid[:2],
        valid[1:],
    ):
        assert list(bridge_outages(invalid)) == invalid
    points = [(i / 60, 450 + 510 * exp(-0.4 * i / 60)) for i in range(181)]
    points.insert(90, (1.5 - 15 / 3600, None))
    assert len(detect_decay_windows(points)["windows"]) == 1
    for gate in ("occupancy", "window"):
        result = detect_decay_windows(points, **{gate: [(0, "off"), (1.497, "on"), (1.499, "off")]})
        assert not result["windows"]


@pytest.mark.parametrize(
    ("base", "unstable", "bound"), [(420, False, False), (510, True, False), (350, True, True)]
)
def test_baseline_diagnostics(base, unstable, bound):
    points = trace(baseline=base)
    result = fit_exponential_decay(points, refine=True)
    assert result["fixed_outdoor_ach"] == fit_exponential_decay(points)["ach"]
    assert result["baseline_drift_ppm"] == base - 420
    assert result["baseline_hit_bound"] is bound
    assert result["baseline_unstable"] is unstable


def test_baseline_identifiability_and_below_floor():
    ambiguous = trace(1, rate=0.6, baseline=490, amplitude=120)
    fit = fit_exponential_decay(ambiguous, refine=True)
    assert abs(fit["baseline_drift_ppm"]) < 80 and not fit["baseline_hit_bound"]
    assert abs(fit["ach"] - fit["fixed_outdoor_ach"]) > 0.4 * fit["ach"]
    assert fit["baseline_unstable"]
    points = trace(5, rate=0.6, baseline=330, amplitude=300)
    (window,) = detect_decay_windows(points, baseline_ppm=750)["windows"]
    assert window["fitted_baseline_ppm"] == points[-1][1] - 1 < 350
    assert window["baseline_hit_bound"] and window["baseline_unstable"]
    assert window["fixed_outdoor_ach"] is None


@pytest.mark.parametrize(
    ("points", "reason"),
    [
        (trace(1), "too_short"),
        (trace(4, amplitude=50), "small_drop"),
        (trace(3, rate=0.03, amplitude=3000), "rate_out_of_range"),
        ([(0, 900), (1, 899), (2, 898), (3, 500)], "poor_fit"),
    ],
)
def test_rejected_diagnostics(points, reason):
    result = detect_decay_windows(points, include_diagnostics=True)
    assert not result["windows"]
    (candidate,) = result["rejected_candidates"]
    assert candidate["reason"] == reason and candidate["ended_by"] == "end"
    assert (candidate["ach"] is None) == (reason in ("too_short", "small_drop"))


def test_many_rejections_are_bounded():
    points = [(i / 600, 900 - i % 6 * 15) for i in range(14400)]
    result = detect_decay_windows(points, include_diagnostics=True)
    assert len(result["rejected_candidates"]) <= 3
