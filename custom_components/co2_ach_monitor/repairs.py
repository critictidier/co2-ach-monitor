"""Actionable source checks for loaded buildings."""

import inspect

from homeassistant.helpers import issue_registry as ir
from homeassistant.util.unit_conversion import SpeedConverter, TemperatureConverter

from .const import DOMAIN, GATES, source_ids


def source_health(hass, config):
    """Report health by role without including readings or entity names."""
    gates = {room.get(k) for room in config["rooms"] for k in GATES}
    temps = {config.get(key) for key in ("indoor_temp_entity", "outdoor_temp_entity")}
    for key in sorted(source_ids(config)):
        if key in gates:
            role, units = "gate", None
        elif key in temps:
            role, units = "temperature", TemperatureConverter.VALID_UNITS
        elif key == config.get("wind_speed_entity"):
            role, units = "wind_speed", SpeedConverter.VALID_UNITS
        else:
            role, units = "co2", {"ppm"}
        state = hass.states.get(key)
        if state is None:
            health = "missing_source"
        elif state.state in ("unavailable", "unknown"):
            health = "unavailable"
        else:
            unit = state.attributes.get("unit_of_measurement")
            if role == "co2" and isinstance(unit, str):
                unit = unit.strip().casefold()
            invalid = units and unit and (not isinstance(unit, str) or unit not in units)
            health = "unsupported_unit" if invalid else "ok"
        yield key, role, health


def check_sources(hass, entry, config):
    """Reconcile entry-scoped issues after startup, including deleted gates."""
    # Older registries scope issues only by domain and issue ID.
    scope = {}
    if "config_entry_id" in inspect.signature(ir.async_create_issue).parameters:
        scope["config_entry_id"] = entry.entry_id
    for entity_id, _role, health in source_health(hass, config):
        issue_id = f"{entry.entry_id}_source_{entity_id}"
        if health in ("missing_source", "unsupported_unit"):
            ir.async_create_issue(
                hass,
                DOMAIN,
                issue_id,
                is_fixable=False,
                severity=ir.IssueSeverity.WARNING,
                translation_key=health,
                translation_placeholders={"entity_id": entity_id},
                **scope,
            )
        else:
            ir.async_delete_issue(hass, DOMAIN, issue_id)


def clear_issues(hass, entry, entities):
    """Retire warnings for sources removed by reconfiguration."""
    for entity_id in entities:
        ir.async_delete_issue(hass, DOMAIN, f"{entry.entry_id}_source_{entity_id}")
