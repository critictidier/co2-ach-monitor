"""Config entry diagnostics without source identifiers, raw histories or household data."""

from collections import Counter

from homeassistant.components.diagnostics import async_redact_data

from .const import DOMAIN, GATES, SOURCES
from .repairs import source_health

_REDACT = {
    "occupants",
    "schedule",
    "latitude",
    "longitude",
    "name",
    "id",
    "co2_entity",
    *GATES,
    *SOURCES,
}


async def async_get_config_entry_diagnostics(hass, entry):
    """Report source availability and fit quality without exporting sensor traces."""
    coordinator = entry.runtime_data
    data = coordinator.data or {}
    config = coordinator.config
    windows = data.get("windows", [])
    days = data.get("daily_status", [])
    state = hass.data[DOMAIN]
    latest = {k: v for k, v in windows[-1].items() if k != "room_fits"} if windows else None
    return async_redact_data(
        {
            "config": config,
            "sources": [
                {"role": role, "health": health} for _, role, health in source_health(hass, config)
            ],
            "coordinator": {
                "last_update_success": coordinator.last_update_success,
                "has_data": bool(data),
                "window_count": len(windows),
            },
            "open_meteo": {
                "enabled": config["outdoor_co2_mode"] == "open_meteo",
                "unavailable": state.get("open_meteo_unavailable", False),
                "cached_ranges": len(state.get("open_meteo", {})),
                "baseline_source": data.get("baseline_source"),
                "coverage_pct": data.get("outdoor_coverage_pct"),
            },
            "latest_window": latest,
            "daily_status": {
                "counts": dict(Counter(day["status"] for day in days)),
                "reasons": dict(Counter(day["reason"] for day in days if day["reason"])),
            },
        },
        _REDACT,
    )
