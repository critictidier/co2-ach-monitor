"""Editable daily CO2 production estimate."""

from homeassistant.components.number import NumberEntity, NumberMode
from homeassistant.const import EntityCategory

from .const import PRODUCTION_MAX, PRODUCTION_MIN
from .entity import MonitorEntity

PARALLEL_UPDATES = 0


async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([DailyProduction(entry.runtime_data, "daily_co2_production")])


class DailyProduction(MonitorEntity, NumberEntity):
    """Persist edits and recalculate all measurements."""

    _attr_entity_category = EntityCategory.CONFIG
    _attr_native_min_value = PRODUCTION_MIN
    _attr_native_max_value = PRODUCTION_MAX
    _attr_native_step = 10
    _attr_native_unit_of_measurement = "L/day"
    _attr_mode = NumberMode.BOX

    @property
    def available(self):
        return True

    @property
    def native_value(self):
        return self.coordinator.config["daily_co2_liters"]

    async def async_set_native_value(self, value):
        await self.coordinator.async_set_production(value)
