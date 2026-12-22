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
from unittest.mock import AsyncMock, Mock

import pytest
import voluptuous as vol
import yaml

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
    assert manifest["version"] == "0.1.0"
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
    assert strings == json.loads((COMPONENT / "translations" / "en.json").read_text())
    assert set(strings["config"]["step"]["user"]["data"]) == {*DEFAULTS, *SOURCES, "name"}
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
        "weighted_mean_co2",
        "ventilation_heat_loss_coefficient",
        "ventilation_heat_loss",
    }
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
def runtime(monkeypatch):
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
        data={},
        config_entries=SimpleNamespace(
            async_update_entry=lambda entry, options: setattr(entry, "options", options)
        ),
        async_add_executor_job=AsyncMock(side_effect=execute),
    )
    entry = SimpleNamespace(
        entry_id="example", data={"name": "House", "rooms": [dict(ROOM)]}, options={}
    )
    coordinator = _load("coordinator").AnalysisCoordinator(hass, entry)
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
        raw=raw,
        statistics=statistics,
        recorder=recorder,
        db=db,
        entry=entry,
        coordinator=coordinator,
        user=user,
        schemas=schemas,
        hass=hass,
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
    runtime.db.statistics.statistics_during_period.assert_not_called()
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
    assert not runtime.entry.options
    result = runtime.request("calculate_schedule", save=True, **request)
    assert result["saved"]
    assert runtime.entry.options["daily_co2_liters"] == pytest.approx(427.68)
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


def test_hourly_statistics_include_both_selected_endpoints(runtime):
    runtime.statistics[ROOM["co2_entity"]] = [
        {"start": START.timestamp() + i * 3600, "mean": 510 + 620 * exp(-0.35 * i)}
        for i in range(9)
    ]
    fit = runtime.request("fit_decay", **DATES, refine=True)
    assert len(fit["fitted_curve"]) == 9
    assert fit["ach"] == pytest.approx(0.35)
    selection = {**DATES, "start_iso": (START + timedelta(minutes=20)).isoformat()}
    result = runtime.request("get_series", **selection)
    assert result["weighted_co2"][0][0] == int(START.timestamp() * 1000) + 1200000
    assert runtime.db.statistics.statistics_during_period.call_args.args[1] == START


def test_chart_selection_includes_rounded_endpoint(runtime):
    last = state(8, 440)
    last.last_changed += timedelta(microseconds=320)
    runtime.raw[ROOM["co2_entity"]] = [state(0, 890), last]
    fit = runtime.request("fit_decay", **DATES)
    assert fit["ach"] == pytest.approx(0.3946250526437642)
