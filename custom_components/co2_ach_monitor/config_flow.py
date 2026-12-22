"""Building setup and repeatable room management."""

from math import isfinite
from uuid import uuid4

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.core import callback
from homeassistant.helpers import selector

from .const import (
    COLORS,
    DEFAULTS,
    DOMAIN,
    GATES,
    PRODUCTION_MAX,
    PRODUCTION_MIN,
    SOURCES,
    settings,
)


def _entity(domain, device_class=None):
    filters = {"domain": domain}
    if device_class:
        filters["device_class"] = device_class
    return selector.EntitySelector({"filter": filters})


def _number(minimum, maximum, unit, step="any"):
    return selector.NumberSelector(
        {
            "min": minimum,
            "max": maximum,
            "mode": "box",
            "step": step,
            **({"unit_of_measurement": unit} if unit else {}),
        }
    )


def _building_schema():
    fields = {
        vol.Required("name"): str,
        vol.Optional("outdoor_co2_entity"): _entity("sensor", "carbon_dioxide"),
        vol.Required("baseline_ppm"): _number(1, 5000, "ppm"),
        vol.Required("daily_co2_liters"): _number(PRODUCTION_MIN, PRODUCTION_MAX, "L/day"),
        vol.Required("daily_co2_low_liters"): _number(0, 5000, "L/day"),
        vol.Required("daily_co2_high_liters"): _number(0, 5000, "L/day"),
        vol.Required("averaging_days"): _number(1, 365, "d", 1),
    }
    for key, device_class in SOURCES.items():
        if key != "outdoor_co2_entity":
            fields[vol.Optional(key)] = _entity("sensor", device_class)
    fields.update(
        {
            vol.Required("design_delta_t_k"): _number(0, 100, "K"),
            vol.Required("ppm_uncertainty"): _number(0, 5000, "ppm"),
            vol.Required("min_duration_hours"): _number(0.1, 168, "h"),
            vol.Required("min_drop_ppm"): _number(1, 10000, "ppm"),
            vol.Required("min_r2"): _number(0, 1, None, 0.01),
        }
    )
    return vol.Schema(fields)


def _room_schema(add_more):
    fields = {
        vol.Required("name"): str,
        vol.Required("co2_entity"): _entity("sensor", "carbon_dioxide"),
        vol.Required("volume_m3"): _number(0.01, 1e6, "m³"),
        vol.Optional("occupancy_entity"): _entity("binary_sensor"),
        vol.Optional("window_entity"): _entity("binary_sensor"),
    }
    if add_more:
        fields[vol.Optional("add_another", default=False)] = bool
    return vol.Schema(fields)


class _Forms:
    """Keep pending edits isolated until the flow is saved."""

    editing = False
    room_id = None

    async def _building(self, step, user_input):
        errors = {}
        if user_input is not None:
            if not user_input["name"].strip():
                errors["name"] = "empty_name"
            elif not all(isfinite(user_input[key]) for key in DEFAULTS):
                errors["base"] = "invalid_number"
            elif user_input["daily_co2_low_liters"] > user_input["daily_co2_high_liters"]:
                errors["daily_co2_high_liters"] = "invalid_range"
            else:
                self.pending.update(
                    {**dict.fromkeys(SOURCES), **user_input, "name": user_input["name"].strip()}
                )
                if self.editing:
                    return await self.async_step_init()
                return await self.async_step_room()
        values = user_input or self.pending
        return self.async_show_form(
            step_id=step,
            errors=errors,
            data_schema=self.add_suggested_values_to_schema(
                _building_schema(), {k: v for k, v in values.items() if v is not None}
            ),
        )

    async def async_step_room(self, user_input=None):
        rooms = self.pending["rooms"]
        old = next((r for r in rooms if r["id"] == self.room_id), None)
        errors = {}
        if user_input is not None:
            name = user_input["name"].strip()
            others = [r for r in rooms if r is not old]
            if not name:
                errors["name"] = "empty_name"
            elif not isfinite(user_input["volume_m3"]):
                errors["volume_m3"] = "invalid_number"
            elif any(r["name"].casefold() == name.casefold() for r in others):
                errors["name"] = "duplicate_room"
            elif any(r["co2_entity"] == user_input["co2_entity"] for r in others):
                errors["co2_entity"] = "duplicate_sensor"
            else:
                room = {**dict.fromkeys(GATES), **user_input, "name": name}
                more = room.pop("add_another", False)
                if old:
                    rooms[rooms.index(old)] = {**old, **room}
                else:
                    color = next(
                        (c for c in COLORS if all(r["color"] != c for r in rooms)),
                        COLORS[len(rooms) % len(COLORS)],
                    )
                    rooms.append({**room, "id": uuid4().hex, "color": color})
                self.room_id = None
                if self.editing:
                    return await self.async_step_init()
                if more:
                    return await self.async_step_room()
                return self.async_create_entry(title=self.pending["name"], data=self.pending)
        values = user_input or old or {}
        return self.async_show_form(
            step_id="room",
            errors=errors,
            data_schema=self.add_suggested_values_to_schema(
                _room_schema(not self.editing), {k: v for k, v in values.items() if v is not None}
            ),
        )


class ConfigFlow(_Forms, config_entries.ConfigFlow, domain=DOMAIN):
    """Set up one building and at least one room."""

    VERSION = 1

    async def async_step_user(self, user_input=None):
        self.pending = {**DEFAULTS, "name": "Home", "rooms": []}
        return await self._building("user", user_input)

    @staticmethod
    @callback
    def async_get_options_flow(config_entry):
        return OptionsFlow()


class OptionsFlow(_Forms, config_entries.OptionsFlowWithReload):
    """Edit settings without losing stable room IDs or the saved schedule."""

    editing = True

    async def async_step_init(self, user_input=None):
        if not hasattr(self, "pending"):
            self.pending = settings(self.config_entry)
            self.pending["rooms"] = list(self.pending["rooms"])
            self.initial_production = self.pending["daily_co2_liters"]
        choices = ["building", "room", "edit_room"]
        if len(self.pending["rooms"]) > 1:
            choices.append("remove_room")
        return self.async_show_menu(step_id="init", menu_options=[*choices, "save"])

    async def async_step_building(self, user_input=None):
        return await self._building("building", user_input)

    def _choose_room(self, step):
        options = [{"label": r["name"], "value": r["id"]} for r in self.pending["rooms"]]
        return self.async_show_form(
            step_id=step,
            data_schema=vol.Schema(
                {
                    vol.Required("room_id"): selector.SelectSelector(
                        {"options": options, "mode": "dropdown"}
                    )
                }
            ),
        )

    async def async_step_edit_room(self, user_input=None):
        if user_input is None:
            return self._choose_room("edit_room")
        self.room_id = user_input["room_id"]
        return await self.async_step_room()

    async def async_step_remove_room(self, user_input=None):
        if len(self.pending["rooms"]) > 1:
            if user_input is None:
                return self._choose_room("remove_room")
            self.pending["rooms"] = [
                r for r in self.pending["rooms"] if r["id"] != user_input["room_id"]
            ]
        return await self.async_step_init()

    async def async_step_save(self, user_input=None):
        entry = self.config_entry
        if entry.title != self.pending["name"]:
            self.hass.config_entries.async_update_entry(entry, title=self.pending["name"])
        if self.pending["daily_co2_liters"] == self.initial_production:
            self.pending["daily_co2_liters"] = settings(entry)["daily_co2_liters"]
        options = {
            **entry.options,
            **{k: self.pending[k] for k in (*DEFAULTS, *SOURCES, "name", "rooms")},
        }
        return self.async_create_entry(title="", data=options)
