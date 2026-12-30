"""Recorder-backed air change, concentration and heat loss sensors."""

from datetime import UTC, datetime
from math import isfinite

from homeassistant.components.sensor import RestoreSensor, SensorDeviceClass, SensorStateClass

from .entity import MonitorEntity
from .open_meteo import latest_value

PARALLEL_UPDATES = 0

# Unit, display precision, device class, path within the relevant summary.
BUILDING = {
    "decay_ach": ("1/h", 2, None, ("decay_ach",)),
    "average_ach": ("1/h", 2, None, ("average", "ach")),
    "weighted_mean_co2": (
        "ppm",
        0,
        SensorDeviceClass.CO2,
        ("average", "weighted_mean_co2_ppm"),
    ),
    "ventilation_heat_loss_coefficient": ("W/K", 2, None, ("heat_loss", "w_per_k")),
    "ventilation_heat_loss": ("W", 0, SensorDeviceClass.POWER, ("heat_loss", "watts")),
}
ROOM = {
    "room_decay_ach": ("1/h", 2, None, ("decay_ach",)),
    "room_mean_co2": ("ppm", 0, SensorDeviceClass.CO2, ("mean_co2_ppm",)),
}


async def async_setup_entry(hass, entry, async_add_entities):
    coordinator = entry.runtime_data
    entities = [MonitorSensor(coordinator, key) for key in BUILDING]
    if coordinator.config["outdoor_co2_mode"] == "open_meteo":
        entities.append(OutdoorCO2Sensor(coordinator, "outdoor_co2"))
    entities.extend(
        MonitorSensor(coordinator, key, room)
        for room in coordinator.config["rooms"]
        for key in ROOM
    )
    async_add_entities(entities)


class RestoringSensor(MonitorEntity, RestoreSensor):
    """Use the last native value only until a successful coordinator refresh."""

    _restored_value = None
    _restored_end = None
    _restored_reason = None

    @property
    def available(self):
        if self.coordinator.data is None and self._restored_value is not None:
            return True
        return super().available

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        if self.coordinator.data is not None:
            return
        stored = await self.async_get_last_sensor_data()
        if (
            stored
            and isinstance(stored.native_value, (int, float))
            and not isinstance(stored.native_value, bool)
            and isfinite(stored.native_value)
        ):
            self._restored_value = stored.native_value
        if self._attr_translation_key in ("decay_ach", "room_decay_ach"):
            state = await self.async_get_last_state()
            if state:
                self._restored_end = state.attributes.get("last_decay_end")
                self._restored_reason = state.attributes.get("last_skip_reason")


class OutdoorCO2Sensor(RestoringSensor):
    """Expose the latest model reading independently of the interval baseline."""

    _attr_device_class = SensorDeviceClass.CO2
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_native_unit_of_measurement = "ppm"
    _attr_suggested_display_precision = 0
    _attr_attribution = "Air quality data by Open-Meteo.com (Copernicus CAMS)"

    @property
    def native_value(self):
        data = self.coordinator.data
        return self._restored_value if data is None else latest_value(data["outdoor_co2"])

    @property
    def extra_state_attributes(self):
        return {
            "source": "open_meteo",
            "model": "Copernicus CAMS via Open-Meteo",
        }


class MonitorSensor(RestoringSensor):
    """Provide a scalar measurement and bounded diagnostic attributes."""

    _attr_state_class = SensorStateClass.MEASUREMENT

    def __init__(self, coordinator, key, room=None):
        super().__init__(coordinator, key, room)
        self.room = room
        self.key = key
        unit, precision, device_class, self.path = (ROOM if room else BUILDING)[key]
        self._attr_native_unit_of_measurement = unit
        self._attr_suggested_display_precision = precision
        self._attr_device_class = device_class

    @property
    def summary(self):
        data = self.coordinator.data
        if self.room and data is not None:
            return next((room for room in data["rooms"] if room["id"] == self.room["id"]), None)
        return data

    @property
    def native_value(self):
        value = self.summary
        if value is None:
            return self._restored_value if self.coordinator.data is None else None
        for part in self.path:
            value = value[part]
        return value

    @property
    def extra_state_attributes(self):
        data = self.coordinator.data
        if data is None:
            if self.path[0] == "decay_ach":
                return {
                    "last_decay_end": self._restored_end,
                    "last_skip_reason": self._restored_reason,
                }
            return {}
        attributes = {
            key: data[key]
            for key in (
                "baseline_ppm",
                "baseline_source",
                "outdoor_coverage_pct",
                "building_volume_m3",
                "room_volume_total_m3",
                "effective_volume_m3",
                "partial_coverage_warning",
            )
        }
        attributes["averaging_days"] = self.coordinator.config["averaging_days"]
        if self.room:
            attributes.update(room_id=self.room["id"], volume_m3=self.room["volume_m3"])
        else:
            attributes["total_volume_m3"] = data["total_volume_m3"]
        if self.path[0] == "decay_ach":
            summary = self.summary or {}
            windows = summary.get("windows", [])
            latest = {k: v for k, v in windows[-1].items() if k != "room_fits"} if windows else None
            attributes.update(
                window_count=len(windows),
                latest_window=latest,
                last_decay_end=datetime.fromtimestamp(latest["end_ms"] / 1000, UTC).isoformat()
                if latest
                else None,
                last_skip_reason=summary.get("last_skip_reason"),
            )
        elif self.path[0] == "average":
            attributes.update(data["average"])
            attributes["daily_co2_liters"] = self.coordinator.config["daily_co2_liters"]
            if self.key == "average_ach":
                attributes.update(
                    outdoor_co2_mode=data["outdoor_co2_mode"],
                    indoor_floor_ppm=data["indoor_floor_ppm"],
                    baseline_offset_warning=data["baseline_offset_warning"],
                )
        elif self.path[0] == "heat_loss":
            attributes.update(data["heat_loss"])
        return attributes
