"""Shared settings for CO2 ACH Monitor."""

DOMAIN = "co2_ach_monitor"
STATIC_PATH = "/co2_ach_monitor_static"
PANEL_PATH = "co2-ach-monitor"
# HA history palette, in the order used by the sidebar and card.
COLORS = ("#4269D0", "#D06800", "#009F82", "#A463F2", "#C99000", "#E43872")
OUTDOOR_CO2_MODES = ("fallback", "sensor", "open_meteo")

DEFAULTS = {
    "building_volume_m3": None,
    "outdoor_co2_mode": "fallback",
    "baseline_ppm": 420.0,
    "daily_co2_liters": 1000.0,
    "daily_co2_low_liters": 700.0,
    "daily_co2_high_liters": 1300.0,
    "averaging_days": 7,
    "design_delta_t_k": 23.0,
    "ppm_uncertainty": 100.0,
    "min_duration_hours": 2.0,
    "min_drop_ppm": 120.0,
    "min_r2": 0.90,
}
SOURCES = {
    "outdoor_co2_entity": "carbon_dioxide",
    "wind_speed_entity": "wind_speed",
    "indoor_temp_entity": "temperature",
    "outdoor_temp_entity": "temperature",
}
GATES = ("occupancy_entity", "window_entity")
PRODUCTION_MIN = 100
PRODUCTION_MAX = 5000


def settings(entry):
    """Options include explicit nulls for cleared optional inputs."""
    saved = {**entry.data, **entry.options}
    config = {**DEFAULTS, **dict.fromkeys(SOURCES), **saved}
    if "outdoor_co2_mode" not in saved and config["outdoor_co2_entity"]:
        config["outdoor_co2_mode"] = "sensor"
    if config["outdoor_co2_mode"] != "sensor":
        config["outdoor_co2_entity"] = None
    config["averaging_days"] = int(config["averaging_days"])
    return config


def source_ids(config):
    """Enumerate the requested local entity IDs."""
    ids = {config.get(key) for key in SOURCES}
    for room in config["rooms"]:
        ids.update(room.get(key) for key in ("co2_entity", *GATES))
    return ids - {None}
