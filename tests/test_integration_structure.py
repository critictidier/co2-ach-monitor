"""Structure and runtime contract tests without installing Home Assistant."""

import asyncio
import json
import re
import sys
from datetime import UTC, datetime, timedelta
from importlib.util import module_from_spec, spec_from_file_location
from math import exp
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, create_autospec

import pytest
import voluptuous as vol
import yaml

from custom_components.co2_ach_monitor import async_setup_entry
from custom_components.co2_ach_monitor.analysis import analyze
from custom_components.co2_ach_monitor.const import DEFAULTS, DOMAIN, SOURCES

ROOT = Path(__file__).resolve().parents[1]
COMPONENT = ROOT / "custom_components" / DOMAIN
START = datetime(2026, 1, 1, tzinfo=UTC)
END = START + timedelta(hours=8)
DATES = {"start_iso": START.isoformat(), "end_iso": END.isoformat()}
ROOM = {
    "id": "room1",
    "name": "Living room",
    "co2_entity": "sensor.living_room_co2",
    "volume_m3": 50,
    "color": "#4269D0",
    "occupancy_entity": None,
    "window_entity": None,
}


def test_metadata():
    manifest = json.loads((COMPONENT / "manifest.json").read_text())
    assert manifest["domain"] == DOMAIN
    assert manifest["codeowners"] == ["@critictidier"]
    assert manifest["documentation"] == "https://github.com/critictidier/co2-ach-monitor"
    assert manifest["version"] == "0.4.0"
    assert manifest["categories"] == ["sensors.air_quality", "climate.fans_ventilation"]
    assert list(manifest) == ["domain", "name", *sorted(manifest.keys() - {"domain", "name"})]
    license_text = (ROOT / "LICENSE").read_text()
    assert "GNU GENERAL PUBLIC LICENSE" in license_text
    assert "Version 3, 29 June 2007" in license_text
    assert "END OF TERMS AND CONDITIONS" in license_text
    assert license_text.endswith("<https://www.gnu.org/licenses/why-not-lgpl.html>.\n")
    assert manifest["iot_class"] == "calculated"
    assert manifest["config_flow"] is True
    assert manifest["requirements"] == []
    assert set(manifest["dependencies"]) == {"recorder", "http", "frontend", "panel_custom"}
    hacs = json.loads((ROOT / "hacs.json").read_text())
    assert hacs["name"] == manifest["name"] == "CO2 ACH Monitor"
    assert hacs["render_readme"] is True
    for name in ("__init__", "sensor", "number", "config_flow", "coordinator", "websocket_api"):
        assert (COMPONENT / f"{name}.py").is_file()


def test_translations_and_services():
    strings = json.loads((COMPONENT / "strings.json").read_text())
    assert (COMPONENT / "strings.json").read_bytes() == (
        COMPONENT / "translations" / "en.json"
    ).read_bytes()
    setup = strings["config"]["step"]["user"]
    options = strings["options"]["step"]["building"]
    assert setup["data"] == options["data"]
    assert setup["sections"] == options["sections"]
    assert set(setup["data"]) == {"name", "daily_co2_liters", "building_volume_m3"}
    fields = set(setup["data"])
    for group in setup["sections"].values():
        fields.update(group["data"])
    assert fields == {*DEFAULTS, *SOURCES, "name"} - {"outdoor_co2_entity"}
    assert setup["sections"]["outdoor_co2"]["data"] == {
        "outdoor_co2_mode": "Outdoor CO₂ source",
        "baseline_ppm": "Fallback outdoor CO₂ (ppm)",
    }
    assert strings["options"]["step"]["init"]["description"] == "{summary}\n\n{save_note}"
    assert strings["selector"]["outdoor_co2_mode"]["options"] == {
        "fallback": "Fixed fallback (local only)",
        "sensor": "Home Assistant CO₂ sensor (local)",
        "open_meteo": "Open-Meteo Air Quality (cloud model, uses HA location)",
    }
    for flow in ("config", "options"):
        assert "missing_outdoor_sensor" not in strings[flow]["error"]
        assert {"indoor_outdoor_conflict", "missing_ha_location"} <= strings[flow]["error"].keys()
        steps = strings[flow]["step"]
        assert steps["outdoor_sensor"]["data"] == {"outdoor_co2_entity": "Outdoor CO₂ sensor"}
        exclusions = steps["room"]["sections"]["exclusions"]
        assert exclusions["name"] == "Decay exclusion sensors (optional)"
        assert set(exclusions["data"]) == {"occupancy_entity", "window_entity"}
        assert not exclusions["data"].keys() & steps["room"]["data"].keys()
        for step in strings[flow]["step"].values():
            for group in (step, *step.get("sections", {}).values()):
                if "data" in group:
                    assert group["data"].keys() == group["data_description"].keys()
                    assert all(group["data_description"].values())
    assert set(strings["options"]["step"]["init"]["menu_options"]) == {
        "building",
        "room",
        "edit_room",
        "remove_room",
        "save",
    }
    assert set(strings["entity"]["sensor"]) == {
        "room_mean_co2",
        "room_decay_ach",
        "decay_ach",
        "average_ach",
        "outdoor_co2",
        "weighted_mean_co2",
        "ventilation_heat_loss_coefficient",
        "ventilation_heat_loss",
    }
    assert strings["entity"]["sensor"]["outdoor_co2"]["name"] == "Outdoor CO₂"
    assert "daily_co2_production" in strings["entity"]["number"]
    services = yaml.safe_load((COMPONENT / "services.yaml").read_text())
    assert set(services) == set(strings["services"]) == {"refresh_analysis", "analyze_decay"}
    for key, service in services.items():
        assert service["fields"].keys() == strings["services"][key]["fields"].keys()
    assert services["analyze_decay"]["fields"]["start_iso"]["required"]
    assert services["analyze_decay"]["fields"]["end_iso"]["required"]


def _load(name):
    spec = spec_from_file_location(f"custom_components.{DOMAIN}.{name}", COMPONENT / f"{name}.py")
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def runtime(monkeypatch, meteo):
    """Stub only the HA interfaces at the boundary. Execute the real math and handlers."""
    modules = {}

    def stub(path, **attributes):
        module = SimpleNamespace(**attributes)
        modules[path] = module
        monkeypatch.setitem(sys.modules, path, module)
        return module

    class Base:
        def __init__(self, hass, *args, **kwargs):
            self.hass = hass
            self.async_refresh = AsyncMock()

    async def execute(func, *args):
        return func(*args)

    stub("sqlalchemy.exc", SQLAlchemyError=type("SQLAlchemyError", (Exception,), {}))
    raw = {}
    statistics = {}
    recorder = SimpleNamespace(async_add_executor_job=AsyncMock(side_effect=execute))
    db = stub(
        "homeassistant.components.recorder",
        get_instance=lambda hass: recorder,
        history=SimpleNamespace(get_significant_states=Mock(return_value=raw)),
        statistics=SimpleNamespace(statistics_during_period=Mock(return_value=statistics)),
    )
    stub(
        "homeassistant.helpers.update_coordinator",
        DataUpdateCoordinator=Base,
        UpdateFailed=RuntimeError,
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
    stub("homeassistant.auth.permissions.const", POLICY_READ="read")
    schemas = {}

    def register(schema):
        schemas[schema["type"]] = vol.Schema({**schema, vol.Required("id"): int})
        return lambda func: func

    stub(
        "homeassistant.components",
        websocket_api=SimpleNamespace(
            websocket_command=register, async_response=lambda fn: fn, async_register_command=Mock()
        ),
    )
    hass = SimpleNamespace(
        is_running=False,
        async_create_task=asyncio.create_task,
        data={},
        config=SimpleNamespace(latitude=0, longitude=0),
        config_entries=SimpleNamespace(
            async_update_entry=lambda entry, options: setattr(entry, "options", options)
        ),
        async_add_executor_job=AsyncMock(side_effect=execute),
    )
    entry = SimpleNamespace(
        entry_id="example", data={"name": "House", "rooms": [dict(ROOM)]}, options={}
    )
    issues = SimpleNamespace(
        async_create_issue=create_autospec(lambda *args, config_entry_id=None, **kwargs: None),
        async_delete_issue=Mock(),
        IssueSeverity=SimpleNamespace(WARNING="warning"),
    )
    stub("homeassistant.helpers", issue_registry=issues)
    helpers = _load("repairs")
    monkeypatch.setitem(sys.modules, helpers.__name__, helpers)
    stub(
        "homeassistant.const",
        EVENT_HOMEASSISTANT_STARTED="started",
        EntityCategory=SimpleNamespace(CONFIG="config"),
    )
    stub(
        "homeassistant.exceptions",
        ConfigEntryNotReady=type("ConfigEntryNotReady", (Exception,), {}),
    )
    module = _load("coordinator")
    monkeypatch.setitem(sys.modules, module.__name__, module)
    coordinator = module.AnalysisCoordinator(hass, entry)
    hass.data[DOMAIN] = {"entries": {"example": coordinator}}
    api = _load("websocket_api")
    api.register_commands(hass)
    user = SimpleNamespace(
        is_admin=True, permissions=SimpleNamespace(check_entity=Mock(return_value=True))
    )

    def request(command, **kwargs):
        connection = SimpleNamespace(user=user, send_result=Mock(), send_error=Mock())
        name = f"{DOMAIN}/{command}"
        msg = schemas[name]({"type": name, "id": 1, **kwargs})
        asyncio.run(api.handle_command(hass, connection, msg))
        if connection.send_error.called:
            connection.send_result.assert_not_called()
            return connection.send_error.call_args.args[1]
        connection.send_result.assert_called_once()
        result = connection.send_result.call_args.args[1]
        json.dumps(result, allow_nan=False)
        return result

    return SimpleNamespace(
        request=request,
        issues=issues,
        helpers=helpers,
        raw=raw,
        statistics=statistics,
        recorder=recorder,
        db=db,
        entry=entry,
        coordinator=coordinator,
        user=user,
        schemas=schemas,
        hass=hass,
        stub=stub,
    )


def state(hour, value, unit="ppm"):
    return SimpleNamespace(
        last_changed=START + timedelta(hours=hour),
        state=str(value),
        attributes={"unit_of_measurement": unit},
    )


def test_recorder_and_manual_fit(runtime):
    runtime.entry.data.update(
        wind_speed_entity="sensor.wind",
        outdoor_co2_entity="sensor.outdoor_co2",
        indoor_temp_entity="sensor.indoor_temperature",
        outdoor_temp_entity="sensor.outdoor_temperature",
    )
    runtime.raw.update(
        {
            ROOM["co2_entity"]: [state(i / 12, 510 + 650 * exp(-0.35 * i / 12)) for i in range(97)],
            "sensor.wind": [state(0, 18, "km/h"), state(4, 10, "m/s")],
            "sensor.outdoor_co2": [state(0, 430)],
            "sensor.indoor_temperature": [state(0, 68, "°F")],
            "sensor.outdoor_temperature": [state(0, 9, "°C")],
        }
    )
    result = runtime.request("get_series", **DATES)
    assert result["baseline_ppm"] == 430
    assert result["decay_ach"] == pytest.approx(0.35)
    assert result["rooms"][0]["windows"] == result["windows"]
    assert result["windows"][0]["avg_wind_speed"] == 7.5
    assert result["windows"][0]["start_ms"] == int(START.timestamp() * 1000)
    assert result["windows"][0]["end_ms"] == int(END.timestamp() * 1000)
    assert result["heat_loss"]["delta_t_k"] == 11
    assert result["heat_loss"]["watts"] == pytest.approx(11 * result["heat_loss"]["w_per_k"])
    assert result["heat_loss"]["design_watts"] == pytest.approx(23 * result["heat_loss"]["w_per_k"])
    assert result["weighted_co2"] == result["rooms"][0]["co2"]
    runtime.recorder.async_add_executor_job.assert_awaited_once()
    runtime.hass.async_add_executor_job.assert_awaited_once()
    assert runtime.db.statistics.statistics_during_period.call_args.args[4] == "5minute"
    fit = runtime.request("fit_decay", room_id="room1", refine=True, **DATES)
    assert fit["ach"] == pytest.approx(0.35)
    assert fit["avg_wind_speed"] == 7.5
    assert fit["fitted_baseline_ppm"] == pytest.approx(510)
    assert len(fit["fitted_curve"]) == 97
    assert runtime.request("fit_decay", baseline_ppm=435, **DATES)["fitted_baseline_ppm"] == 435


def test_statistics_precede_raw_and_do_not_fill_outages(runtime):
    entity = ROOM["co2_entity"]
    runtime.raw[entity] = [state(2, 700), state(3, "unavailable"), state(5, 900)]
    runtime.statistics[entity] = [
        {"start": START.timestamp() + 3600 * i, "mean": 800} for i in range(8)
    ]
    result = runtime.request("get_series", **DATES)
    assert [v for _, v in result["weighted_co2"]] == [800, 800, 700, None, 900]
    assert result["average"]["weighted_mean_co2_ppm"] == pytest.approx(
        (800 * 2 + 700 + 900 * 3) / 6
    )
    assert not result["windows"]
    runtime.db.statistics.statistics_during_period.assert_called_once()
    assert runtime.request("fit_decay", **DATES) == "invalid_input"


def test_missing_history_and_invalid_input(runtime):
    result = runtime.request("get_series")
    assert result["average"]["ach"] is None
    assert result["heat_loss"]["watts"] is None
    assert result["rooms"][0]["co2"] == []
    assert result["decay_ach"] is None
    assert runtime.request("fit_decay", **DATES) == "invalid_input"
    assert runtime.request("fit_decay", room_id="missing", **DATES) == "invalid_input"
    assert runtime.request("get_series", start_iso="2026-01-01") == "invalid_input"
    assert (
        runtime.request("get_series", start_iso=END.isoformat(), end_iso=START.isoformat())
        == "invalid_input"
    )
    assert runtime.request("get_config", entry_id="missing") == "not_found"
    with pytest.raises(vol.Invalid):
        runtime.request("get_series", entity_id="sensor.other")


def test_weighted_trace_and_missing_gate(runtime):
    rooms = [
        ROOM,
        {
            **ROOM,
            "id": "room2",
            "co2_entity": "sensor.office_co2",
            "volume_m3": 150,
            "occupancy_entity": "binary_sensor.office_occupancy",
        },
    ]
    config = {**runtime.coordinator.config, "rooms": rooms}
    points = {
        ROOM["co2_entity"]: [(0, 1050), (4, 650), (8, 550)],
        "sensor.office_co2": [(0, 850), (2, 750), (5, 550)],
    }
    result = analyze(config, points, START, END)
    assert [v for _, v in result["weighted_co2"]] == [900, 825, 725, 575, 550]
    assert result["average"]["weighted_mean_co2_ppm"] == pytest.approx(
        (900 * 2 + 825 * 2 + 725 + 575 * 3) / 8
    )
    assert not result["windows"]
    assert result["rooms"][0]["decay_ach"] is not None
    assert result["rooms"][1]["decay_ach"] is None
    del points["sensor.office_co2"]
    missing = analyze(config, points, START, END)
    assert missing["average"]["ach"] is None
    assert not missing["weighted_co2"]


def test_schedule_persistence_and_permissions(runtime):
    request = {
        "occupants": [{"gender": "male", "age": 30}],
        "schedule": [{"start": "00:00", "person_activities": ["Sitting"]}],
    }
    preview = runtime.request("calculate_schedule", **request)
    assert not preview["saved"]
    assert not {"daily_co2_low_liters", "daily_co2_high_liters"}.intersection(preview)
    assert not runtime.entry.options
    result = runtime.request("calculate_schedule", save=True, **request)
    assert result["saved"]
    assert runtime.entry.options["daily_co2_liters"] == pytest.approx(427.68)
    for key, expected in (("daily_co2_low_liters", 299), ("daily_co2_high_liters", 556)):
        assert result[key] == runtime.entry.options[key] == expected
    assert runtime.request("get_config")["occupants"] == request["occupants"]
    runtime.coordinator.async_refresh.assert_awaited_once()
    runtime.user.is_admin = False
    assert runtime.request("calculate_schedule", save=True, **request) == "unauthorized"
    config = runtime.request("get_config")
    assert not config["can_save"]
    assert config["occupants"] != request["occupants"]
    runtime.user.permissions.check_entity.return_value = False
    assert runtime.request("get_config") == "unauthorized"
    assert runtime.request("get_series", entry_id="example") == "unauthorized"
    runtime.recorder.async_add_executor_job.assert_not_called()


def test_schedule_outside_number_bounds(runtime):
    request = {
        "occupants": [{"gender": "male", "age": 30}],
        "schedule": [{"start": "00:00", "person_activities": ["Away"]}],
    }
    assert runtime.request("calculate_schedule", **request)["daily_co2_liters"] == 0
    assert runtime.request("calculate_schedule", save=True, **request) == "invalid_input"
    assert runtime.entry.options == {}
    runtime.coordinator.async_refresh.assert_not_called()


def test_contract_examples(runtime):
    examples = re.findall(
        r"```json\n(.*?)\n```", (ROOT / "docs" / "api-contract.md").read_text(), re.S
    )
    assert len(examples) == 8
    runtime.raw[ROOM["co2_entity"]] = [state(0, 890), state(8, 440)]
    for i in range(0, 8, 2):
        request = json.loads(examples[i])
        command = request.pop("type").split("/")[-1]
        result = runtime.request(command, **request)
        assert result.keys() == json.loads(examples[i + 1]).keys()


def test_brand_icon_and_size():
    icon = (COMPONENT / "brand" / "icon.png").read_bytes()
    assert icon.startswith(bytes.fromhex("89504e470d0a1a0a"))
    assert int.from_bytes(icon[16:20], "big") == int.from_bytes(icon[20:24], "big") == 256


def test_hourly_statistics_exclude_bucket_starting_at_end(runtime):
    runtime.statistics[ROOM["co2_entity"]] = [
        {"start": START.timestamp() + i * 3600, "mean": 510 + 620 * exp(-0.35 * i)}
        for i in range(9)
    ]
    fit = runtime.request("fit_decay", **DATES, refine=True)
    assert len(fit["fitted_curve"]) == 8
    assert fit["ach"] == pytest.approx(0.35)
    selection = {**DATES, "start_iso": (START + timedelta(minutes=20)).isoformat()}
    result = runtime.request("get_series", **selection)
    assert result["weighted_co2"][0][0] == int(START.timestamp() * 1000) + 1200000
    assert runtime.db.statistics.statistics_during_period.call_args.args[1] == START


def test_hourly_nonpositive_co2_means_are_gaps(runtime):
    runtime.statistics[ROOM["co2_entity"]] = [
        {"start": START.timestamp() + i * 3600, "mean": v} for i, v in enumerate((800, 0, 700, -1))
    ]
    result = runtime.request("get_series", **DATES)
    assert [v for _, v in result["weighted_co2"]] == [800, None, 700, None]
    assert result["average"]["weighted_mean_co2_ppm"] == 750


def test_chart_selection_includes_rounded_endpoint(runtime):
    last = state(8, 440)
    last.last_changed += timedelta(microseconds=320)
    runtime.raw[ROOM["co2_entity"]] = [state(0, 890), last]
    fit = runtime.request("fit_decay", **DATES)
    assert fit["ach"] == pytest.approx(0.3946250526437642)


@pytest.mark.parametrize(
    ("selection", "expected"),
    [
        ({}, "average"),
        ({"gender": "unspecified"}, "average"),
        ({"profile": "average"}, "average"),
        ({"profile": "female"}, "female"),
        ({"gender": "male", "profile": "female"}, "male"),
    ],
)
def test_schedule_profile_aliases(runtime, selection, expected):
    assert [p["gender"] for p in runtime.request("get_config")["occupants"]] == ["average"] * 4
    result = runtime.request(
        "calculate_schedule",
        occupants=[{"age": 30, **selection}],
        schedule=[{"start": "00:00", "person_activities": ["Sitting"]}],
        save=True,
    )
    assert result["saved"]
    canonical = [{"age": 30, "gender": expected}]
    assert runtime.entry.options["occupants"] == canonical
    assert runtime.request("get_config")["occupants"] == canonical
    with pytest.raises(vol.Invalid):
        runtime.request(
            "calculate_schedule",
            occupants=[{"age": 30, "profile": "invalid"}],
            schedule=[{"start": "00:00", "person_activities": ["Away"]}],
        )


def test_number_update_preserves_custom_ratios_and_schedule(runtime):
    runtime.entry.options.update(
        daily_co2_low_liters=600,
        daily_co2_high_liters=1200,
        occupants=[{"age": 30, "gender": "female"}],
    )
    asyncio.run(runtime.coordinator.async_set_production(2000))
    config = runtime.request("get_config")
    assert (config["daily_co2_low_liters"], config["daily_co2_high_liters"]) == (1200, 2400)
    assert config["occupants"] == [{"age": 30, "gender": "female"}]
    runtime.coordinator.async_refresh.assert_awaited_once()


@pytest.mark.parametrize(
    ("room", "building", "warn"),
    [(49.9, None, True), (50, None, False), (25, 25, False), (25, 260, False)],
)
def test_volume_diagnostics(runtime, room, building, warn):
    runtime.entry.data["rooms"][0]["volume_m3"] = room
    runtime.entry.options["building_volume_m3"] = building
    series = runtime.request("get_series", **DATES)
    for payload in (runtime.request("get_config"), series):
        assert payload["room_volume_total_m3"] == room
        assert payload["building_volume_m3"] == building
        assert payload["effective_volume_m3"] == (building or room)
        assert payload["partial_coverage_warning"] is warn
    assert series["total_volume_m3"] == series["average"]["total_volume_m3"] == (building or room)


def test_whole_home_volume_scales_ach_but_not_co2_or_airflow(runtime):
    runtime.entry.data["rooms"] = [
        {**ROOM, "volume_m3": 10},
        {**ROOM, "id": "room2", "co2_entity": "sensor.hall", "volume_m3": 30},
    ]
    runtime.raw[ROOM["co2_entity"]] = [state(0, 1100)]
    runtime.raw["sensor.hall"] = [state(0, 700)]
    small = runtime.request("get_series", **DATES)
    assert not small["partial_coverage_warning"]
    runtime.entry.options["building_volume_m3"] = 200
    large = runtime.request("get_series", **DATES)
    assert (
        large["weighted_co2"] == small["weighted_co2"] == [[round(START.timestamp() * 1000), 800]]
    )
    assert large["average"]["weighted_mean_co2_ppm"] == 800
    for key in (
        "ach",
        "ach_low",
        "ach_high",
        "production_ach_low",
        "production_ach_high",
        "sensor_ach_low",
        "sensor_ach_high",
    ):
        assert large["average"][key] == pytest.approx(small["average"][key] / 5)
    assert large["heat_loss"]["watts"] == pytest.approx(small["heat_loss"]["watts"])
    assert large["heat_loss"]["watts"] == pytest.approx(0.336 * large["average"]["ach"] * 200 * 23)


def test_whole_home_heat_loss_from_decay(runtime):
    runtime.entry.options.update(building_volume_m3=180, baseline_ppm=1000)
    runtime.raw[ROOM["co2_entity"]] = [
        state(i / 12, 420 + 550 * exp(-0.4 * i / 12)) for i in range(97)
    ]
    result = runtime.request("get_series", **DATES)
    assert result["average"]["ach"] is None
    assert result["decay_ach"] == pytest.approx(0.4)
    assert result["heat_loss"]["w_per_k"] == pytest.approx(0.336 * 0.4 * 180)


@pytest.mark.parametrize(
    ("points", "coverage", "source", "baseline"),
    [
        ([], 0, "fallback", 410),
        ([(7, 500)], 12.5, "fallback", 410),
        ([(0, 500), (1, "unavailable"), (7.5, 520)], 18.75, "fallback", 410),
        ([(6, 500)], 25, "outdoor_sensor", 500),
        ([(0, 450), (1, "unavailable"), (7, 550)], 25, "outdoor_sensor", 500),
        ([(0, 440), (2, 480)], 100, "outdoor_sensor", 470),
    ],
)
def test_outdoor_coverage_and_manual_fit(runtime, points, coverage, source, baseline):
    runtime.entry.options.update(outdoor_co2_entity="sensor.outdoor", baseline_ppm=410)
    runtime.raw["sensor.outdoor"] = [state(*point) for point in points]
    runtime.raw[ROOM["co2_entity"]] = [state(0, 1050), state(8, 700)]
    data = runtime.request("get_series", **DATES)
    assert data["outdoor_coverage_pct"] == coverage
    assert data["baseline_source"] == source
    assert data["baseline_ppm"] == data["average"]["outdoor_co2_ppm"] == baseline
    assert runtime.request("fit_decay", **DATES)["fitted_baseline_ppm"] == baseline
    assert runtime.request("fit_decay", baseline_ppm=399, **DATES)["fitted_baseline_ppm"] == 399


def test_local_day_and_wind_spell_baselines(runtime):
    start = round(START.timestamp() * 1000)
    hour = 3600000
    periods = [
        {"start_ms": start + a * hour, "end_ms": start + b * hour}
        for a, b in [(0, 23), (23, 47), (47, 71), (0, 47), (22, 26)]
    ]
    request = {**DATES, "end_iso": (START + timedelta(hours=71)).isoformat(), "subperiods": periods}
    data = runtime.request("get_series", **request)
    assert data["outdoor_coverage_pct"] is None and data["baseline_source"] == "fallback"
    assert all(row["outdoor_coverage_pct"] is None for row in data["subperiod_baselines"])
    runtime.entry.options.update(outdoor_co2_entity="sensor.outdoor", baseline_ppm=410)
    runtime.raw["sensor.outdoor"] = [
        state(0, 440),
        state(23, 480),
        state(47, "unavailable"),
        state(70, 520),
    ]
    data = runtime.request("get_series", **request)
    days = data["subperiod_baselines"]
    assert [row["baseline_ppm"] for row in days] == pytest.approx(
        [440, 480, 410, (440 * 23 + 480 * 24) / 47, 470]
    )
    assert days[2]["baseline_source"] == "fallback"
    assert days[2]["outdoor_coverage_pct"] == pytest.approx(100 / 24)
    assert data["baseline_ppm"] == pytest.approx((440 * 23 + 480 * 24 + 520) / 48)
    runtime.raw["sensor.outdoor"] = [state(0, 450), state(8, "unavailable")]
    data = runtime.request("get_series", **request)
    assert data["baseline_source"] == "fallback"
    assert data["subperiod_baselines"][0]["baseline_ppm"] == 450
    assert runtime.request("get_series", **DATES, subperiods=periods) == "invalid_input"


@pytest.mark.parametrize("mode", ["fallback", "sensor", "open_meteo"])
def test_source_selection_and_privacy(runtime, meteo, mode):
    runtime.entry.data.update(outdoor_co2_entity="sensor.old")
    runtime.entry.options.update(outdoor_co2_mode=mode)
    runtime.raw["sensor.old"] = [state(0, 445)]
    config = runtime.request("get_config")
    assert config["outdoor_co2_mode"] == mode
    assert config["outdoor_co2_entity"] == ("sensor.old" if mode == "sensor" else None)
    meteo.get_session.assert_not_called()
    with pytest.raises(vol.Invalid):
        runtime.request("get_series", outdoor_co2_mode="open_meteo")
    meteo.session.get.side_effect = TimeoutError
    data = runtime.request("get_series", **DATES)
    queried = runtime.db.history.get_significant_states.call_args.kwargs["entity_ids"]
    assert ("sensor.old" in queried) == (mode == "sensor")
    assert data["outdoor_co2_mode"] == mode
    assert data["baseline_source"] == ("outdoor_sensor" if mode == "sensor" else "fallback")
    assert data["outdoor_coverage_pct"] == {"fallback": None, "sensor": 100, "open_meteo": 0}[mode]
    assert data["baseline_ppm"] == (445 if mode == "sensor" else 420)
    assert data["indoor_floor_ppm"] is None and not data["baseline_offset_warning"]
    if mode == "open_meteo":
        meteo.get_session.assert_called_once_with(runtime.hass)
    else:
        asyncio.run(runtime.coordinator._async_update_data())
        runtime.request("fit_decay", **DATES)
        meteo.get_session.assert_not_called()


def test_model_hourly_coverage_subperiods_and_manual_fits(runtime, meteo):
    runtime.entry.options.update(outdoor_co2_mode="open_meteo", baseline_ppm=410)
    runtime.raw[ROOM["co2_entity"]] = [state(0, 1050), state(8, 700)]
    meteo.response.json.return_value = {
        "hourly": {
            "time": ["2026-01-01T00:00", "2026-01-01T01:00", "2026-01-01T06:00"],
            "carbon_dioxide": [430, None, 470],
        }
    }
    start = round(START.timestamp() * 1000)
    hour = 3600000
    periods = [
        {"start_ms": start + a * hour, "end_ms": start + b * hour}
        for a, b in [(0, 1), (1, 6), (6, 8), (0, 5)]
    ]
    data = runtime.request("get_series", **DATES, subperiods=periods)
    assert data["outdoor_co2"] == [
        [start, 430],
        [start + hour, None],
        [start + 6 * hour, 470],
        [start + 7 * hour, None],
    ]
    assert data["outdoor_coverage_pct"] == 25
    assert data["baseline_source"] == "open_meteo"
    assert data["baseline_ppm"] == data["average"]["outdoor_co2_ppm"] == 450
    rows = data["subperiod_baselines"]
    assert [r["baseline_ppm"] for r in rows] == [430, 410, 470, 410]
    assert [r["outdoor_coverage_pct"] for r in rows] == [100, 0, 50, 20]
    assert [r["baseline_source"] for r in rows] == [
        "open_meteo",
        "fallback",
        "open_meteo",
        "fallback",
    ]
    assert runtime.request("fit_decay", **DATES)["fitted_baseline_ppm"] == 450
    selection = {**DATES, "start_iso": "2026-01-01T00:30:00Z"}
    sparse = runtime.request("get_series", **selection)
    assert sparse["outdoor_co2"][0] == [start + hour // 2, 430]
    assert sparse["baseline_source"] == "fallback"
    assert sparse["outdoor_coverage_pct"] == 20
    assert sparse["baseline_ppm"] == 410
    partial = runtime.request(
        "get_series", start_iso="2026-01-01T06:10:00Z", end_iso="2026-01-01T06:50:00Z"
    )
    assert partial["baseline_ppm"] == 470 and partial["outdoor_coverage_pct"] == 100
    meteo.session.get.assert_called_once()


@pytest.mark.parametrize(
    ("mode", "count", "ppm", "warning"),
    [
        ("open_meteo", 9, 470, False),
        ("open_meteo", 10, 470, True),
        ("sensor", 10, 439.5, False),
        ("sensor", 10, 439.6, True),
        ("fallback", 10, 470, False),
    ],
)
def test_indoor_floor_and_offset_threshold(runtime, meteo, mode, count, ppm, warning):
    runtime.entry.options.update(
        outdoor_co2_mode=mode, baseline_ppm=470, outdoor_co2_entity="sensor.yard"
    )
    runtime.entry.data["rooms"].append(
        {**ROOM, "id": "other", "co2_entity": "sensor.hall", "volume_m3": 150}
    )
    runtime.raw["sensor.hall"] = [state(0, 430)]
    runtime.raw[ROOM["co2_entity"]] = [state(i / 2, 390 + 40 * i) for i in range(count)]
    runtime.raw[ROOM["co2_entity"]].append(state(6, "unavailable"))
    runtime.raw["sensor.yard"] = [state(0, ppm)]
    meteo.response.json.return_value = {
        "hourly": {"time": ["2026-01-01T00:00", "2026-01-01T01:00"], "carbon_dioxide": [ppm, ppm]}
    }
    series = runtime.request("get_series", **DATES)
    assert series["indoor_floor_ppm"] == (424.5 if count == 10 else None)
    assert series["baseline_offset_warning"] is warning


@pytest.mark.parametrize("mode", ["open_meteo", "fallback", "sensor"])
def test_sensor_registration_attributes_and_cleanup(runtime, mode, meteo):
    entry, hass = runtime.entry, runtime.hass
    entry.options.update(outdoor_co2_mode=mode, outdoor_co2_entity="sensor.yard")
    meteo.response.json.return_value = {
        "hourly": {"time": ["2026-01-01T00:00", "2026-01-01T01:00"], "carbon_dioxide": [450, 470]}
    }
    runtime.raw[ROOM["co2_entity"]] = [state(i / 2, 410 + i) for i in range(10)]
    runtime.raw["sensor.yard"] = [state(0, 440)]
    data = runtime.request("get_series", **DATES)
    coordinator = runtime.coordinator
    coordinator.data = data
    coordinator.async_config_entry_first_refresh = AsyncMock()
    runtime.stub(
        f"custom_components.{DOMAIN}.coordinator", AnalysisCoordinator=lambda h, e: coordinator
    )
    components = sys.modules["homeassistant.components"]
    components.frontend = components.panel_custom = SimpleNamespace()
    registry = Mock()
    records = [
        SimpleNamespace(entity_id="sensor.model", unique_id="example_outdoor_co2"),
        SimpleNamespace(entity_id="sensor.keep", unique_id="example_room_room1_room_mean_co2"),
        SimpleNamespace(entity_id="sensor.other", unique_id="other_outdoor_co2"),
    ]
    runtime.stub(
        "homeassistant.helpers",
        entity_registry=SimpleNamespace(
            async_get=lambda h: registry,
            async_entries_for_config_entry=lambda reg, entry_id: records,
        ),
    )
    runtime.recorder.async_db_ready = asyncio.sleep(0, result=True)
    hass.is_running = True
    hass.config_entries.async_forward_entry_setups = AsyncMock()
    assert asyncio.run(async_setup_entry(hass, entry))
    if mode == "open_meteo":
        registry.async_remove.assert_not_called()
    else:
        registry.async_remove.assert_called_once_with("sensor.model")

    class CoordinatorEntity:
        def __init__(self, coordinator):
            self.coordinator = coordinator

    sys.modules["homeassistant.helpers.update_coordinator"].CoordinatorEntity = CoordinatorEntity
    runtime.stub(
        "homeassistant.helpers.device_registry",
        DeviceInfo=dict,
        DeviceEntryType=SimpleNamespace(SERVICE="service"),
    )
    runtime.stub(
        "homeassistant.components.sensor",
        RestoreSensor=object,
        SensorStateClass=SimpleNamespace(MEASUREMENT="measurement"),
        SensorDeviceClass=SimpleNamespace(CO2="carbon_dioxide", POWER="power"),
    )
    runtime.stub(f"custom_components.{DOMAIN}.entity", MonitorEntity=_load("entity").MonitorEntity)
    entities = []
    asyncio.run(_load("sensor").async_setup_entry(hass, entry, entities.extend))
    by_id = {entity._attr_unique_id: entity for entity in entities}
    attributes = by_id["example_average_ach"].extra_state_attributes
    for key in (
        "outdoor_co2_mode",
        "baseline_source",
        "outdoor_coverage_pct",
        "indoor_floor_ppm",
        "baseline_offset_warning",
    ):
        assert attributes[key] == data[key]
    if mode != "open_meteo":
        assert "example_outdoor_co2" not in by_id
        return
    model = by_id["example_outdoor_co2"]
    assert model._attr_translation_key == "outdoor_co2"
    assert model._attr_native_unit_of_measurement == "ppm"
    assert model._attr_device_class == "carbon_dioxide"
    assert model._attr_state_class == "measurement" and model._attr_suggested_display_precision == 0
    assert model.native_value == 470
    assert model.extra_state_attributes == {
        "source": "open_meteo",
        "model": "Copernicus CAMS via Open-Meteo",
    }
    assert model._attr_attribution == "Air quality data by Open-Meteo.com (Copernicus CAMS)"
    coordinator.data["outdoor_co2"] = []
    assert model.native_value is None


def test_icons_cover_all_translation_keys():
    strings = json.loads((COMPONENT / "strings.json").read_text())
    icons = json.loads((COMPONENT / "icons.json").read_text())["entity"]
    for platform in ("sensor", "number"):
        assert icons[platform].keys() == strings["entity"][platform].keys()
        assert all(item["default"].startswith("mdi:") for item in icons[platform].values())
    assert set(strings["issues"]) == {"missing_source", "unsupported_unit"}


def test_cold_start_and_versioned_panel_lifecycle(runtime):
    from custom_components.co2_ach_monitor import CARD, PANEL, _frontend_urls, async_unload_entry

    hass, entry = runtime.hass, runtime.entry
    hass.data[DOMAIN] = {"entries": {}, "assets": _frontend_urls()}
    components = sys.modules["homeassistant.components"]
    components.frontend = SimpleNamespace(
        add_extra_js_url=Mock(), remove_extra_js_url=Mock(), async_remove_panel=Mock()
    )
    components.panel_custom = SimpleNamespace(async_register_panel=AsyncMock())
    sys.modules["homeassistant.helpers"].entity_registry = SimpleNamespace(
        async_get=Mock(), async_entries_for_config_entry=Mock(return_value=[])
    )
    hass.config_entries.async_forward_entry_setups = AsyncMock()
    hass.config_entries.async_unload_platforms = AsyncMock(return_value=True)
    hass.bus = SimpleNamespace(async_listen_once=Mock(return_value=Mock()))
    entry.async_on_unload = Mock()
    runtime.recorder.async_db_ready = asyncio.sleep(0, result=False)
    with pytest.raises(sys.modules["homeassistant.exceptions"].ConfigEntryNotReady):
        asyncio.run(async_setup_entry(hass, entry))
    hass.config_entries.async_forward_entry_setups.assert_not_awaited()
    runtime.recorder.async_db_ready = asyncio.sleep(0, result=True)
    assert asyncio.run(async_setup_entry(hass, entry))
    hass.config_entries.async_forward_entry_setups.assert_awaited_once()
    components.frontend.add_extra_js_url.assert_called_once_with(hass, _frontend_urls()[CARD])
    assert (
        components.panel_custom.async_register_panel.call_args.kwargs["module_url"]
        == _frontend_urls()[PANEL]
    )
    refresh = entry.runtime_data.async_refresh
    refresh.assert_not_awaited()
    event, listener = hass.bus.async_listen_once.call_args.args
    assert event == "started"
    asyncio.run(listener(None))
    refresh.assert_awaited_once()
    assert asyncio.run(async_unload_entry(hass, entry))
    components.frontend.remove_extra_js_url.assert_called_once_with(hass, _frontend_urls()[CARD])
    entry.async_on_unload.call_args.args[0]()
    hass.bus.async_listen_once.return_value.assert_not_called()


def test_repairs_after_start_and_recovery(runtime):
    hass, entry = runtime.hass, runtime.entry
    gate = "binary_sensor.sample_window"
    entry.data["rooms"][0]["window_entity"] = gate
    entry.data["indoor_temp_entity"] = "sensor.sample_temp"
    states = {ROOM["co2_entity"]: state(0, 800), "sensor.sample_temp": state(0, 20, "unknown_unit")}
    hass.states = states
    asyncio.run(runtime.coordinator._async_update_data())
    runtime.issues.async_create_issue.assert_not_called()
    hass.is_running = True
    asyncio.run(runtime.coordinator._async_update_data())
    issues = runtime.issues.async_create_issue.call_args_list
    assert {call.kwargs["translation_key"] for call in issues} == {
        "missing_source",
        "unsupported_unit",
    }
    assert {call.kwargs["translation_placeholders"]["entity_id"] for call in issues} == {
        gate,
        "sensor.sample_temp",
    }
    assert all(call.kwargs["config_entry_id"] == entry.entry_id for call in issues)
    runtime.issues.async_create_issue.reset_mock()
    runtime.issues.async_delete_issue.reset_mock()
    states[gate] = state(0, "off", None)
    states["sensor.sample_temp"] = state(0, 72, "°F")
    asyncio.run(runtime.coordinator._async_update_data())
    runtime.issues.async_create_issue.assert_not_called()
    for call in issues:
        runtime.issues.async_delete_issue.assert_any_call(*call.args)


def test_repairs_legacy_signature_and_non_string_unit(runtime):
    def create_issue(
        hass, domain, issue_id, *, is_fixable, severity, translation_key, translation_placeholders
    ):
        pass

    runtime.issues.async_create_issue = create_autospec(create_issue)
    runtime.hass.is_running = True
    key = ROOM["co2_entity"]
    runtime.hass.states = {key: state(0, 750, 42)}
    asyncio.run(runtime.coordinator._async_update_data())
    call = runtime.issues.async_create_issue.call_args
    assert call.args == (runtime.hass, DOMAIN, f"example_source_{key}")
    assert call.kwargs["translation_key"] == "unsupported_unit"


def test_diagnostics_are_redacted_and_bounded(runtime):
    def redact(value, keys):
        if isinstance(value, list):
            return [redact(v, keys) for v in value]
        if isinstance(value, dict):
            return {k: "REDACTED" if k in keys else redact(v, keys) for k, v in value.items()}
        return value

    runtime.stub("homeassistant.components.diagnostics", async_redact_data=redact)
    diagnostics = _load("diagnostics")
    hass, entry = runtime.hass, runtime.entry
    entry.options = {k: "sensitive" for k in ("occupants", "schedule", "latitude", "longitude")}
    hass.states = {ROOM["co2_entity"]: state(0, 750)}
    entry.runtime_data = coord = runtime.coordinator
    coord.data = None
    coord.last_update_success = False
    get = diagnostics.async_get_config_entry_diagnostics
    assert asyncio.run(get(hass, entry))["latest_window"] is None
    runtime.raw[ROOM["co2_entity"]] = [
        state(i / 12, 430 + 600 * exp(-0.4 * i / 12)) for i in range(97)
    ]
    coord.data = runtime.request("get_series", **DATES)
    coord.last_update_success = True
    report = asyncio.run(get(hass, entry))
    text = json.dumps(report)
    assert all(
        word not in text
        for word in ("sensitive", ROOM["co2_entity"], "weighted_co2", "room_fits", "fitted_curve")
    )
    assert report["coordinator"]["last_update_success"]
    assert report["daily_status"]["counts"] == {"detected": 1}
    assert report["latest_window"]["ach"] == pytest.approx(0.4)
    assert not report["open_meteo"]["enabled"]
    assert report["sources"] == [{"role": "co2", "health": "ok"}]


def test_restore_sensors_until_first_success_and_number_available(runtime):
    class Entity:
        def __init__(self, coordinator, key, room=None):
            self.coordinator = coordinator
            self._attr_translation_key = key

        async def async_added_to_hass(self):
            pass

    class Restore:
        async def async_get_last_sensor_data(self):
            return SimpleNamespace(native_value=0.52)

        async def async_get_last_state(self):
            return SimpleNamespace(
                attributes={"last_decay_end": START.isoformat(), "last_skip_reason": "small_drop"}
            )

    runtime.stub(f"custom_components.{DOMAIN}.entity", MonitorEntity=Entity)
    runtime.stub(
        "homeassistant.components.sensor",
        RestoreSensor=Restore,
        SensorStateClass=SimpleNamespace(MEASUREMENT="measurement"),
        SensorDeviceClass=SimpleNamespace(CO2="carbon_dioxide", POWER="power"),
    )
    runtime.stub(
        "homeassistant.components.number",
        NumberEntity=object,
        NumberMode=SimpleNamespace(BOX="box"),
    )
    sensor, number = _load("sensor"), _load("number")
    assert sensor.PARALLEL_UPDATES == number.PARALLEL_UPDATES == 0
    coord = runtime.coordinator
    coord.last_update_success = False
    coord.data = None
    production = number.DailyProduction(coord, "daily_co2_production")
    assert production.available and production._attr_entity_category == "config"
    invalid = sensor.MonitorSensor(coord, "average_ach")
    invalid.async_get_last_sensor_data = AsyncMock(return_value=SimpleNamespace(native_value=True))
    asyncio.run(invalid.async_added_to_hass())
    assert invalid.native_value is None
    outdoor = sensor.OutdoorCO2Sensor(coord, "outdoor_co2")
    building = sensor.MonitorSensor(coord, "decay_ach")
    room = sensor.MonitorSensor(coord, "room_decay_ach", ROOM)
    for entity in (outdoor, building, room):
        assert entity.native_value is None
        asyncio.run(entity.async_added_to_hass())
        assert entity.native_value == 0.52
        assert entity.available
    assert (
        room.extra_state_attributes
        == building.extra_state_attributes
        == {"last_decay_end": START.isoformat(), "last_skip_reason": "small_drop"}
    )
    runtime.raw[ROOM["co2_entity"]] = [
        state(i / 12, 430 + 600 * exp(-0.4 * i / 12)) for i in range(97)
    ]
    coord.data = runtime.request("get_series", **DATES)
    assert outdoor.native_value is None
    for entity in (room, building):
        assert entity.native_value == pytest.approx(0.4)
        attrs = entity.extra_state_attributes
        assert attrs["last_decay_end"] == END.isoformat()
        assert attrs["last_skip_reason"] is None and "room_fits" not in attrs["latest_window"]
    runtime.raw.clear()
    coord.data = runtime.request("get_series", **DATES)
    assert room.native_value is building.native_value is None
    assert room.extra_state_attributes["last_skip_reason"] == "no_data"
