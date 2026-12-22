"""Read Recorder history and, only when selected, hourly outdoor estimates."""

import logging
from datetime import UTC, datetime, timedelta
from math import isfinite

from homeassistant.components.recorder import get_instance, history, statistics
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util.unit_conversion import SpeedConverter, TemperatureConverter

from .analysis import analyze
from .co2_production import scaled_production_bounds
from .const import DOMAIN, GATES, PRODUCTION_MAX, PRODUCTION_MIN, settings, source_ids
from .open_meteo import async_fetch

_LOGGER = logging.getLogger(__name__)


def _numeric(value, unit=None, converter=None):
    try:
        number = float(value)
        if converter and unit:
            cls, target = converter
            if unit not in cls.VALID_UNITS:
                return None
            number = cls.convert(number, unit, target)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if isfinite(number) else None


def _read_history(hass, config, start, end):
    """Run on Recorder's database executor. Never bridge recorded outages."""
    ids = source_ids(config)
    gates = {r[k] for r in config["rooms"] for k in GATES if r.get(k)}
    converters = {
        config.get("wind_speed_entity"): (SpeedConverter, "m/s"),
        config.get("indoor_temp_entity"): (TemperatureConverter, "°C"),
        config.get("outdoor_temp_entity"): (TemperatureConverter, "°C"),
    }
    # Recorder uses exclusive end times, while a chart selection includes
    # the point under both handles. Clip the result at wire precision.
    query_end = end + timedelta(milliseconds=1)
    raw = history.get_significant_states(
        hass,
        start,
        query_end,
        entity_ids=sorted(ids),
        include_start_time_state=True,
        significant_changes_only=False,
    )
    start_ts, end_ts = start.timestamp(), end.timestamp()
    series = {}

    # Normalize at millisecond resolution to match frontend selections.
    def elapsed(ts):
        return (round(ts * 1000) - round(start_ts * 1000)) / 3600000

    for key in ids:
        points = {}
        for state in raw.get(key, []):
            ts = max(start_ts, state.last_changed.timestamp())
            if round(ts * 1000) > round(end_ts * 1000):
                continue
            if key in gates:
                value = state.state
            else:
                value = _numeric(
                    state.state, state.attributes.get("unit_of_measurement"), converters.get(key)
                )
                if value is not None and key not in converters and value <= 0:
                    value = None
            points[elapsed(ts)] = value
        series[key] = sorted(points.items())
    # Long-term hourly means fill only history predating the first raw state.
    # Never overwrite higher-resolution events or infer binary states from means.
    missing = {key for key in ids - gates if not series[key] or series[key][0][0] > 0}
    if missing:
        rows = statistics.statistics_during_period(
            hass,
            start.replace(minute=0, second=0, microsecond=0),
            query_end,
            missing,
            "hour",
            {"temperature": "°C", "speed": "m/s"},
            {"mean"},
        )
        for key in missing:
            limit = series[key][0][0] if series[key] else float("inf")
            prior = {}
            for row in rows.get(key, []):
                ts = row["start"]
                if isinstance(ts, datetime):
                    ts = ts.timestamp()
                if ts > end_ts or ts + 3600 <= start_ts:
                    continue
                t = elapsed(max(ts, start_ts))
                if t < limit:
                    prior[t] = _numeric(row.get("mean"))
                    stop = elapsed(ts + 3600)
                    if stop < min(limit, elapsed(end_ts)):
                        prior[stop] = None
            series[key] = sorted(prior.items()) + series[key]
    return series


class AnalysisCoordinator(DataUpdateCoordinator):
    """Shared per-entry analysis for all entities, actions and WebSockets."""

    def __init__(self, hass, entry):
        super().__init__(
            hass, _LOGGER, name=DOMAIN, config_entry=entry, update_interval=timedelta(minutes=15)
        )
        self.entry = entry

    @property
    def config(self):
        return settings(self.entry)

    async def async_analyze(self, start=None, end=None, fit=None, subperiods=None):
        config = self.config
        end = end or datetime.now(UTC)
        start = start or end - timedelta(days=config["averaging_days"])
        if start >= end:
            raise ValueError("Start must be before end")
        if fit is not None and fit.get("room_id", "building") not in {
            "building",
            *(r["id"] for r in config["rooms"]),
        }:
            raise ValueError("Unknown room")
        events = await get_instance(self.hass).async_add_executor_job(
            _read_history, self.hass, config, start, end
        )
        model_points = ()
        if config["outdoor_co2_mode"] == "open_meteo":
            # Include the hour already in progress at the left selection handle.
            first_hour = start.replace(minute=0, second=0, microsecond=0)
            model_points = await async_fetch(
                self.hass, round(first_hour.timestamp() * 1000), round(end.timestamp() * 1000)
            )
        result = await self.hass.async_add_executor_job(
            analyze, config, events, start, end, fit, subperiods, model_points
        )
        if fit is None:
            result["entry_id"] = self.entry.entry_id
        return result

    async def _async_update_data(self):
        try:
            return await self.async_analyze()
        except (ValueError, OverflowError) as exc:
            raise UpdateFailed(str(exc)) from exc

    async def async_set_production(self, liters, **changes):
        if not PRODUCTION_MIN <= liters <= PRODUCTION_MAX:
            raise ValueError("Saved production must be between 100 and 5000 L/day")
        bounds = scaled_production_bounds(self.config, liters)
        self.hass.config_entries.async_update_entry(
            self.entry,
            options={**self.entry.options, **changes, **bounds, "daily_co2_liters": liters},
        )
        await self.async_refresh()
        return bounds
