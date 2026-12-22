"""Regression checks for table units, age bands and full-day integration."""

import pytest

from custom_components.co2_ach_monitor.co2_production import (
    ACTIVITY_MET,
    AGES,
    DEFAULT_OCCUPANTS,
    DEFAULT_SCHEDULE,
    RATES,
    calculate_co2_rate,
    calculate_schedule,
    scaled_production_bounds,
)


@pytest.mark.parametrize(
    ("age", "gender", "activity", "rate"),
    [
        (0, "male", "Away", 0),
        (0, "female", "Sleeping", 0.00075),
        (1, "male", "Exercise", 0.0059),
        (3, "female", "Play", 0.0052),
        (6, "male", "Sitting", 0.00325),
        (11, "female", "Office tasks", 0.0044),
        (16, "male", "Cooking", 0.01241),
        (21, "female", "Cleaning", 0.011),
        (30, "male", "Sitting", 0.00495),
        (40, "female", "Light activity", 0.006),
        (50, "male", "Standing tasks", 0.0116),
        (60, "female", "Moderate activity", 0.0082),
        (70, "male", "Exercise", 0.0127),
        (80, "female", "Exercise", 0.0101),
        (92, "male", "Exercise", 0.012),
    ],
)
def test_reference_rates(age, gender, activity, rate):
    assert calculate_co2_rate(age, gender, activity) == pytest.approx(rate)
    assert calculate_co2_rate(age, gender, activity, interpolate_age=True) == pytest.approx(rate)


def test_all_rates_and_interpolation():
    for gender, rows in RATES.items():
        assert len(rows) == len(AGES) == 13
        for age in AGES:
            for activity in ACTIVITY_MET:
                assert 0 <= calculate_co2_rate(age, gender, activity) <= 0.016
    assert calculate_co2_rate(4.5, "female", "Play") == pytest.approx(0.0052)
    assert calculate_co2_rate(4.5, "female", "Play", interpolate_age=True) == pytest.approx(0.00605)
    assert calculate_co2_rate(35, "male", "Sitting", interpolate_age=True) == pytest.approx(
        0.004975
    )


def test_reference_family_schedule():
    family = [
        {"gender": "male", "age": 38},
        {"gender": "female", "age": 38},
        {"gender": "female", "age": 4},
        {"gender": "male", "age": 0},
    ]
    default = calculate_schedule(family, DEFAULT_SCHEDULE)
    assert default["daily_co2_liters"] == pytest.approx(1057.329)
    assert sum(row["duration_hours"] for row in default["intervals"]) == 24
    assert default["intervals"][2]["liters_per_hour"] == 0
    assert default["intervals"][-1]["end"] == "24:00"
    linear = calculate_schedule(family, DEFAULT_SCHEDULE, interpolate_age=True)
    assert linear["daily_co2_liters"] == pytest.approx(1093.713)


def test_average_profiles():
    for male, female, average in zip(RATES["male"], RATES["female"], RATES["average"], strict=True):
        assert average == tuple((m + f) / 2 for m, f in zip(male, female, strict=True))
    for activity in ACTIVITY_MET:
        expected = (
            sum(
                calculate_co2_rate(38, gender, activity, interpolate_age=True)
                for gender in ("male", "female")
            )
            / 2
        )
        assert calculate_co2_rate(
            38, "unspecified", activity, interpolate_age=True
        ) == pytest.approx(expected)
    assert [{"gender": "average", "age": age} for age in (38, 38, 4, 0)] == DEFAULT_OCCUPANTS
    people = [
        {"age": 38},
        {"age": 38, "profile": "average"},
        {"age": 4, "gender": "unspecified"},
        {"age": 0, "profile": "unspecified"},
    ]
    example = calculate_schedule(DEFAULT_OCCUPANTS, DEFAULT_SCHEDULE)
    assert calculate_schedule(people, DEFAULT_SCHEDULE) == example
    assert example["daily_co2_liters"] == pytest.approx(1060.119)


@pytest.mark.parametrize(
    ("old", "low", "high", "new", "expected"),
    [
        (1000, 600, 1600, 750, (450, 1200)),
        (1000, 0, 1600, 5000, (0, 5000)),
        (1000, 1000, 1000, 500.2, (500, 501)),
        (0, 0, 500, 600, (420, 780)),
        (200, 500, 700, 600, (420, 780)),
        (900, 500, 700, 600, (420, 780)),
    ],
)
def test_scaled_bounds(old, low, high, new, expected):
    config = {"daily_co2_liters": old, "daily_co2_low_liters": low, "daily_co2_high_liters": high}
    bounds = scaled_production_bounds(config, new)
    assert (bounds["daily_co2_low_liters"], bounds["daily_co2_high_liters"]) == expected
    assert all(isinstance(n, int) for n in bounds.values())


def test_minute_precision():
    result = calculate_schedule(
        [{"age": 30, "gender": "male"}],
        [
            {"start": "00:00", "person_activities": ["Sitting"]},
            {"start": "00:01", "person_activities": ["Away"]},
        ],
    )
    assert result["intervals"][0]["liters_per_hour"] == pytest.approx(17.82)
    assert result["daily_co2_liters"] == pytest.approx(17.82 / 60)


@pytest.mark.parametrize(
    "times",
    [
        [],
        ["08:00"],
        ["00:00", "24:00"],
        ["00:00", "01:60"],
        ["00:00", "02:00", "01:00"],
        ["00:00", "00:00"],
        ["0:00"],
    ],
)
def test_invalid_times(times):
    with pytest.raises(ValueError):
        calculate_schedule(
            DEFAULT_OCCUPANTS, [{"start": t, "person_activities": ["Away"] * 4} for t in times]
        )


@pytest.mark.parametrize(
    ("age", "gender", "activity"),
    [
        (-1, "male", "Sitting"),
        (float("nan"), "female", "Away"),
        (30, "other", "Sitting"),
        (21, "female", "Unknown"),
    ],
)
def test_invalid_rate(age, gender, activity):
    with pytest.raises(ValueError):
        calculate_co2_rate(age, gender, activity)


def test_activity_count_must_match():
    with pytest.raises(ValueError):
        calculate_schedule(DEFAULT_OCCUPANTS[:1], DEFAULT_SCHEDULE)
