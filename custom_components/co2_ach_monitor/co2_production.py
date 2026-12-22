"""Occupant generation rates and daily schedules (Indoor Air 2017, 27:868-879)."""

import re
from bisect import bisect_right
from math import fsum, isfinite

# Source: https://github.com/openenergymonitor/tools/tree/main/www/tools/co2_sim
ACTIVITY_MET = {
    "Away": 0.0,
    "Sleeping": 0.95,
    "Sitting": 1.3,
    "Office tasks": 1.5,
    "Light activity": 2.0,
    "Moderate activity": 3.0,
    "Play": 3.0,
    "Standing tasks": 3.0,
    "Cooking": 3.3,
    "Cleaning": 3.5,
    "Exercise": 4.0,
}
AGES = (0, 1, 3, 6, 11, 16, 21, 30, 40, 50, 60, 70, 80)
MET = (1, 1.2, 1.4, 1.6, 2, 3, 4)
# Rows follow AGES and columns follow MET. Units are 0.0001 L/s.
RATES = {
    "male": (
        (9, 11, 13, 14, 18, 27, 36),
        (15, 18, 21, 24, 30, 44, 59),
        (19, 23, 26, 30, 38, 57, 75),
        (25, 30, 35, 40, 50, 75, 100),
        (34, 41, 48, 54, 68, 102, 136),
        (37, 45, 53, 60, 75, 113, 150),
        (39, 48, 56, 64, 80, 120, 160),
        (37, 46, 53, 61, 76, 114, 152),
        (38, 46, 54, 62, 77, 116, 155),
        (38, 46, 54, 62, 77, 116, 154),
        (33, 40, 46, 53, 66, 99, 133),
        (31, 38, 45, 51, 64, 95, 127),
        (30, 36, 42, 48, 60, 90, 120),
    ),
    "female": (
        (8, 10, 12, 14, 17, 25, 34),
        (14, 17, 20, 22, 28, 42, 56),
        (17, 21, 24, 28, 35, 52, 70),
        (23, 27, 32, 37, 46, 69, 92),
        (29, 35, 41, 47, 58, 88, 117),
        (29, 36, 42, 47, 59, 89, 119),
        (31, 38, 44, 50, 63, 94, 126),
        (29, 35, 41, 47, 59, 88, 118),
        (29, 36, 42, 48, 60, 90, 119),
        (30, 36, 42, 48, 60, 90, 120),
        (27, 33, 38, 44, 55, 82, 110),
        (26, 32, 37, 42, 53, 79, 106),
        (25, 30, 35, 40, 50, 75, 101),
    ),
}
DEFAULT_OCCUPANTS = [
    {"gender": "male", "age": 38},
    {"gender": "female", "age": 38},
    {"gender": "female", "age": 4},
    {"gender": "male", "age": 0},
]
DEFAULT_SCHEDULE = [
    {"start": "00:00", "person_activities": ["Sleeping", "Sleeping", "Sleeping", "Sleeping"]},
    {"start": "07:30", "person_activities": ["Standing tasks", "Standing tasks", "Play", "Play"]},
    {"start": "08:30", "person_activities": ["Away", "Away", "Away", "Away"]},
    {"start": "12:00", "person_activities": ["Cooking", "Sitting", "Sitting", "Play"]},
    {"start": "13:00", "person_activities": ["Light activity", "Sitting", "Play", "Play"]},
    {"start": "17:00", "person_activities": ["Sitting", "Cooking", "Sitting", "Sitting"]},
    {"start": "18:00", "person_activities": ["Sitting", "Sitting", "Play", "Play"]},
    {"start": "22:00", "person_activities": ["Sleeping", "Sleeping", "Sleeping", "Sleeping"]},
]


def calculate_co2_rate(age, gender, activity, *, interpolate_age=False):
    """Return L/s. Default to the age band used by the reference simulator."""
    if not isinstance(age, (int, float)) or isinstance(age, bool) or not isfinite(age) or age < 0:
        raise ValueError("Age must be a finite, nonnegative number")
    if gender not in RATES or activity not in ACTIVITY_MET:
        raise ValueError("Unknown gender or activity")
    met = ACTIVITY_MET[activity]
    if not met:
        return 0.0
    i = bisect_right(AGES, age) - 1
    # Sleeping (0.95) extrapolates from the first two columns in the source.
    j = max(0, min(len(MET) - 2, bisect_right(MET, met) - 1))
    fraction = (met - MET[j]) / (MET[j + 1] - MET[j])

    def rate(index):
        row = RATES[gender][index]
        return row[j] + fraction * (row[j + 1] - row[j])

    value = rate(i)
    if interpolate_age and i + 1 < len(AGES):
        value += (rate(i + 1) - value) * (age - AGES[i]) / (AGES[i + 1] - AGES[i])
    return value / 10000.0


def calculate_schedule(occupants, schedule, *, interpolate_age=False):
    """Integrate a full civil day in minutes, without rounding intermediate rates."""
    if not occupants or not schedule:
        raise ValueError("Provide at least one occupant and one interval")
    times = []
    for row in schedule:
        start = row["start"]
        if not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", start):
            raise ValueError("Expected an HH:MM time")
        minute = int(start[:2]) * 60 + int(start[3:])
        if (not times and minute) or (times and minute <= times[-1]):
            raise ValueError("Times must start at midnight and increase strictly")
        if len(row["person_activities"]) != len(occupants):
            raise ValueError("Provide one activity per person per interval")
        times.append(minute)
    times.append(1440)
    intervals = []
    for i, row in enumerate(schedule):
        lph = 3600 * fsum(
            calculate_co2_rate(
                person["age"], person["gender"], activity, interpolate_age=interpolate_age
            )
            for person, activity in zip(occupants, row["person_activities"], strict=True)
        )
        hours = (times[i + 1] - times[i]) / 60
        intervals.append(
            {
                "start": row["start"],
                "end": schedule[i + 1]["start"] if i + 1 < len(schedule) else "24:00",
                "duration_hours": hours,
                "liters_per_hour": lph,
                "liters": lph * hours,
            }
        )
    return {"intervals": intervals, "daily_co2_liters": fsum(i["liters"] for i in intervals)}
