"""Read Recorder history and, only when selected, hourly outdoor estimates."""

import asyncio
import logging
from bisect import bisect_right
from collections import deque
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from math import inf, isfinite
from time import monotonic

from homeassistant.components.recorder import get_instance, history, statistics
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util.unit_conversion import SpeedConverter, TemperatureConverter

from .analysis import analyze
from .co2_production import scaled_production_bounds
from .const import DOMAIN, GATES, PRODUCTION_MAX, PRODUCTION_MIN, settings, source_ids
from .open_meteo import async_fetch

_LOGGER = logging.getLogger(__name__)

_UPDATE_INTERVAL = timedelta(minutes=15)
_HOUR_MS = 3600000
# The scheduled analysis answers requests for its own window until the next one is due.
_LIVE_TTL = _UPDATE_INTERVAL.total_seconds()
_LIVE_TOLERANCE_MS = round(_LIVE_TTL * 1000)
_RESULT_TOLERANCE_MS = 60000
_RESULT_TTL = 300
_MAX_RESULTS = 8
_SNAPSHOT_TTL = 600
_MAX_SNAPSHOTS = 3  # In addition to the scheduled one.
# Recorder commits in batches, so the latest seconds may still be missing from a query.
_COMMIT_LAG_MS = 10000
# Longer charts show daily means, for which hourly statistics suffice.
_HOURLY_FROM = timedelta(days=14)


def _ms(moment):
    return round(moment.timestamp() * 1000)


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


def _converters(config):
    converters = {
        config.get("wind_speed_entity"): (SpeedConverter, "m/s"),
        config.get("indoor_temp_entity"): (TemperatureConverter, "°C"),
        config.get("outdoor_temp_entity"): (TemperatureConverter, "°C"),
    }
    converters.pop(None, None)
    return converters


def _read_units(hass, config):
    """Look up current units on the event loop, so history can omit attributes."""
    states = getattr(hass, "states", None)
    units = {}
    for entity_id in _converters(config):
        state = states.get(entity_id) if states else None
        units[entity_id] = state.attributes.get("unit_of_measurement") if state else None
    return units


def _parse_state(item):
    """Return (state, epoch seconds, unit) from a State or a minimal/compressed dict."""
    if not isinstance(item, dict):
        unit = (getattr(item, "attributes", None) or {}).get("unit_of_measurement")
        return item.state, item.last_changed.timestamp(), unit
    value = item["state"] if "state" in item else item.get("s")
    # Compressed states omit "lc" when it equals "lu".
    changed = (
        item.get("last_changed") or item.get("lc") or item.get("last_updated") or item.get("lu")
    )
    if isinstance(changed, str):
        changed = datetime.fromisoformat(changed)
    if isinstance(changed, datetime):
        changed = changed.timestamp()
    unit = (item.get("attributes") or item.get("a") or {}).get("unit_of_measurement")
    return value, changed, unit


def _read_statistics(hass, start, query_end, ids):
    return statistics.statistics_during_period(
        hass,
        start.replace(minute=0, second=0, microsecond=0),
        query_end,
        ids,
        "hour",
        {"temperature": "°C", "speed": "m/s"},
        {"mean"},
    )


def _read_history(hass, config, start, end, units=None, hourly=False):
    """Run on Recorder's database executor. Never bridge recorded outages.

    Return the series by entity and the epoch milliseconds from which all of them
    are at full resolution, or infinity if any consists of hourly means only.
    With hourly set, read raw history only for entities without statistics.
    """
    units = units or {}
    ids = source_ids(config)
    gates = {r[k] for r in config["rooms"] for k in GATES if r.get(k)}
    converters = _converters(config)
    # Recorder uses exclusive end times, while a chart selection includes
    # the point under both handles. Clip the result at wire precision.
    query_end = end + timedelta(milliseconds=1)
    rows = {}
    summarized = set()
    if hourly and ids - gates:
        rows = _read_statistics(hass, start, query_end, ids - gates)
        summarized = {
            key
            for key in ids - gates
            if any(row.get("mean") is not None for row in rows.get(key, []))
        }
    raw = {}
    if detailed := ids - summarized:
        raw = history.get_significant_states(
            hass,
            start,
            query_end,
            entity_ids=sorted(detailed),
            include_start_time_state=True,
            significant_changes_only=False,
            minimal_response=True,
            # Plain timestamps avoid formatting and parsing every row as ISO text.
            compressed_state_format=True,
            # Join attributes only if a unit could not be determined beforehand.
            no_attributes=all(units.get(key) for key in detailed & converters.keys()),
        )
    start_ts, end_ts = start.timestamp(), end.timestamp()
    start_ms, end_ms = _ms(start), _ms(end)
    series = {}

    # Normalize at millisecond resolution to match frontend selections.
    def elapsed(ts):
        return (round(ts * 1000) - start_ms) / _HOUR_MS

    for key in ids:
        points = {}
        unit = units.get(key)
        converter = converters.get(key)
        for item in raw.get(key, []) if key in detailed else ():
            value, ts, own_unit = _parse_state(item)
            # Minimal responses carry attributes on the first state only.
            unit = own_unit or unit
            ts = round(ts * 1000)
            if ts > end_ms:
                continue
            if key not in gates:
                value = _numeric(value, unit, converter)
                if value is not None and converter is None and value <= 0:
                    value = None
            points[max(0, ts - start_ms) / _HOUR_MS] = value
        series[key] = sorted(points.items())
    # Long-term hourly means fill only history predating the first raw state.
    # Never overwrite higher-resolution events or infer binary states from means.
    missing = summarized
    if not hourly:
        missing = {key for key in ids - gates if not series[key] or series[key][0][0] > 0}
        if missing:
            rows = _read_statistics(hass, start, query_end, missing)
    detailed_from = start_ms
    for key in missing:
        limit = series[key][0][0] if series[key] else inf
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
        if prior:
            series[key] = sorted(prior.items()) + series[key]
            first_raw = start_ms + round(limit * _HOUR_MS) if isfinite(limit) else inf
            detailed_from = max(detailed_from, first_raw)
    return series, detailed_from


@dataclass(slots=True)
class _Snapshot:
    """Events behind one analysis, usable for any fit they fully cover."""

    start_ms: int
    end_ms: int
    detailed_from: float
    events: dict
    model_points: list
    expires: float

    def covers(self, start_ms, end_ms):
        # Hourly means would make a fit differ from one based on Recorder states.
        return (
            monotonic() < self.expires
            and max(self.start_ms, self.detailed_from) <= start_ms
            and end_ms <= self.end_ms
        )

    def select(self, start_ms, end_ms):
        """Reproduce a Recorder query, including the state already active at the start."""
        offset, length = start_ms - self.start_ms, end_ms - start_ms

        # Whole milliseconds avoid rounding differences when moving the origin.
        def position(point):
            return round(point[0] * _HOUR_MS) - offset

        events = {}
        for key, points in self.events.items():
            first = max(0, bisect_right(points, 0, key=position) - 1)
            last = bisect_right(points, length, key=position)
            events[key] = [
                (max(0, position(point)) / _HOUR_MS, point[1]) for point in points[first:last]
            ]
        first_hour = start_ms - start_ms % _HOUR_MS
        return events, [p for p in self.model_points if first_hour <= p[0] <= end_ms]


@dataclass(slots=True)
class _Result:
    """One completed chart analysis."""

    start_ms: int
    end_ms: int
    subperiods: list | None
    data: dict
    expires: float

    def answer(self, start_ms, end_ms, subperiods, tolerance):
        """Return the data if it is recent and represents the requested interval."""
        if (
            monotonic() >= self.expires
            or abs(start_ms - self.start_ms) > tolerance
            or abs(end_ms - self.end_ms) > tolerance
            or (subperiods is None) != (self.subperiods is None)
        ):
            return None
        if subperiods is None or subperiods == self.subperiods:
            return self.data
        # The first and last day move along with a live interval.
        if len(subperiods) != len(self.subperiods) or any(
            not start_ms <= new["start_ms"] < new["end_ms"] <= end_ms
            or any(abs(new[key] - old[key]) > tolerance for key in ("start_ms", "end_ms"))
            for new, old in zip(subperiods, self.subperiods, strict=True)
        ):
            return None
        # Clients look up baselines by the exact boundaries they sent.
        baselines = zip(self.data["subperiod_baselines"], subperiods, strict=True)
        return {**self.data, "subperiod_baselines": [{**old, **new} for old, new in baselines]}


@dataclass(slots=True)
class _Cache:
    """Everything derived since one scheduled update. Replaced as a whole.

    Requests keep a reference to the cache they started with, so a slow query
    cannot add outdated results after a refresh.
    """

    config: dict
    live: _Result
    live_snapshot: _Snapshot
    results: deque = field(default_factory=lambda: deque(maxlen=_MAX_RESULTS))
    snapshots: deque = field(default_factory=lambda: deque(maxlen=_MAX_SNAPSHOTS))

    def find_live(self, start_ms, end_ms, subperiods):
        return self.live.answer(start_ms, end_ms, subperiods, _LIVE_TOLERANCE_MS)

    def find_result(self, start_ms, end_ms, subperiods):
        if data := self.find_live(start_ms, end_ms, subperiods):
            return data
        for result in reversed(self.results):
            if data := result.answer(start_ms, end_ms, subperiods, _RESULT_TOLERANCE_MS):
                return data
        return None

    def add_result(self, result):
        # An explicit refresh of the live interval must not be followed by older data.
        if self.find_live(result.start_ms, result.end_ms, result.subperiods):
            result.expires = monotonic() + _LIVE_TTL
            self.live = result
        else:
            self.results.append(result)

    def find_snapshot(self, start_ms, end_ms):
        candidates = (*reversed(self.snapshots), self.live_snapshot)
        return next((s for s in candidates if s.covers(start_ms, end_ms)), None)

    def add_snapshot(self, snapshot):
        # Concurrent fits of several rooms read the same interval. Keep it once.
        if snapshot.detailed_from < snapshot.end_ms and not any(
            s.covers(snapshot.start_ms, snapshot.end_ms) for s in self.snapshots
        ):
            self.snapshots.append(snapshot)


class AnalysisCoordinator(DataUpdateCoordinator):
    """Shared per-entry analysis for all entities, actions and WebSockets."""

    def __init__(self, hass, entry):
        super().__init__(
            hass, _LOGGER, name=DOMAIN, config_entry=entry, update_interval=_UPDATE_INTERVAL
        )
        self.entry = entry
        self._cache = None

    @property
    def config(self):
        return settings(self.entry)

    async def async_refresh(self):
        """Discard cached analyses before an explicit refresh or a settings change."""
        self._cache = None
        await super().async_refresh()

    async def _async_read(self, config, start, end, hourly=False):
        """Query Recorder and, only when selected, Open-Meteo at the same time."""
        queried_ms = _ms(datetime.now(UTC))
        reads = [
            get_instance(self.hass).async_add_executor_job(
                _read_history,
                self.hass,
                config,
                start,
                end,
                _read_units(self.hass, config),
                hourly,
            )
        ]
        if config["outdoor_co2_mode"] == "open_meteo":
            # Include the hour already in progress at the left selection handle.
            first_hour = start.replace(minute=0, second=0, microsecond=0)
            reads.append(async_fetch(self.hass, _ms(first_hour), _ms(end)))
        (events, detailed_from), *model = await asyncio.gather(*reads)
        return _Snapshot(
            start_ms=_ms(start),
            end_ms=min(_ms(end), queried_ms - _COMMIT_LAG_MS),
            detailed_from=detailed_from,
            events=events,
            model_points=model[0] if model else [],
            expires=monotonic() + _SNAPSHOT_TTL,
        )

    async def _async_series(self, config, start, end, subperiods=None, hourly=False):
        snapshot = await self._async_read(config, start, end, hourly)
        data = await self.hass.async_add_executor_job(
            analyze,
            config,
            snapshot.events,
            start,
            end,
            None,
            subperiods,
            snapshot.model_points,
        )
        data["entry_id"] = self.entry.entry_id
        result = _Result(_ms(start), _ms(end), subperiods, data, monotonic() + _RESULT_TTL)
        return result, snapshot

    async def _async_fit(self, config, cache, start, end, fit):
        start_ms, end_ms = _ms(start), _ms(end)
        snapshot = cache.find_snapshot(start_ms, end_ms) if cache else None
        if snapshot is None:
            snapshot = await self._async_read(config, start, end)
            if cache:
                cache.add_snapshot(snapshot)

        def fit_selection():
            events, model_points = snapshot.select(start_ms, end_ms)
            return analyze(config, events, start, end, fit, None, model_points)

        return await self.hass.async_add_executor_job(fit_selection)

    async def async_analyze(
        self, start=None, end=None, fit=None, subperiods=None, force_refresh=False
    ):
        """Answer a chart or fit request, from memory if recent data covers it."""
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
        # Caching starts with the first scheduled analysis and ends if settings change.
        cache = self._cache
        if cache and cache.config != config:
            cache = None
        if fit is not None:
            return await self._async_fit(config, cache, start, end, fit)
        hourly = end - start >= _HOURLY_FROM
        if cache:
            window = _ms(start), _ms(end), subperiods
            if not force_refresh and (data := cache.find_result(*window)):
                return data
            # Refreshing the scheduled window must not reduce its resolution.
            hourly = hourly and not cache.find_live(*window)
        result, snapshot = await self._async_series(config, start, end, subperiods, hourly)
        if cache:
            cache.add_result(result)
            cache.add_snapshot(snapshot)
        return result.data

    async def _async_update_data(self):
        # Entities keep using raw states for any averaging period.
        config = self.config
        end = datetime.now(UTC)
        start = end - timedelta(days=config["averaging_days"])
        try:
            result, snapshot = await self._async_series(config, start, end)
        except (ValueError, OverflowError) as exc:
            raise UpdateFailed(str(exc)) from exc
        result.expires = snapshot.expires = monotonic() + _LIVE_TTL
        self._cache = _Cache(config, result, snapshot)
        return result.data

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
