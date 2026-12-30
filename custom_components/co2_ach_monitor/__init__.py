"""Home Assistant entry points. Pure calculation modules can be imported offline."""

import asyncio
import json
from importlib import import_module
from pathlib import Path

from .const import DOMAIN, PANEL_PATH, STATIC_PATH

PLATFORMS = ("sensor", "number")
FRONTEND = Path(__file__).parent / "frontend"
PANEL = "co2-ach-panel"
CARD = "co2-ach-card"


def _config_entry_only(config):
    """Use HA's standard YAML check when HA invokes schema validation."""
    from homeassistant.helpers import config_validation as cv

    return cv.config_entry_only_config_schema(DOMAIN)(config)


CONFIG_SCHEMA = _config_entry_only


def _load_runtime():
    """Load integration dependencies and inspect assets outside the event loop."""
    runtime = import_module(".websocket_api", __package__)
    import_module(".coordinator", __package__)
    return runtime, _frontend_urls()


def _frontend_urls():
    """Build URLs once so the last unload removes the exact module registered at setup."""
    version = json.loads((FRONTEND.parent / "manifest.json").read_text())["version"]
    return {
        name: f"{STATIC_PATH}/{version}/{name}.js"
        for name in (PANEL, CARD)
        if (FRONTEND / f"{name}.js").is_file()
    }


async def async_setup(hass, config):
    """Register process-wide endpoints once, even with multiple buildings."""
    import voluptuous as vol
    from homeassistant.components.http import StaticPathConfig
    from homeassistant.core import SupportsResponse
    from homeassistant.exceptions import ServiceValidationError
    from homeassistant.helpers.service import async_register_admin_service

    api, assets = await hass.async_add_executor_job(_load_runtime)
    entries = {}
    hass.data[DOMAIN] = {"entries": entries, "assets": assets}
    api.register_commands(hass)
    if assets:
        path = next(iter(assets.values())).rsplit("/", 1)[0]
        await hass.http.async_register_static_paths(
            [StaticPathConfig(path, str(FRONTEND), cache_headers=True)]
        )

    async def service(call):
        key = call.data.get("entry_id", next(iter(entries), None))
        if key not in entries:
            raise ServiceValidationError("No loaded building found")
        coordinator = entries[key]
        if call.service == "refresh_analysis":
            await coordinator.async_refresh()
            result = {"entry_id": key, "success": coordinator.last_update_success}
        else:
            try:
                result = await api.analyze_range(coordinator, call.data, fit=True)
            except (ValueError, OverflowError) as err:
                raise ServiceValidationError(str(err)) from err
        return result if call.return_response else None

    for name, fields in (("refresh_analysis", {}), ("analyze_decay", api.FIT_FIELDS)):
        async_register_admin_service(
            hass,
            DOMAIN,
            name,
            service,
            schema=vol.Schema({**api.ENTRY, **fields}),
            supports_response=SupportsResponse.OPTIONAL,
        )
    return True


async def async_setup_entry(hass, entry):
    """Start the coordinator, entities and shared sidebar panel."""
    from homeassistant.components import frontend, panel_custom
    from homeassistant.components.recorder import get_instance
    from homeassistant.const import EVENT_HOMEASSISTANT_STARTED
    from homeassistant.exceptions import ConfigEntryNotReady
    from homeassistant.helpers import entity_registry as er

    from .coordinator import AnalysisCoordinator

    try:
        ready = await asyncio.shield(get_instance(hass).async_db_ready)
    except (KeyError, RuntimeError, TimeoutError, OSError) as err:
        raise ConfigEntryNotReady("Recorder is not ready") from err
    if not ready:
        raise ConfigEntryNotReady("Recorder is not ready")

    coordinator = AnalysisCoordinator(hass, entry)
    if hass.is_running:
        await coordinator.async_config_entry_first_refresh()
    else:

        async def started(_event):
            nonlocal unsubscribe
            unsubscribe = None  # HA removes a one-shot listener before calling it.
            await coordinator.async_refresh()

        def cancel_pending():
            if unsubscribe is not None:
                unsubscribe()

        unsubscribe = hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STARTED, started)
        entry.async_on_unload(cancel_pending)

    entry.runtime_data = coordinator
    # Only remove obsolete entities belonging to this entry.
    registry = er.async_get(hass)
    config = coordinator.config
    room_ids = {r["id"] for r in config["rooms"]}
    prefix = f"{entry.entry_id}_room_"
    for entity in er.async_entries_for_config_entry(registry, entry.entry_id):
        obsolete_room = (
            entity.unique_id.startswith(prefix)
            and entity.unique_id[len(prefix) :].partition("_")[0] not in room_ids
        )
        obsolete_outdoor = (
            entity.unique_id == f"{entry.entry_id}_outdoor_co2"
            and config["outdoor_co2_mode"] != "open_meteo"
        )
        if obsolete_room or obsolete_outdoor:
            registry.async_remove(entity.entity_id)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    state = hass.data[DOMAIN]
    first = not state["entries"]
    state["entries"][entry.entry_id] = coordinator
    if first:
        if PANEL in state["assets"]:
            await panel_custom.async_register_panel(
                hass,
                frontend_url_path=PANEL_PATH,
                webcomponent_name=PANEL,
                sidebar_title="CO2 ACH Monitor",
                sidebar_icon="mdi:molecule-co2",
                module_url=state["assets"][PANEL],
            )
        if CARD in state["assets"]:
            frontend.add_extra_js_url(hass, state["assets"][CARD])
    return True


async def async_unload_entry(hass, entry):
    """Retain shared frontend resources until the last entry unloads."""
    from homeassistant.components import frontend

    from .repairs import clear_issues

    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    state = hass.data[DOMAIN]
    coordinator = state["entries"].pop(entry.entry_id)
    clear_issues(hass, entry, coordinator.source_entities)
    if not state["entries"]:
        if PANEL in state["assets"]:
            frontend.async_remove_panel(hass, PANEL_PATH)
        if CARD in state["assets"]:
            frontend.remove_extra_js_url(hass, state["assets"][CARD])
    return True
