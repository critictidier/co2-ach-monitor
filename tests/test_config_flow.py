"""Exercise the flow steps with only Home Assistant UI primitives stubbed."""

import asyncio
import sys
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import SimpleNamespace

import pytest
import voluptuous as vol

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
    for key in ("daily_co2_liters", "building_volume_m3"):
        assert fields[key].config["step"] == "any"
    values["advanced"]["daily_co2_low_liters"] = 1500
    invalid = asyncio.run(setup.async_step_user(schema(values)))
    assert invalid["errors"] == {"base": "invalid_range"}
    assert setup.suggestions == values
    values["advanced"]["daily_co2_low_liters"] = 700
    sensor = asyncio.run(setup.async_step_user(schema(values)))
    assert sensor["step_id"] == "outdoor_sensor"
    room = asyncio.run(setup.async_step_outdoor_sensor({"outdoor_co2_entity": "sensor.outside"}))
    assert room["step_id"] == "room"
    for selector in (
        sensor["data_schema"].schema["outdoor_co2_entity"],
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
    assert "outdoor_co2_entity" not in values["outdoor_co2"]
    assert values["outdoor_co2"]["outdoor_co2_mode"] == "sensor"
    assert values["building_volume_m3"] == 60
    values["building_volume_m3"] = 59
    assert asyncio.run(options.async_step_building(values))["errors"] == {
        "base": "building_too_small"
    }
    values["building_volume_m3"] = 60
    assert asyncio.run(options.async_step_building(values))["step_id"] == "outdoor_sensor"
    assert options.suggestions == {"outdoor_co2_entity": "sensor.outside"}
    conflict = {"outdoor_co2_entity": "sensor.office"}
    invalid = asyncio.run(options.async_step_outdoor_sensor(conflict))
    assert invalid["errors"] == {"base": "indoor_outdoor_conflict"}
    assert options.suggestions == conflict
    assert options.pending["outdoor_co2_entity"] == "sensor.outside"
    menu = asyncio.run(options.async_step_outdoor_sensor({"outdoor_co2_entity": "sensor.outside"}))
    assert menu["step_id"] == "init"
    assert menu["description_placeholders"]["summary"] == (
        "House · 60 m³ · Outdoor CO₂: sensor.outside · 2 rooms (Office, Hall)"
    )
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
            title="Home",
            data={
                "name": "Home",
                "rooms": [{**ROOM, "id": "one"}],
                "outdoor_co2_entity": "sensor.old",
            },
            options={},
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
    assert list(group.schema.schema) == ["outdoor_co2_mode", "baseline_ppm"]
    assert outdoor == {"outdoor_co2_mode": "sensor" if editing else "fallback", "baseline_ppm": 420}
    outdoor["outdoor_co2_mode"] = mode
    if mode == "open_meteo":
        for coordinate in ("latitude", "longitude"):
            setattr(form.hass.config, coordinate, None)
            assert asyncio.run(step(schema(values)))["errors"] == {"base": "missing_ha_location"}
            setattr(form.hass.config, coordinate, 0)
    result = asyncio.run(step(schema(values)))
    if mode == "sensor":
        assert result["step_id"] == "outdoor_sensor"
        picker = result["data_schema"]
        assert list(picker.schema) == ["outdoor_co2_entity"]
        with pytest.raises(vol.Invalid):
            picker({})
        assert form.suggestions == ({"outdoor_co2_entity": "sensor.old"} if editing else {})
        if editing:
            assert "sensor.old" in picker.schema["outdoor_co2_entity"].config["include_entities"]
        result = asyncio.run(
            form.async_step_outdoor_sensor(picker({"outdoor_co2_entity": "sensor.outside"}))
        )
    assert result["step_id"] == ("init" if editing else "room")
    saved = asyncio.run(form.async_step_save() if editing else form.async_step_room(dict(ROOM)))
    assert saved["data"]["outdoor_co2_mode"] == mode
    assert saved["data"]["outdoor_co2_entity"] == ("sensor.outside" if mode == "sensor" else None)


@pytest.mark.parametrize("gate", ["occupancy_entity", "window_entity"])
def test_room_exclusions_and_volume_round_trip(flow, gate):
    setup = flow.ConfigFlow()
    asyncio.run(setup.async_step_user())
    form = asyncio.run(setup.async_step_user(setup.suggestions))
    schema = form["data_schema"]
    assert setup.suggestions == {"volume_m3": 30, "exclusions": {}}
    assert schema.schema["volume_m3"].config["min"] == 0.1
    assert schema.schema["volume_m3"].config["step"] == "any"
    assert schema.schema["exclusions"].options["collapsed"]
    exclusions = {gate: "binary_sensor.gate"}
    values = {**ROOM, "volume_m3": 32.75, "exclusions": exclusions}
    invalid = asyncio.run(setup.async_step_room(schema({**values, "name": " "})))
    assert invalid["errors"] == {"name": "empty_name"}
    assert setup.suggestions["exclusions"] == exclusions
    assert setup.suggestions["volume_m3"] == 32.75
    assert not invalid["data_schema"].schema["exclusions"].options["collapsed"]
    data = asyncio.run(setup.async_step_room(schema(values)))["data"]
    (room,) = data["rooms"]
    assert "exclusions" not in room and room[gate] == exclusions[gate]

    options = flow.OptionsFlow()
    options.config_entry = SimpleNamespace(title="Home", data=data, options={})
    asyncio.run(options.async_step_init())
    choice = {"room_id": room["id"]}
    edit = asyncio.run(options.async_step_edit_room(choice))
    assert options.suggestions == values
    assert not edit["data_schema"].schema["exclusions"].options["collapsed"]
    cleared = edit["data_schema"]({**values, "exclusions": {}})
    menu = asyncio.run(options.async_step_room(cleared))
    assert menu["description_placeholders"]["save_note"].startswith("You have unsaved changes")
    edit = asyncio.run(options.async_step_edit_room(choice))
    assert edit["data_schema"].schema["exclusions"].options["collapsed"]
    assert options.suggestions["exclusions"] == {}
    assert options.pending["rooms"][0][gate] is None
    assert room[gate] == exclusions[gate]


def test_options_summary_save_notice_and_choices(flow):
    options = flow.OptionsFlow()
    options.config_entry = SimpleNamespace(
        title="Home",
        data={"name": "Home", "rooms": [{**ROOM, "id": "first", "color": "blue"}]},
        options={},
    )
    menu = asyncio.run(options.async_step_init())
    assert menu["description_placeholders"] == {
        "summary": "Home · 30 m³ (room total) · Outdoor CO₂: 420 ppm fallback · 1 room (Office)",
        "save_note": "Choose Save changes from the menu after making edits.",
    }
    asyncio.run(options.async_step_building())
    values = options.suggestions
    values["building_volume_m3"] = 185
    values["outdoor_co2"]["outdoor_co2_mode"] = "open_meteo"
    menu = asyncio.run(options.async_step_building(values))
    prefix = "Home · 185 m³ · Outdoor CO₂: Open-Meteo Air Quality · "
    note = "You have unsaved changes — choose Save changes to apply them."
    assert menu["description_placeholders"] == {
        "summary": prefix + "1 room (Office)",
        "save_note": note,
    }
    for name in ("Hall", "Study"):
        asyncio.run(options.async_step_room())
        assert options.suggestions == {"volume_m3": 30, "exclusions": {}}
        menu = asyncio.run(
            options.async_step_room(
                {"name": name, "volume_m3": 35.5, "co2_entity": f"sensor.{name.lower()}"}
            )
        )
    assert menu["description_placeholders"] == {"summary": prefix + "3 rooms", "save_note": note}
    for step in (options.async_step_edit_room, options.async_step_remove_room):
        form = asyncio.run(step())
        choices = form["data_schema"].schema["room_id"].config["options"]
        assert [choice["label"] for choice in choices] == [
            "Office (30 m³)",
            "Hall (35.5 m³)",
            "Study (35.5 m³)",
        ]
    menu = asyncio.run(options.async_step_remove_room({"room_id": "first"}))
    assert menu["description_placeholders"] == {
        "summary": prefix + "2 rooms (Hall, Study)",
        "save_note": note,
    }


def test_legacy_small_room_remains_editable(flow):
    options = flow.OptionsFlow()
    room = {**ROOM, "id": "one", "volume_m3": 0.05}
    options.config_entry = SimpleNamespace(
        title="Home", data={"name": "Home", "rooms": [room]}, options={}
    )
    asyncio.run(options.async_step_init())
    form = asyncio.run(options.async_step_edit_room({"room_id": "one"}))
    assert options.suggestions["volume_m3"] == 0.05
    assert form["data_schema"].schema["volume_m3"].config["min"] == 0.05


def test_ppm_sensor_device_class_and_integer_days(flow):
    setup = flow.ConfigFlow()
    setup.hass.states.async_all = lambda domain: [
        SimpleNamespace(
            entity_id=f"sensor.test{i}",
            attributes={"device_class": kind, "unit_of_measurement": "ppm"},
        )
        for i, kind in enumerate(
            (None, "carbon_dioxide", "carbon_monoxide", "volatile_organic_compounds", "tds")
        )
    ]
    assert flow._co2_entity(setup.hass, current="sensor.test2").config["include_entities"] == [
        "sensor.test0",
        "sensor.test1",
    ]
    asyncio.run(setup.async_step_user())
    values = setup.suggestions
    values["advanced"]["averaging_days"] = 7.0
    asyncio.run(setup.async_step_user(values))
    assert type(setup.pending["averaging_days"]) is int
