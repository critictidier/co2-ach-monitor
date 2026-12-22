"""Exercise the flow steps with only Home Assistant UI primitives stubbed."""

import asyncio
import sys
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import SimpleNamespace

import pytest

from custom_components.co2_ach_monitor.const import DEFAULTS, DOMAIN, SOURCES, settings

ROOM = {"name": "Office", "co2_entity": "sensor.office", "volume_m3": 30}


@pytest.fixture
def flow(monkeypatch):
    class Section:
        def __init__(self, schema, options):
            self.schema = schema
            self.options = options

        def __call__(self, value):
            return self.schema(value)

    class Flow:
        def __init_subclass__(cls, **kwargs):
            pass

        def add_suggested_values_to_schema(self, schema, values):
            self.suggestions = values
            return schema

        def async_show_form(self, **kwargs):
            return kwargs

        def async_show_menu(self, **kwargs):
            return kwargs

        def async_create_entry(self, **kwargs):
            return kwargs

    class Selector:
        def __init__(self, config):
            self.config = config

        def __call__(self, value):
            return value

    entries = SimpleNamespace(ConfigFlow=Flow, OptionsFlowWithReload=Flow)
    selectors = SimpleNamespace(
        EntitySelector=Selector, NumberSelector=Selector, SelectSelector=Selector
    )
    monkeypatch.setitem(sys.modules, "homeassistant", SimpleNamespace(config_entries=entries))
    monkeypatch.setitem(sys.modules, "homeassistant.core", SimpleNamespace(callback=lambda f: f))
    monkeypatch.setitem(
        sys.modules, "homeassistant.data_entry_flow", SimpleNamespace(section=Section)
    )
    monkeypatch.setitem(sys.modules, "homeassistant.helpers", SimpleNamespace(selector=selectors))
    path = Path(__file__).parents[1] / "custom_components" / DOMAIN / "config_flow.py"
    spec = spec_from_file_location(f"custom_components.{DOMAIN}.config_flow", path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)

    def sensors(domain):
        assert domain == "sensor"
        return [
            SimpleNamespace(entity_id="sensor.office", attributes={"unit_of_measurement": "PpM"}),
            SimpleNamespace(
                entity_id="sensor.outside", attributes={"device_class": "carbon_dioxide"}
            ),
            SimpleNamespace(entity_id="sensor.humidity", attributes={"unit_of_measurement": "%"}),
        ]

    Flow.hass = SimpleNamespace(
        states=SimpleNamespace(async_all=sensors), config=SimpleNamespace(latitude=0, longitude=0)
    )
    return module


def test_sections_round_trip_and_selectors(flow):
    setup = flow.ConfigFlow()
    form = asyncio.run(setup.async_step_user())
    schema = form["data_schema"]
    fields = schema.schema
    assert list(fields) == [
        "name",
        "daily_co2_liters",
        "building_volume_m3",
        "outdoor_co2",
        "weather",
        "advanced",
    ]
    assert [fields[key].options["collapsed"] for key in ("outdoor_co2", "weather", "advanced")] == [
        False,
        True,
        True,
    ]
    assert "building_volume_m3" not in setup.suggestions
    assert flow._flatten_building(schema(setup.suggestions)) == {
        **DEFAULTS,
        **dict.fromkeys(SOURCES),
        "name": "Home",
    }
    values = {**setup.suggestions, "building_volume_m3": 40}
    values["outdoor_co2"]["outdoor_co2_mode"] = "sensor"
    values["outdoor_co2"]["outdoor_co2_entity"] = "sensor.outside"
    values["advanced"]["daily_co2_low_liters"] = 1500
    invalid = asyncio.run(setup.async_step_user(schema(values)))
    assert invalid["errors"] == {"base": "invalid_range"}
    assert setup.suggestions == values
    values["advanced"]["daily_co2_low_liters"] = 700
    room = asyncio.run(setup.async_step_user(schema(values)))
    assert room["step_id"] == "room"
    for selector in (
        fields["outdoor_co2"].schema.schema["outdoor_co2_entity"],
        room["data_schema"].schema["co2_entity"],
    ):
        assert selector.config == {
            "filter": {"domain": "sensor"},
            "include_entities": ["sensor.office", "sensor.outside"],
        }
    assert asyncio.run(setup.async_step_room({**ROOM, "volume_m3": 41}))["errors"] == {
        "base": "building_too_small"
    }
    assert asyncio.run(setup.async_step_room({**ROOM, "co2_entity": "sensor.outside"}))[
        "errors"
    ] == {"base": "indoor_outdoor_conflict"}
    data = asyncio.run(setup.async_step_room(dict(ROOM)))["data"]
    assert data["outdoor_co2_entity"] == "sensor.outside"
    assert data["building_volume_m3"] == 40
    assert not {"outdoor_co2", "weather", "advanced"}.intersection(data)


def test_options_validation_edit_and_clear(flow):
    options = flow.OptionsFlow()
    rooms = [
        {**ROOM, "id": "one"},
        {**ROOM, "id": "two", "name": "Hall", "co2_entity": "sensor.hall"},
    ]
    options.config_entry = SimpleNamespace(
        title="House",
        data={
            "name": "House",
            "rooms": rooms,
            "building_volume_m3": 60,
            "outdoor_co2_entity": "sensor.outside",
        },
        options={},
    )
    asyncio.run(options.async_step_init())
    asyncio.run(options.async_step_building())
    values = options.suggestions
    assert values["outdoor_co2"]["outdoor_co2_entity"] == "sensor.outside"
    assert values["outdoor_co2"]["outdoor_co2_mode"] == "sensor"
    assert values["building_volume_m3"] == 60
    for volume, sensor, expected in [
        (59, "sensor.outside", "building_too_small"),
        (60, "sensor.office", "indoor_outdoor_conflict"),
    ]:
        values["building_volume_m3"] = volume
        values["outdoor_co2"]["outdoor_co2_entity"] = sensor
        assert asyncio.run(options.async_step_building(values))["errors"] == {"base": expected}
    asyncio.run(options.async_step_edit_room({"room_id": "one"}))
    assert asyncio.run(options.async_step_room({**ROOM, "volume_m3": 31}))["errors"] == {
        "base": "building_too_small"
    }
    assert asyncio.run(options.async_step_room(dict(ROOM)))["step_id"] == "init"
    del values["building_volume_m3"]
    values["outdoor_co2"]["outdoor_co2_mode"] = "fallback"
    asyncio.run(options.async_step_building(values))
    options.config_entry.options.update(
        daily_co2_liters=1200, daily_co2_low_liters=840, daily_co2_high_liters=1560
    )
    result = asyncio.run(options.async_step_save())["data"]
    assert result["outdoor_co2_entity"] is result["building_volume_m3"] is None
    assert [r["id"] for r in result["rooms"]] == ["one", "two"]
    assert options.config_entry.options.items() <= result.items()


@pytest.mark.parametrize(
    ("data", "options", "mode"),
    [
        ({}, {}, "fallback"),
        ({"outdoor_co2_entity": ""}, {}, "fallback"),
        ({"outdoor_co2_entity": "sensor.outside"}, {}, "sensor"),
        ({}, {"outdoor_co2_entity": "sensor.outside"}, "sensor"),
        ({"outdoor_co2_entity": "sensor.outside"}, {"outdoor_co2_entity": None}, "fallback"),
        ({"outdoor_co2_mode": "fallback"}, {"outdoor_co2_entity": "sensor.outside"}, "fallback"),
        (
            {"outdoor_co2_entity": "sensor.outside"},
            {"outdoor_co2_mode": "open_meteo"},
            "open_meteo",
        ),
    ],
)
def test_legacy_inference_and_explicit_modes(data, options, mode):
    config = settings(SimpleNamespace(data=data, options=options))
    assert config["outdoor_co2_mode"] == mode
    assert config["outdoor_co2_entity"] == ("sensor.outside" if mode == "sensor" else None)


@pytest.mark.parametrize("editing", [False, True])
@pytest.mark.parametrize("mode", ["fallback", "sensor", "open_meteo"])
def test_outdoor_mode_selector_validation_and_save(flow, editing, mode):
    if editing:
        form = flow.OptionsFlow()
        form.config_entry = SimpleNamespace(
            title="Home", data={"name": "Home", "rooms": [{**ROOM, "id": "one"}]}, options={}
        )
        asyncio.run(form.async_step_init())
        step = form.async_step_building
    else:
        form = flow.ConfigFlow()
        step = form.async_step_user
    schema = asyncio.run(step())["data_schema"]
    group = schema.schema["outdoor_co2"]
    assert group.options["collapsed"] is False
    assert group.schema.schema["outdoor_co2_mode"].config == {
        "options": ["fallback", "sensor", "open_meteo"],
        "mode": "dropdown",
        "translation_key": "outdoor_co2_mode",
    }
    values = form.suggestions
    outdoor = values["outdoor_co2"]
    assert outdoor == {"outdoor_co2_mode": "fallback", "baseline_ppm": 420}
    outdoor["outdoor_co2_mode"] = mode
    if mode == "sensor":
        assert asyncio.run(step(schema(values)))["errors"] == {"base": "missing_outdoor_sensor"}
    if mode == "open_meteo":
        for coordinate in ("latitude", "longitude"):
            setattr(form.hass.config, coordinate, None)
            assert asyncio.run(step(schema(values)))["errors"] == {"base": "missing_ha_location"}
            setattr(form.hass.config, coordinate, 0)
    outdoor["outdoor_co2_entity"] = "sensor.outside" if mode == "sensor" else ROOM["co2_entity"]
    result = asyncio.run(step(schema(values)))
    assert result["step_id"] == ("init" if editing else "room")
    saved = asyncio.run(form.async_step_save() if editing else form.async_step_room(dict(ROOM)))
    assert saved["data"]["outdoor_co2_mode"] == mode
    assert saved["data"]["outdoor_co2_entity"] == ("sensor.outside" if mode == "sensor" else None)
