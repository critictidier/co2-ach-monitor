"""Base entity shared by the sensor and number platforms."""

from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN


class MonitorEntity(CoordinatorEntity):
    """Group measurements on a single virtual building device."""

    _attr_has_entity_name = True

    def __init__(self, coordinator, key, room=None):
        super().__init__(coordinator)
        entry_id = coordinator.entry.entry_id
        self._attr_translation_key = key
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry_id)},
            name=coordinator.config["name"],
            manufacturer="CO2 ACH Monitor",
            model="Building",
            entry_type=DeviceEntryType.SERVICE,
        )
        self._attr_unique_id = f"{entry_id}_{key}"
        if room is not None:
            self._attr_unique_id = f"{entry_id}_room_{room['id']}_{key}"
            self._attr_translation_placeholders = {"room": room["name"]}
