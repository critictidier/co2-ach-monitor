"""Caching, compact Recorder reads and chart thinning must not change the results."""

import asyncio
import sys
from datetime import UTC, datetime, timedelta
from importlib.util import module_from_spec, spec_from_file_location
from itertools import pairwise
from math import exp, inf, sin
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
import voluptuous as vol

from custom_components.co2_ach_monitor.analysis import _chart_points, analyze
from custom_components.co2_ach_monitor.const import DOMAIN
from custom_components.co2_ach_monitor.math_engine import time_mean

COMPONENT = Path(__file__).resolve().parents[1] / "custom_components" / DOMAIN
NOW = datetime.now(UTC)
HOUR = timedelta(hours=1)
MINUTE = timedelta(minutes=1)
CO2, OFFICE, WIND = "sensor.living_co2", "sensor.office_co2", "sensor.wind"
INDOOR, WINDOW = "sensor.indoor", "binary_sensor.window"
ROOM = {
    "id": "room1",
    "name": "Living room",
    "co2_entity": CO2,
    "volume_m3": 50,
    "color": "#4269D0",
    "occupancy_entity": None,
    "window_entity": None,
}


class Recorder:
    """Follow the query semantics of Recorder for rows of (time, state, unit)."""

    def __init__(self):
        self.rows = {}
        self.hourly = {}
        self.short_term = {}
        self.style = "compressed"
        self.history = Mock(side_effect=self._history)
        self.statistics = Mock(side_effect=self._statistics)

    @property
    def queries(self):
        return self.history.call_count + self.statistics.call_count

    def _history(self, hass, start, end, entity_ids, no_attributes, **kwargs):
        assert entity_ids
        assert kwargs == {
            "include_start_time_state": True,
            "significant_changes_only": False,
            "minimal_response": True,
            "compressed_state_format": True,
        }
        result = {}
        for key in entity_ids:
            before = [row for row in self.rows.get(key, []) if row[0] < start]
            rows = before[-1:] + [r for r in self.rows.get(key, []) if start <= r[0] < end]
            items = []
            previous = None
            for ts, value, unit in rows:
                attributes = {} if no_attributes else {"unit_of_measurement": unit}
                if self.style == "compressed" and value != previous:
                    items.append({"s": value, "lu": ts.timestamp()})
                    if not no_attributes and len(items) == 1:
                        items[0]["a"] = attributes
                elif self.style == "state" or not items:
                    items.append(
                        SimpleNamespace(state=value, last_changed=ts, attributes=attributes)
                    )
                elif value != previous:
                    items.append({"state": value, "last_changed": ts.isoformat()})
                previous = value
            if items:
                result[key] = items
        return result

    def _statistics(self, hass, start, end, ids, period, units, types):
        assert types == {"mean"}
        if period == "5minute":
            return self.short_term
        assert period == "hour"
        return {
            key: [row for row in self.hourly[key] if start.timestamp() <= row["start"]]
            for key in ids
            if key in self.hourly
        }


@pytest.fixture
def app(monkeypatch):
    async def execute(func, *args):
        return func(*args)

    class Base:
        def __init__(self, hass, *args, **kwargs):
            self.hass = hass
            self.data = None

        async def async_refresh(self):
            self.data = await self._async_update_data()

    class UpdateFailed(Exception):
        pass

    def stub(path, **attributes):
        monkeypatch.setitem(sys.modules, path, SimpleNamespace(**attributes))

    stub("sqlalchemy.exc", SQLAlchemyError=type("SQLAlchemyError", (Exception,), {}))
    stub(f"custom_components.{DOMAIN}.repairs", check_sources=Mock())
    db = Recorder()
    executor = SimpleNamespace(async_add_executor_job=AsyncMock(side_effect=execute))
    stub(
        "homeassistant.components.recorder",
        get_instance=lambda hass: executor,
        history=SimpleNamespace(get_significant_states=db.history),
        statistics=SimpleNamespace(statistics_during_period=db.statistics),
    )
    stub(
        "homeassistant.helpers.update_coordinator",
        DataUpdateCoordinator=Base,
        UpdateFailed=UpdateFailed,
    )
    stub(
        "homeassistant.util.unit_conversion",
        SpeedConverter=SimpleNamespace(
            VALID_UNITS={"km/h", "m/s"}, convert=lambda v, u, t: v / 3.6 if u == "km/h" else v
        ),
        TemperatureConverter=SimpleNamespace(
            VALID_UNITS={"°C", "°F"}, convert=lambda v, u, t: (v - 32) / 1.8 if u == "°F" else v
        ),
    )
    fetch = AsyncMock(return_value=[])
    stub(f"custom_components.{DOMAIN}.open_meteo", async_fetch=fetch)
    stub("homeassistant.auth.permissions.const", POLICY_READ="read")
    schemas = {}

    def register(schema):
        schemas[schema["type"]] = vol.Schema({**schema, vol.Required("id"): int})
        return lambda func: func

    stub(
        "homeassistant.components",
        websocket_api=SimpleNamespace(
            websocket_command=register, async_response=lambda f: f, async_register_command=Mock()
        ),
    )

    def load(name):
        path = f"custom_components.{DOMAIN}.{name}"
        spec = spec_from_file_location(path, COMPONENT / f"{name}.py")
        module = module_from_spec(spec)
        monkeypatch.setitem(sys.modules, path, module)
        spec.loader.exec_module(module)
        return module

    class _FrozenMeta(type):
        def __instancecheck__(cls, instance):
            return isinstance(instance, datetime)

    class _FrozenDateTime(datetime, metaclass=_FrozenMeta):
        @classmethod
        def now(cls, tz=None):
            return NOW if tz is UTC else datetime.now(tz)

    module, api = load("coordinator"), load("websocket_api")
    module.datetime = _FrozenDateTime
    module.monotonic = Mock(return_value=1000)
    units = {WIND: "km/h", INDOOR: "°F"}
    hass = SimpleNamespace(
        is_running=False,
        async_create_task=asyncio.create_task,
        data={},
        states=SimpleNamespace(
            get=lambda key: (
                SimpleNamespace(attributes={"unit_of_measurement": units[key]})
                if key in units
                else None
            )
        ),
        async_add_executor_job=AsyncMock(side_effect=execute),
        config_entries=SimpleNamespace(
            async_update_entry=lambda entry, options: setattr(entry, "options", options)
        ),
    )
    entry = SimpleNamespace(
        entry_id="example", data={"name": "House", "rooms": [dict(ROOM)]}, options={}
    )
    coordinator = module.AnalysisCoordinator(hass, entry)
    hass.data[DOMAIN] = {"entries": {"example": coordinator}}
    api.register_commands(hass)

    def request(command, start=None, end=None, **fields):
        for key, moment in (("start_iso", start), ("end_iso", end)):
            if moment:
                fields[key] = moment.isoformat()
        kind = f"{DOMAIN}/{command}"
        connection = SimpleNamespace(
            user=SimpleNamespace(is_admin=True), send_result=Mock(), send_error=Mock()
        )
        message = schemas[kind]({"type": kind, "id": 1, **fields})
        asyncio.run(api.handle_command(hass, connection, message))
        if connection.send_error.called:
            return connection.send_error.call_args.args[1:]
        return connection.send_result.call_args.args[1]

    return SimpleNamespace(
        module=module,
        coordinator=coordinator,
        entry=entry,
        hass=hass,
        db=db,
        fetch=fetch,
        units=units,
        clock=module.monotonic,
        executor=executor,
        request=request,
        refresh=lambda: asyncio.run(coordinator.async_refresh()),
    )


def decay_rows(start, count, step=MINUTE, rate=0.4):
    """Slightly noisy decay at irregular sub-second times."""
    return [
        (
            start + i * step + timedelta(microseconds=(i * 7919) % 999983),
            str(520 + 900 * exp(-rate * i * step / HOUR) + 2 * sin(i)),
            "ppm",
        )
        for i in range(count)
    ]


def week():
    return NOW - timedelta(days=7), NOW


# 1. Scheduled results and the short cache


def test_live_window_answers_without_queries(app):
    app.db.rows[CO2] = decay_rows(NOW - 10 * HOUR, 300)
    app.refresh()
    queries, analyses = app.db.queries, app.hass.async_add_executor_job.await_count
    start, end = week()
    assert app.request("get_series") is app.coordinator.data
    for shift in (timedelta(0), 14 * MINUTE):
        assert app.request("get_series", start + shift, end + shift) is app.coordinator.data
    assert app.db.queries == queries
    assert app.hass.async_add_executor_job.await_count == analyses
    # A moved edge beyond the refresh cadence needs a new query.
    assert app.request("get_series", start, end + 16 * MINUTE) is not app.coordinator.data
    assert app.request("get_series", start - 16 * MINUTE, end) is not app.coordinator.data
    assert "subperiod_baselines" in app.request("get_series", start, end, subperiods=[])


def test_live_window_expires(app):
    app.refresh()
    queries = app.db.queries
    app.clock.return_value += 900
    assert app.request("get_series", *week()) is not app.coordinator.data
    assert app.db.queries > queries


def test_force_refresh_and_invalidation(app):
    app.refresh()
    scheduled = app.coordinator.data
    app.db.rows[CO2] = [(NOW - 5 * HOUR, "800", "ppm")]
    assert app.request("get_series", *week()) is scheduled
    forced = app.request("get_series", *week(), force_refresh=True)
    assert forced["average"]["weighted_mean_co2_ppm"] == 800
    # Reopening the panel does not go back to the older result.
    assert app.request("get_series", *week()) is forced
    assert app.coordinator.data is scheduled
    app.refresh()
    assert app.request("get_series", *week()) is app.coordinator.data is not scheduled
    with pytest.raises(vol.Invalid):
        app.request("get_series", force_refresh="maybe")
    with pytest.raises(vol.Invalid):
        app.request("fit_decay", *week(), force_refresh=True)


def test_recent_results(app):
    start, end = NOW - timedelta(days=5), NOW - timedelta(days=2)
    assert app.request("get_series", start, end) is not app.request("get_series", start, end)
    app.refresh()
    first = app.request("get_series", start, end)
    queries = app.db.queries
    assert app.request("get_series", start + 50 * MINUTE / 60, end) is first
    assert app.db.queries == queries
    assert app.request("get_series", start + 2 * MINUTE, end) is not first
    app.clock.return_value += 299
    assert app.request("get_series", start, end) is first
    app.clock.return_value += 1
    assert app.request("get_series", start, end) is not first
    again = app.request("get_series", start, end)
    app.refresh()
    assert app.request("get_series", start, end) is not again
    for i in range(20):
        app.request("get_series", start - i * HOUR, end)
    cache = app.coordinator._cache
    assert len(cache.results) == 8 and len(cache.snapshots) == 3


def test_subperiods_follow_the_live_edge(app):
    app.entry.options["outdoor_co2_entity"] = "sensor.outdoor"
    app.db.rows["sensor.outdoor"] = [(NOW - 90 * HOUR, "450", "ppm")]
    app.refresh()
    start, end = NOW - timedelta(days=3), NOW
    middle = round((NOW - 30 * HOUR).timestamp() * 1000)

    def periods(shift=0):
        edges = [round(start.timestamp() * 1000) + shift, middle, round(end.timestamp() * 1000)]
        edges[-1] += shift
        return [{"start_ms": a, "end_ms": b} for a, b in pairwise(edges)]

    first = app.request("get_series", start, end, subperiods=periods())
    queries = app.db.queries
    later = timedelta(seconds=20)
    moved = app.request("get_series", start + later, end + later, subperiods=periods(20000))
    assert app.db.queries == queries
    assert [
        {k: row[k] for k in ("start_ms", "end_ms")} for row in moved["subperiod_baselines"]
    ] == periods(20000)
    assert [row["baseline_ppm"] for row in moved["subperiod_baselines"]] == [450, 450]
    assert [row["end_ms"] for row in first["subperiod_baselines"]] == [
        middle,
        periods()[1]["end_ms"],
    ]
    app.request("get_series", start, end, subperiods=periods()[:1])
    assert app.db.queries == queries
    # A cached answer must not hide an invalid request.
    bad = [{**periods()[0], "start_ms": periods()[0]["start_ms"] - 1}, periods()[1]]
    assert app.request("get_series", start, end, subperiods=bad)[0] == "invalid_input"


def test_settings_change_bypasses_cache(app):
    app.db.rows[CO2] = [(NOW - 200 * HOUR, "900", "ppm")]
    app.refresh()
    before = app.request("get_series", *week())
    app.entry.options = {"daily_co2_liters": 500}
    after = app.request("get_series", *week())
    assert after["average"]["ach"] == pytest.approx(before["average"]["ach"] / 2)
    asyncio.run(app.coordinator.async_set_production(2000))
    assert app.request("get_series", *week()) is app.coordinator.data
    assert app.coordinator.data["average"]["ach"] == pytest.approx(before["average"]["ach"] * 2)


def test_slow_request_cannot_restore_outdated_data(app):
    app.refresh()
    start, end = NOW - timedelta(days=5), NOW - timedelta(days=2)

    async def refresh_while_reading():
        read = app.coordinator._async_read
        started, finish = asyncio.Event(), asyncio.Event()

        async def slow(*args):
            snapshot = await read(*args)
            started.set()
            await finish.wait()
            return snapshot

        app.coordinator._async_read = slow
        pending = asyncio.create_task(app.coordinator.async_analyze(start, end))
        await started.wait()
        app.coordinator._async_read = read
        await app.coordinator.async_refresh()
        finish.set()
        await pending

    asyncio.run(refresh_while_reading())
    assert not app.coordinator._cache.results and not app.coordinator._cache.snapshots


# 2. Compact Recorder reads


@pytest.mark.parametrize("style", ["state", "minimal", "compressed"])
def test_state_formats_and_units(app, style):
    start, end = NOW - 8 * HOUR, NOW - HOUR
    app.entry.data.update(wind_speed_entity=WIND, indoor_temp_entity=INDOOR)
    app.entry.data["rooms"][0]["window_entity"] = WINDOW
    app.db.style = style
    app.db.rows = {
        CO2: [
            (start - HOUR, "900", "ppm"),
            (start + HOUR, "unavailable", "ppm"),
            (start + 2 * HOUR, "0", "ppm"),
            (start + 3 * HOUR, "700.5", "ppm"),
        ],
        WIND: [(start, "18", "km/h"), (start + HOUR, "36", "km/h")],
        INDOOR: [(start, "68", "°F"), (start + HOUR, "50", "°F")],
        WINDOW: [(start - HOUR, "off", None), (start + HOUR, "on", None)],
    }
    app.request("get_series", start, end)
    assert app.db.history.call_args.kwargs["no_attributes"] is True
    config = app.coordinator.config
    series, detailed_from = app.module._read_history(
        app.hass, config, start, end, app.module._read_units(app.hass, config)
    )
    assert series == {
        CO2: [(0, 900), (1, None), (2, None), (3, 700.5)],
        WIND: [(0, 5), (1, 10)],
        INDOOR: [(0, 20), (1, 10)],
        WINDOW: [(0, "off"), (1, "on")],
    }
    assert detailed_from == round(start.timestamp() * 1000)


@pytest.mark.parametrize("style", ["state", "minimal", "compressed"])
def test_unknown_unit_is_read_from_history(app, style):
    """A source may not be loaded yet when the integration starts."""
    start = NOW - 5 * HOUR
    app.entry.data["wind_speed_entity"] = WIND
    app.units.clear()
    app.db.style = style
    app.db.rows[WIND] = [(start, "18", "km/h"), (start + HOUR, "36", "km/h")]
    result = app.request("get_series", start, NOW)
    assert [v for _, v in result["wind_speed"]] == [5, 10]
    assert app.db.history.call_args.kwargs["no_attributes"] is False


@pytest.mark.parametrize(
    "item",
    [
        {"state": "7", "last_changed": NOW.isoformat()},
        {"state": "7", "last_changed": NOW},
        {"state": "7", "last_updated": NOW.isoformat()},
        {"s": "7", "lu": NOW.timestamp()},
        {"s": "7", "lc": NOW.timestamp(), "lu": NOW.timestamp() + 60},
        SimpleNamespace(state="7", last_changed=NOW),
    ],
)
def test_parse_state(app, item):
    assert app.module._parse_state(item) == ("7", NOW.timestamp(), None)


# 3. Fits from memory


def fit_both_ways(app, start, end, **fields):
    """Fit from Recorder without a cache, then from the scheduled snapshot."""
    app.coordinator._cache = None
    direct = app.request("fit_decay", start, end, **fields)
    app.refresh()
    queries = app.db.queries
    cached = app.request("fit_decay", start, end, **fields)
    return direct, cached, app.db.queries - queries


@pytest.mark.parametrize("style", ["state", "minimal", "compressed"])
@pytest.mark.parametrize("refine", [False, True])
@pytest.mark.parametrize("room", ["room1", "building"])
def test_fit_from_memory_is_identical(app, style, refine, room):
    app.db.style = style
    app.entry.data.update(wind_speed_entity=WIND, outdoor_co2_entity="sensor.outdoor")
    app.entry.data["rooms"].append({**ROOM, "id": "room2", "co2_entity": OFFICE, "volume_m3": 31.7})
    first = NOW - 9 * HOUR
    app.db.rows = {
        CO2: decay_rows(first, 400),
        OFFICE: decay_rows(first - HOUR, 170, timedelta(minutes=3, seconds=7), 0.3),
        WIND: [(first - 50 * HOUR, "11", "km/h"), (first + 3 * HOUR, "23", "km/h")],
        "sensor.outdoor": [(first - 60 * HOUR, "431", "ppm"), (first + 2 * HOUR, "447", "ppm")],
    }
    boundary = app.db.rows[CO2][60][0]
    windows = [
        (first + timedelta(minutes=31, seconds=13, microseconds=271828), first + 5 * HOUR),
        (boundary, app.db.rows[CO2][300][0]),
        (boundary + timedelta(microseconds=400), first + 4 * HOUR),
    ]
    for window in windows:
        direct, cached, queries = fit_both_ways(app, *window, room_id=room, refine=refine)
        assert queries == 0
        assert cached == direct
        assert direct["ach"] > 0.2 and direct["avg_wind_speed"] is not None


def test_carried_state_starts_the_selection(app):
    start = NOW - 6 * HOUR
    app.db.rows[CO2] = [
        (start - 2 * HOUR, "1200", "ppm"),
        (start + HOUR, "900", "ppm"),
        (start + 2 * HOUR, "700", "ppm"),
    ]
    direct, cached, queries = fit_both_ways(app, start, start + 3 * HOUR)
    assert queries == 0 and cached == direct
    assert cached["fitted_curve"][0][0] == round(start.timestamp() * 1000)
    assert len(cached["fitted_curve"]) == 3


def test_outage_rejects_fit_from_memory(app):
    start = NOW - 6 * HOUR
    app.db.rows[CO2] = decay_rows(start, 200)
    app.db.rows[CO2][100] = (app.db.rows[CO2][100][0], "unavailable", "ppm")
    direct, cached, queries = fit_both_ways(app, start + HOUR, start + 3 * HOUR)
    assert queries == 0
    assert (
        cached == direct == ("invalid_input", "Select an interval without unavailable measurements")
    )
    # The gap also counts if it is the state already active at the start.
    gap = app.db.rows[CO2][100][0] + timedelta(seconds=10)
    direct, cached, queries = fit_both_ways(app, gap, start + 3 * HOUR)
    assert queries == 0 and cached == direct and cached[0] == "invalid_input"
    direct, cached, queries = fit_both_ways(app, gap + 2 * MINUTE, start + 3 * HOUR)
    assert queries == 0 and cached == direct and cached["ach"] > 0


def test_fit_from_memory_uses_model_hours(app):
    app.entry.options["outdoor_co2_mode"] = "open_meteo"
    start = (NOW - 8 * HOUR).replace(minute=25, second=0, microsecond=0)
    base = start.replace(minute=0)
    points = [(round((base + i * HOUR).timestamp() * 1000), 430.0 + i) for i in range(-100, 8)]

    async def fetch(hass, first, last):
        return [p for p in points if first <= p[0] <= last]

    app.fetch.side_effect = fetch
    app.db.rows[CO2] = decay_rows(start - HOUR, 300)
    direct, cached, queries = fit_both_ways(app, start, start + 3 * HOUR)
    assert queries == 0 and cached == direct
    assert 430 < cached["fitted_baseline_ppm"] < 434


def test_snapshots_are_shared_bounded_and_expire(app):
    start = NOW - timedelta(days=20)
    app.db.rows[CO2] = decay_rows(start, 400)
    app.refresh()
    app.request("fit_decay", start, start + 5 * HOUR)
    queries = app.db.queries
    for shift in range(3):
        fit = app.request("fit_decay", start + shift * HOUR, start + 5 * HOUR, refine=True)
        assert fit["ach"] > 0
    assert app.db.queries == queries
    app.clock.return_value += 600
    app.request("fit_decay", start, start + 5 * HOUR)
    assert app.db.queries > queries


def test_uncommitted_seconds_are_not_treated_as_covered(app):
    app.db.rows[CO2] = decay_rows(NOW - 3 * HOUR, 180)
    app.refresh()
    queries = app.db.queries
    app.request("fit_decay", NOW - 2 * HOUR, NOW - MINUTE)
    assert app.db.queries == queries
    app.request("fit_decay", NOW - 2 * HOUR, NOW)
    assert app.db.queries > queries


def test_hourly_history_is_not_used_for_fits(app):
    """Statistics precede the first raw state. Only later intervals can use the snapshot."""
    raw_from = NOW - 6 * HOUR
    app.db.rows[CO2] = decay_rows(raw_from, 300)
    hour = (NOW - timedelta(days=6)).replace(minute=0, second=0, microsecond=0)
    app.db.hourly[CO2] = [
        {"start": (hour + i * HOUR).timestamp(), "mean": 2000.0 - i} for i in range(140)
    ]
    for start, expected in ((raw_from - 3 * HOUR, True), (app.db.rows[CO2][0][0], False)):
        direct, cached, queries = fit_both_ways(app, start, raw_from + 4 * HOUR)
        assert cached == direct
        assert bool(queries) is expected


# 4. Hourly statistics and thinner charts


def hourly_rows(start, end, value=800.0):
    first = start.replace(minute=0, second=0, microsecond=0)
    return [
        {"start": (first + i * HOUR).timestamp(), "mean": value + i % 24}
        for i in range(int((end - first) / HOUR))
    ]


def test_long_ranges_use_statistics(app):
    app.entry.data["wind_speed_entity"] = WIND
    app.refresh()
    app.db.history.reset_mock()
    start, end = NOW - timedelta(days=30), NOW
    app.db.hourly[CO2] = hourly_rows(start, end)
    app.db.hourly[WIND] = hourly_rows(start, end, 2.0)
    result = app.request("get_series", start, end)
    app.db.history.assert_not_called()
    assert 700 <= len(result["weighted_co2"]) <= 722
    assert result["average"]["weighted_mean_co2_ppm"] == pytest.approx(811.5, abs=0.1)
    assert not app.coordinator._cache.snapshots
    # A detected or selected interval is still fitted to the raw states.
    app.db.rows[CO2] = decay_rows(NOW - 200 * HOUR, 300)
    assert app.request("fit_decay", NOW - 199 * HOUR, NOW - 196 * HOUR)["ach"] > 0
    app.db.history.assert_called_once()


def test_long_range_fallback_for_missing_statistics(app):
    app.entry.data["wind_speed_entity"] = WIND
    app.entry.data["rooms"][0]["window_entity"] = WINDOW
    start, end = NOW - timedelta(days=14), NOW
    app.db.hourly = {CO2: hourly_rows(start, end), WIND: [{"start": NOW.timestamp(), "mean": None}]}
    app.db.rows = {
        CO2: decay_rows(start, 10),
        WIND: [(start - HOUR, "18", "km/h")],
        WINDOW: [(start, "off", None)],
    }
    result = app.request("get_series", start, end)
    assert app.db.history.call_args.kwargs["entity_ids"] == [WINDOW, WIND]
    app.db.statistics.assert_called_once()
    assert result["wind_speed"] == [[round(start.timestamp() * 1000), 5]]
    app.db.history.reset_mock()
    app.request("get_series", start + MINUTE, end)
    assert CO2 in app.db.history.call_args.kwargs["entity_ids"]


def test_statistics_outage_stays_a_gap(app):
    start = (NOW - timedelta(days=20)).replace(minute=0, second=0, microsecond=0)
    rows = hourly_rows(start, NOW)
    del rows[100:110]
    app.db.hourly[CO2] = rows
    trace = app.request("get_series", start, NOW)["weighted_co2"]
    gap = [round((start + 100 * HOUR).timestamp() * 1000), None]
    assert trace[100] == gap
    assert trace[101][0] == gap[0] + 10 * 3600000


def test_entities_keep_raw_resolution_for_long_averages(app):
    app.entry.options["averaging_days"] = 30
    app.db.hourly[CO2] = hourly_rows(NOW - timedelta(days=30), NOW)
    app.db.rows[CO2] = decay_rows(NOW - timedelta(days=31), 60) + decay_rows(NOW - 9 * HOUR, 400)
    app.refresh()
    assert app.coordinator.data["decay_ach"] == pytest.approx(0.4, abs=0.05)
    forced = app.request("get_series", force_refresh=True)
    edges = [
        [(w["start_ms"], w["end_ms"]) for w in data["windows"]]
        for data in (forced, app.coordinator.data)
    ]
    assert edges[0] == edges[1] and len(edges[0]) == 1
    fit = app.request("fit_decay", NOW - 8 * HOUR, NOW - 4 * HOUR, refine=True)
    assert fit["ach"] == pytest.approx(0.4, abs=0.05)


@pytest.mark.parametrize(
    ("days", "limit"), [(0.25, 725), (1, 725), (3, 2165), (7, 2021), (10, 2885), (30, 2885)]
)
def test_chart_size_and_means(days, limit):
    span = round(days * 86400000)
    step = max(5000, span // 60000)
    origin = 1_800_000_000_123
    points = [
        [origin + t, 800 + 300 * sin(t / 4e6) + (t // step) % 7] for t in range(0, span, step)
    ]
    points += [[origin + span, 650.0]]
    thin = _chart_points(points, origin, origin + span)
    assert 600 < len(thin) <= limit
    assert thin[0] == points[0] and thin[-1] == points[-1]
    assert all(a[0] < b[0] for a, b in pairwise(thin))
    # Bucket edges are shared, so any longer mean is preserved.
    assert time_mean(thin, origin, origin + span) == pytest.approx(
        time_mean(points, origin, origin + span), abs=1e-3
    )
    left, right = origin + span // 4, origin + span // 2
    assert time_mean(thin, left, right) == pytest.approx(time_mean(points, left, right), abs=1)


def test_chart_keeps_outages_and_quiet_periods():
    hour = 3600000
    points = [[i * 5000, 700 + i % 5] for i in range(1440)]  # Two hours.
    points[500][1] = None
    points[900][1] = None
    points += [[points[-1][0] + 40 * hour, 650]]
    thin = _chart_points(points, 0, 48 * hour)
    assert len(thin) < 100
    assert [p for p in thin if p[1] is None] == [[2500000, None], [4500000, None]]
    after = [thin[thin.index([ts, None]) + 1] for ts in (2500000, 4500000)]
    assert after == [points[501], points[901]]
    end = 48 * hour
    assert time_mean(thin, 0, end) == pytest.approx(time_mean(points, 0, end), abs=1e-3)


def test_short_or_sparse_series_are_unchanged():
    points = [[i * 1000, i] for i in range(720)]
    assert _chart_points(points, 0, 720000) is points
    hourly = [[i * 3600000, 500 + i % 9] for i in range(24 * 60)]
    assert _chart_points(hourly, 0, 60 * 86400000) == hourly


def test_thinning_does_not_affect_the_analysis(app):
    start, end = NOW - timedelta(days=2), NOW
    config = app.coordinator.config
    events = [
        (i / 720, 520 + 900 * exp(-0.4 * (i / 720 - 20)) if i >= 14400 else 1400 + i % 3)
        for i in range(20000)
    ]
    result = analyze(config, {CO2: events}, start, end)
    assert len(result["rooms"][0]["co2"]) <= 1445
    assert result["average"]["weighted_mean_co2_ppm"] == time_mean(events, 0, 48)
    assert result["windows"][0]["ach"] == pytest.approx(0.4, abs=1e-3)
    fit = analyze(config, {CO2: events[14400:]}, start, end, fit={})
    assert len(fit["fitted_curve"]) == 5600


# 5. Overlapping reads


@pytest.mark.parametrize("command", ["get_series", "fit_decay"])
def test_recorder_and_model_overlap(app, command):
    app.entry.options["outdoor_co2_mode"] = "open_meteo"
    app.db.rows[CO2] = decay_rows(NOW - 6 * HOUR, 300)
    database, network = asyncio.Event(), asyncio.Event()

    async def query(func, *args):
        database.set()
        await asyncio.wait_for(network.wait(), 2)
        return func(*args)

    async def fetch(*args):
        network.set()
        await asyncio.wait_for(database.wait(), 2)
        return []

    app.executor.async_add_executor_job.side_effect = query
    app.fetch.side_effect = fetch
    # Either wait would time out if the other read only started afterwards.
    result = app.request(command, NOW - 5 * HOUR, NOW - 3 * HOUR)
    assert "decay_ach" in result or result["ach"] > 0
    app.fetch.assert_awaited_once()


def test_no_model_request_unless_selected(app):
    app.refresh()
    app.request("get_series", NOW - 5 * HOUR, NOW)
    app.fetch.assert_not_called()
    assert app.module._read_history(app.hass, app.coordinator.config, *week())[1] != inf


def test_average_only_skips_gates_detection_and_reuses_single_room(app, monkeypatch):
    from custom_components.co2_ach_monitor import analysis

    app.entry.data["rooms"][0]["window_entity"] = WINDOW
    app.db.rows[CO2] = decay_rows(NOW - 5 * HOUR, 300)
    app.db.rows[WINDOW] = [(NOW - 10 * HOUR, "off", None)]
    with monkeypatch.context() as context:
        context.setattr(analysis, "detect_decay_windows", Mock(side_effect=AssertionError))
        context.setattr(analysis, "_synchronized", Mock(side_effect=AssertionError))
        data = app.request("get_series", NOW - 5 * HOUR, NOW, include_decay=False)
    assert app.db.history.call_args.kwargs["entity_ids"] == [CO2]
    assert data["windows"] == [] and data["decay_ach"] is None
    assert data["weighted_co2"] is data["rooms"][0]["co2"]
    assert data["daily_status"] and data["average"]["ach"] is not None
    app.refresh()
    queries = app.db.queries
    assert app.request("get_series", include_decay=False)["windows"] == []
    assert app.request("get_series")["windows"]
    assert app.db.queries == queries


def test_five_minute_interior_and_raw_endpoint_units(app):
    start = NOW.replace(minute=2, second=0, microsecond=0) - 3 * HOUR
    end = start + 15 * MINUTE
    outside = "sensor.weather"
    app.entry.data.update(indoor_temp_entity=INDOOR, outdoor_temp_entity=outside)
    app.units[outside] = "°C"
    app.db.rows = {
        CO2: [(start, "900", "ppm")],
        INDOOR: [
            (start - MINUTE, "68", "°F"),
            # Rounds to the same millisecond as the first full statistics bucket.
            (start + 3 * MINUTE - timedelta(microseconds=100), "59", "°F"),
            (start + 8 * MINUTE, "50", "°F"),
            (start + 14 * MINUTE, "41", "°F"),
        ],
        outside: [(start - HOUR, "8", "°C")],
    }
    app.db.short_term[INDOOR] = [
        {"start": (start + delta * MINUTE).timestamp(), "mean": temp}
        for delta, temp in ((-2, 999), (3, 18), (8, 16), (13, 999))
    ]
    result = app.request("get_series", start, end)
    assert [v for _, v in result["indoor_temp"]] == [20, 18, 16, 10, 5]
    assert result["heat_loss"]["delta_t_k"] == pytest.approx(
        (20 * 3 + 18 * 5 + 16 * 5 + 10 + 5) / 15 - 8
    )
    assert app.db.statistics.call_args.args[1:5] == (
        start + 3 * MINUTE,
        start + 13 * MINUTE,
        {INDOOR, outside},
        "5minute",
    )
    first, head, tail = app.db.history.call_args_list
    assert first.kwargs["entity_ids"] == [CO2, outside]
    assert head.args[1:3] == (start, start + 3 * MINUTE)
    assert tail.args[1:3] == (start + 13 * MINUTE, end + timedelta(milliseconds=1))
    app.db.history.reset_mock()
    app.db.statistics.reset_mock()
    app.request("fit_decay", start, end)
    assert app.db.history.call_args.kwargs["entity_ids"] == [CO2]
    app.db.statistics.assert_not_called()


def test_five_minute_stats_do_not_fill_missing_intervals(app):
    start = NOW.replace(minute=0, second=0, microsecond=0) - HOUR
    app.entry.data["indoor_temp_entity"] = INDOOR
    app.db.short_term[INDOOR] = [{"start": start + i * MINUTE, "mean": 20} for i in (0, 10)]
    events, _ = app.module._read_history(
        app.hass, app.coordinator.config, start, start + 15 * MINUTE
    )
    assert events[INDOOR] == [(0, 20), (5 / 60, None), (10 / 60, 20)]
    assert all(INDOOR not in call.kwargs["entity_ids"] for call in app.db.history.call_args_list)


def test_days_and_subperiods_reuse_live_analysis(app):
    start, _end = week()
    app.entry.options["outdoor_co2_entity"] = "sensor.sample_outdoor"
    app.db.rows["sensor.sample_outdoor"] = [(start, "430", "ppm"), (start + HOUR, "450", "ppm")]
    app.db.rows[CO2] = decay_rows(start, 240)
    app.refresh()
    queries = app.db.queries
    jobs = app.hass.async_add_executor_job.await_count
    left = round(start.timestamp() * 1000)
    days = [{"start_ms": left, "end_ms": left + 24 * 3600000}]
    periods = [{"start_ms": left, "end_ms": left + 2 * 3600000}]
    result = app.request("get_series", days=days, subperiods=periods)
    assert result["daily_status"][0]["window"] == result["windows"][-1]
    assert result["subperiod_baselines"][0]["baseline_ppm"] == 440
    assert app.db.queries == queries
    assert app.hass.async_add_executor_job.await_count == jobs
    assert "subperiod_baselines" not in app.coordinator.data
    assert len(app.coordinator.data["daily_status"]) >= 7
    assert (
        app.request("get_series", days=[{"start_ms": left, "end_ms": left}])[0] == "invalid_input"
    )
    with pytest.raises(vol.Invalid):
        app.request("get_series", days=days * 401)
    with pytest.raises(vol.Invalid):
        app.request("get_series", include_decay="yes")


def test_concurrent_fits_share_one_read_and_survive_cancellation(app):
    start = NOW - 9 * HOUR
    app.entry.data["rooms"].append({**ROOM, "id": "room2", "co2_entity": OFFICE})
    app.db.rows[CO2] = app.db.rows[OFFICE] = decay_rows(start, 300)
    entered, release = asyncio.Event(), asyncio.Event()

    async def blocked(func, *args):
        entered.set()
        await release.wait()
        return func(*args)

    async def parallel():
        app.executor.async_add_executor_job.side_effect = blocked
        tasks = [
            asyncio.create_task(
                app.coordinator.async_analyze(start, start + 4 * HOUR, fit={"room_id": r})
            )
            for r in ("room1", "room2", "building", "room1")
        ]
        await entered.wait()
        tasks[0].cancel()
        release.set()
        results = await asyncio.gather(*tasks, return_exceptions=True)
        assert isinstance(results[0], asyncio.CancelledError)
        assert all(result["ach"] > 0 for result in results[1:])
        assert not app.coordinator._reads

    asyncio.run(parallel())
    app.db.history.assert_called_once()


def test_refresh_preserves_cache_until_success(app):
    app.refresh()
    previous = app.coordinator.data
    entered, release = asyncio.Event(), asyncio.Event()

    async def blocked(func, *args):
        entered.set()
        await release.wait()
        return func(*args)

    async def refresh():
        app.executor.async_add_executor_job.side_effect = blocked
        pending = asyncio.create_task(app.coordinator.async_refresh())
        await entered.wait()
        assert await app.coordinator.async_analyze() is previous
        release.set()
        await pending
        assert await app.coordinator.async_analyze() is app.coordinator.data is not previous

    asyncio.run(refresh())


@pytest.mark.parametrize(
    "failure", [KeyError, RuntimeError, TimeoutError, OSError, ValueError, OverflowError, None]
)
def test_recorder_failures_are_retryable_and_preserve_last_cache(app, failure):
    app.refresh()
    previous = app.coordinator.data
    app.executor.async_add_executor_job.side_effect = (failure or app.module.SQLAlchemyError)(
        "unavailable"
    )
    with pytest.raises(app.module.UpdateFailed):
        app.refresh()
    assert not app.coordinator._reads
    assert app.request("get_series") is previous


def test_dense_cached_outdoor_subperiods_keep_raw_means_and_outages(app):
    start, _ = week()
    sensor = "sensor.sample_outdoor"
    app.entry.options["outdoor_co2_entity"] = sensor
    app.db.rows[sensor] = [
        (start + i * MINUTE, "unavailable" if 100 <= i < 120 else str(420 + i % 17), "ppm")
        for i in range(2000)
    ]
    app.refresh()
    jobs = app.hass.async_add_executor_job.await_count
    queries = app.db.queries
    origin = round(start.timestamp() * 1000)
    bounds = [(95, 114), (103, 122), (124, 188), (0, 2880)]
    periods = [{"start_ms": origin + a * 60000, "end_ms": origin + b * 60000} for a, b in bounds]
    result = app.request("get_series", subperiods=periods)
    assert app.hass.async_add_executor_job.await_count == jobs
    assert app.db.queries == queries
    assert len(result["outdoor_co2"]) < len(app.db.rows[sensor])
    first, second, third, last = result["subperiod_baselines"]
    assert first["baseline_ppm"] == pytest.approx(sum(420 + i % 17 for i in range(95, 100)) / 5)
    assert first["outdoor_coverage_pct"] == pytest.approx(500 / 19)
    assert second["baseline_source"] == "fallback"
    assert third["baseline_ppm"] == pytest.approx(sum(420 + i % 17 for i in range(124, 188)) / 64)
    assert last["outdoor_coverage_pct"] == pytest.approx(100 * (2880 - 20) / 2880)
