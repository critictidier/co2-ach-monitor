"""Calendar, rejected-fall explanations and room KPI parity on simulated events."""

from datetime import UTC, datetime, timedelta
from math import exp
from statistics import median

import pytest

from custom_components.co2_ach_monitor.analysis import analyze
from custom_components.co2_ach_monitor.const import DEFAULTS

START = datetime(2026, 1, 1, tzinfo=UTC)
ORIGIN = round(START.timestamp() * 1000)
HOUR = 3600000
ROOM = {
    "id": "r1",
    "name": "Room",
    "volume_m3": 50,
    "co2_entity": "sensor.sample",
    "color": "#4269D0",
}


def day(left, right):
    return {"start_ms": ORIGIN + left * HOUR, "end_ms": ORIGIN + right * HOUR}


def fall(start=0, hours=4, rate=0.4, amplitude=500):
    return [(start + i / 12, 430 + amplitude * exp(-rate * i / 12)) for i in range(12 * hours + 1)]


def series(points, *, hours=24, gates=None, days=None, include_decay=True):
    gates = gates or {}
    room = {**ROOM, **{k: "binary_sensor." + k for k in gates}}
    return analyze(
        {**DEFAULTS, "rooms": [room]},
        {ROOM["co2_entity"]: points, **{room[k]: v for k, v in gates.items()}},
        START,
        START + timedelta(hours=hours),
        days=days,
        include_decay=include_decay,
    )


def test_calendar_end_assignment_latest_and_partial_dst_days():
    bounds = [day(0, 23), day(23, 48), day(48, 72)]
    data = series(fall(19) + fall(24) + fall(44), hours=72, days=bounds)
    first, second, last = data["daily_status"]
    assert first["status"] == second["status"] == "detected"
    assert first["coverage_pct"] < 50
    assert first["window"] == data["windows"][0]
    assert second["window"] == data["windows"][-1]
    assert second["window"]["end_ms"] == bounds[1]["end_ms"]
    assert second["ach"] == second["room_median_ach"] == second["window"]["ach"]
    assert second["candidate"] is second["reason"] is None
    assert last["status"] == "no_decay" and last["reason"] == "small_drop"
    assert [
        {k: v for k, v in row.items() if k in ("start_ms", "end_ms")}
        for row in data["daily_status"]
    ] == bounds


def test_utc_defaults_and_coverage_threshold():
    data = series([(0, 800), (12, None), (37, 800), (48, None)], hours=51)
    a, b, c = data["daily_status"]
    assert a["coverage_pct"] == 50 and a["status"] == "no_decay"
    assert b["coverage_pct"] == pytest.approx(1100 / 24) and b["status"] == "no_readings"
    assert c == {
        **day(48, 51),
        "coverage_pct": 0,
        "status": "no_readings",
        "reason": "no_data",
        "window": None,
        "candidate": None,
        "ach": None,
        "room_median_ach": None,
    }
    assert not series([], days=[])["daily_status"]
    with pytest.raises(ValueError):
        series([], days=[day(5, 4)])


@pytest.mark.parametrize(
    ("key", "reason"), [("occupancy_entity", "occupied"), ("window_entity", "window_open")]
)
def test_exclusion_must_have_interrupted_or_suppressed_a_fall(key, reason):
    shallow = series(
        [*fall(hours=9, amplitude=97), (10, 650)], gates={key: [(0, "off"), (9.5, "on")]}
    )
    (row,) = shallow["daily_status"]
    assert row["reason"] == "small_drop" and row["candidate"]["ended_by"] == reason
    assert row["candidate"] == shallow["rejected_candidates"][0]
    assert set(row["candidate"]) == {
        "start_ms",
        "end_ms",
        "duration_hours",
        "drop_ppm",
        "reason",
        "ended_by",
        "ach",
        "r_squared",
    }
    cut = series(fall(hours=3), gates={key: [(0, "off"), (1.49, "on"), (1.51, "off")]})
    assert cut["daily_status"][0]["reason"] == reason
    blocked = series(fall(), gates={key: [(0, "on"), (5, "off")]})
    assert blocked["daily_status"][0]["reason"] == reason
    clear = series([(0, 750)], gates={key: [(0, "on"), (10, "off")]})
    assert clear["daily_status"][0]["reason"] == "small_drop"
    blocked = series([(0, 750)], gates={key: [(0, "on")]})
    assert blocked["daily_status"][0]["reason"] == reason


@pytest.mark.parametrize("events", [[], [(0, "unavailable")], [(0, "unknown")]])
def test_missing_gates_are_not_occupation(events):
    data = series(fall(), gates={"occupancy_entity": events})
    assert not data["windows"]
    assert data["daily_status"][0]["reason"] == data["last_skip_reason"] == "sensor_missing"
    assert data["rooms"][0]["last_skip_reason"] == "sensor_missing"


def test_unknown_window_during_vacancy_does_not_imply_open():
    gates = {
        "occupancy_entity": [(0, "on"), (4, "off")],
        "window_entity": [(0, "closed"), (4, "unknown")],
    }
    assert series([(0, 750)], gates=gates)["daily_status"][0]["reason"] == "occupied"


def test_overlapping_room_occupancy_preserves_one_suppressed_fall():
    rooms = [
        {
            **ROOM,
            "id": str(i),
            "co2_entity": f"sensor.test{i}",
            "occupancy_entity": f"binary_sensor.sample{i}",
        }
        for i in range(2)
    ]
    events = {r["co2_entity"]: fall() for r in rooms}
    events[rooms[0]["occupancy_entity"]] = [(0, "on"), (2.5, "off")]
    events[rooms[1]["occupancy_entity"]] = [(0, "off"), (1.5, "on")]
    rooms[0]["window_entity"] = "binary_sensor.sample_window"
    events[rooms[0]["window_entity"]] = [(0, "off"), (2, "on"), (3, "off")]
    data = analyze({**DEFAULTS, "rooms": rooms}, events, START, START + timedelta(hours=4))
    (rejected,) = data["rejected_candidates"]
    assert rejected["reason"] == "occupied" and rejected["duration_hours"] == 4


def test_cached_subperiod_after_last_model_hour_has_no_coverage():
    data, calendar = analyze(
        {**DEFAULTS, "rooms": [ROOM], "outdoor_co2_mode": "open_meteo"},
        {},
        START,
        START + timedelta(hours=1),
        model_points=[(ORIGIN, 450)],
        return_calendar=True,
    )
    period = {"start_ms": ORIGIN + HOUR, "end_ms": ORIGIN + HOUR + 900000}
    (row,) = calendar.project(data, None, [period])["subperiod_baselines"]
    assert row["outdoor_coverage_pct"] == 0 and row["baseline_source"] == "fallback"


def test_gap_and_average_only_lane():
    events = [*fall(hours=1), (1.1, None), (1.2, 750)]
    assert series(events)["daily_status"][0]["reason"] == "gap"
    data = series(events, include_decay=False)
    assert data["daily_status"][0]["coverage_pct"] == pytest.approx(100 * 23.9 / 24)
    assert data["daily_status"][0]["reason"] is None
    assert data["windows"] == data["rejected_candidates"] == []


def test_bounded_rejections_ordered_with_largest_primary():
    events = [point for k in range(12) for point in fall(2 * k, 1, amplitude=300 + 30 * k)]
    data = series(events)
    rejected = data["rejected_candidates"]
    assert len(rejected) == 3
    assert data["daily_status"][0]["candidate"] == rejected[-1]
    assert rejected[-1]["drop_ppm"] > rejected[0]["drop_ppm"]
    assert data["daily_status"][0]["reason"] == "too_short"


def test_room_median_is_independent_of_whole_building_fit():
    rooms = [
        {**ROOM, "co2_entity": f"sensor.test{i}", "id": f"r{i}", "volume_m3": vol}
        for i, vol in enumerate((100, 25, 25))
    ]
    events = {
        r["co2_entity"]: fall(rate=rate) for r, rate in zip(rooms, (0.25, 0.65, 0.01), strict=True)
    }
    data = analyze({**DEFAULTS, "rooms": rooms}, events, START, START + timedelta(hours=4))
    (row,) = data["daily_status"]
    fits = row["window"]["room_fits"]
    assert fits["r2"] is None
    assert row["room_median_ach"] == median([fits["r0"]["ach"], fits["r1"]["ach"]])
    assert row["room_median_ach"] == pytest.approx(0.45, abs=1e-5)
    assert row["room_median_ach"] != pytest.approx(row["ach"])
