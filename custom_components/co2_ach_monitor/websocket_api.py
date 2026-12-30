"""Authenticated access to one configured building at a time."""

from datetime import UTC, datetime
from functools import partial

import voluptuous as vol
from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components import websocket_api

from .analysis import volume_info
from .co2_production import (
    ACTIVITY_MET,
    DEFAULT_OCCUPANTS,
    DEFAULT_SCHEDULE,
    PROFILES,
    calculate_schedule,
    normalize_occupant,
)
from .const import DOMAIN, source_ids

ENTRY = {vol.Optional("entry_id"): str}
FIT_FIELDS = {
    vol.Required("start_iso"): str,
    vol.Required("end_iso"): str,
    vol.Optional("room_id"): str,
    vol.Optional("baseline_ppm"): vol.All(vol.Coerce(float), vol.Range(min=1, max=10000)),
    vol.Optional("refine", default=False): bool,
}


def _timestamp(value):
    if value is None:
        return None
    result = datetime.fromisoformat(value)
    if result.tzinfo is None:
        raise ValueError("Use an ISO timestamp with a UTC offset")
    return result.astimezone(UTC)


async def analyze_range(coordinator, request, fit=False):
    """Use the coordinator's configured outdoor source for charts and manual fits."""
    return await coordinator.async_analyze(
        _timestamp(request.get("start_iso")),
        _timestamp(request.get("end_iso")),
        fit=request if fit else None,
        subperiods=request.get("subperiods"),
        force_refresh=request.get("force_refresh", False),
        days=request.get("days"),
        include_decay=request.get("include_decay", True),
    )


def _config(coordinator, entries, admin):
    config = coordinator.config
    personal = config if admin else {}
    return {
        **config,
        **volume_info(config),
        "entry_id": coordinator.entry.entry_id,
        "entries": [
            {"entry_id": key, "name": item.config["name"]} for key, item in entries.items()
        ],
        "activities": list(ACTIVITY_MET),
        "can_save": admin,
        "occupants": [normalize_occupant(p) for p in personal.get("occupants", DEFAULT_OCCUPANTS)],
        "schedule": personal.get("schedule", DEFAULT_SCHEDULE),
        "interpolate_age": personal.get("interpolate_age", False),
    }


async def _schedule(coordinator, msg):
    inputs = {key: msg[key] for key in ("occupants", "schedule")}
    inputs["interpolate_age"] = msg.get("interpolate_age", False)
    result = await coordinator.hass.async_add_executor_job(partial(calculate_schedule, **inputs))
    save = msg.get("save", False)
    if save:
        inputs["occupants"] = [normalize_occupant(p) for p in inputs["occupants"]]
        bounds = await coordinator.async_set_production(result["daily_co2_liters"], **inputs)
        result.update(bounds)
    return {**result, "saved": save}


async def handle_command(hass, connection, msg):
    """Route an already validated message and send exactly one reply."""
    user = connection.user
    loaded = hass.data[DOMAIN]["entries"]
    entries = {
        key: c
        for key, c in loaded.items()
        if user.is_admin
        or all(
            user.permissions.check_entity(entity_id, POLICY_READ)
            for entity_id in source_ids(c.config)
        )
    }
    key = msg.get("entry_id", next(iter(entries), None))
    if key not in entries:
        code = (
            "unauthorized"
            if key in loaded or (not entries and loaded and key is None)
            else "not_found"
        )
        connection.send_error(msg["id"], code, "No accessible building found")
        return
    coordinator = entries[key]
    if msg.get("save") and not user.is_admin:
        connection.send_error(
            msg["id"], "unauthorized", "Administrator access is required to save a schedule"
        )
        return
    try:
        match msg["type"].split("/")[-1]:
            case "get_config":
                result = _config(coordinator, entries, user.is_admin)
            case "get_series":
                result = await analyze_range(coordinator, msg)
            case "fit_decay":
                result = await analyze_range(coordinator, msg, fit=True)
            case "calculate_schedule":
                result = await _schedule(coordinator, msg)
            case _:
                raise ValueError("Unknown command")
    except (ValueError, OverflowError) as exc:
        connection.send_error(msg["id"], "invalid_input", str(exc))
        return
    connection.send_result(msg["id"], result)


def register_commands(hass):
    """Use HA's schema and async dispatch decorators for all four commands."""
    periods = vol.All(
        [{vol.Required("start_ms"): int, vol.Required("end_ms"): int}], vol.Length(max=400)
    )
    schemas = {
        "get_config": {},
        "get_series": {
            vol.Optional("start_iso"): str,
            vol.Optional("end_iso"): str,
            vol.Optional("subperiods"): periods,
            vol.Optional("days"): periods,
            vol.Optional("include_decay", default=True): bool,
            vol.Optional("force_refresh", default=False): bool,
        },
        "fit_decay": FIT_FIELDS,
        "calculate_schedule": {
            vol.Required("occupants"): vol.All(
                [
                    {
                        vol.Optional("gender"): vol.In(PROFILES),
                        vol.Optional("profile"): vol.In(PROFILES),
                        vol.Required("age"): vol.Any(int, float),
                    }
                ],
                vol.Length(min=1),
            ),
            vol.Required("schedule"): vol.All(
                [
                    {
                        vol.Required("start"): str,
                        vol.Required("person_activities"): [str],
                    }
                ],
                vol.Length(min=1, max=1440),
            ),
            vol.Optional("interpolate_age", default=False): bool,
            vol.Optional("save", default=False): bool,
        },
    }
    for name, fields in schemas.items():
        schema = {vol.Required("type"): f"{DOMAIN}/{name}", **ENTRY, **fields}
        handler = websocket_api.websocket_command(schema)(
            websocket_api.async_response(handle_command)
        )
        websocket_api.async_register_command(hass, handler)
