"""Read Recorder history and, only when selected, hourly outdoor estimates."""

import asyncio
import logging
from bisect import bisect_right
from collections import deque
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from functools import partial
from math import ceil, floor, inf, isfinite
from time import monotonic

from homeassistant.components.recorder import get_instance, history, statistics
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util.unit_conversion import SpeedConverter, TemperatureConverter
from sqlalchemy.exc import SQLAlchemyError

from .analysis import Calendar, analyze
from .co2_production import scaled_production_bounds
from .const import DOMAIN, GATES, PRODUCTION_MAX, PRODUCTION_MIN, settings, source_ids
from .open_meteo import async_fetch
from .repairs import check_sources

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


def _numeric(value, unit=None, converter=None, *, positive=False):
    try:
        number = float(value)
        if converter and unit:
            cls, target = converter
            if unit not in cls.VALID_UNITS:
                return None
            number = cls.convert(number, unit, target)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if isfinite(number) and (not positive or number > 0) else None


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


def _read_statistics(hass, start, query_end, ids, period="hour"):
    return statistics.statistics_during_period(
        hass,
        start.replace(minute=0, second=0, microsecond=0) if period == "hour" else start,
        query_end,
        ids,
        period,
        {"temperature": "°C", "speed": "m/s"},
        {"mean"},
    )


def _timestamp(stamp):
    return stamp.timestamp() if isinstance(stamp, datetime) else stamp


def _temperature_statistics(hass, start, end, ids):
    """Only replace complete five-minute intervals. Unrecorded buckets remain gaps."""
    if not ids:
        return {}
    left = datetime.fromtimestamp(ceil(start.timestamp() / 300) * 300, UTC)
    right = datetime.fromtimestamp(floor(end.timestamp() / 300) * 300, UTC)
    if left >= right:
        return {}
    result = {}
    left_ts, right_ts = left.timestamp(), right.timestamp()
    rows = _read_statistics(hass, left, right, ids, "5minute")
    for key in ids:
        means = {}
        for row in rows.get(key, []):
            stamp = _timestamp(row["start"])
            if left_ts <= stamp and stamp + 300 <= right_ts:
                means[stamp] = _numeric(row.get("mean"))
                means.setdefault(stamp + 300, None)
        if any(value is not None for value in means.values()):
            result[key] = means
    return result


def _read_history(
    hass, config, start, end, units=None, hourly=False, include_decay=True, fit_only=False
):
    """Read history off the event loop and report where full-resolution fits are safe."""
    units = units or {}
    ids = source_ids(config)
    gates = {r[k] for r in config["rooms"] for k in GATES if r.get(k)}
    temperatures = ids & {config.get("indoor_temp_entity"), config.get("outdoor_temp_entity")}
    if not include_decay or fit_only:
        ids -= gates
    if fit_only:
        ids -= temperatures
    converters = _converters(config)
    query_end = end + timedelta(milliseconds=1)
    start_ts, end_ts = start.timestamp(), end.timestamp()
    start_ms = _ms(start)
    rows = {}
    summarized = set()
    if hourly and ids - gates:
        rows = _read_statistics(hass, start, query_end, ids - gates)
        summarized = {
            key
            for key in ids - gates
            if any(
                row.get("mean") is not None and _timestamp(row["start"]) < end_ts
                for row in rows.get(key, [])
            )
        }
    detailed = ids - summarized
    means = _temperature_statistics(hass, start, end, detailed & temperatures)
    values = {key: {} for key in ids}

    def elapsed(ts):
        return (round(ts * 1000) - start_ms) / _HOUR_MS

    def read_raw(keys, left, right):
        if not keys or left >= right:
            return
        raw = history.get_significant_states(
            hass,
            left,
            right,
            entity_ids=sorted(keys),
            include_start_time_state=True,
            significant_changes_only=False,
            minimal_response=True,
            compressed_state_format=True,
            no_attributes=all(units.get(key) for key in keys & converters.keys()),
        )
        # Raw fits include the rounded endpoint. A partial left edge stops before the mean.
        left_ms = _ms(left)
        right_ms = _ms(end) + 1 if right == query_end else _ms(right)
        for key in keys:
            points = values[key]
            unit = units.get(key)
            converter = converters.get(key)
            for item in raw.get(key, []):
                value, ts, own_unit = _parse_state(item)
                unit = own_unit or unit
                ts = round(ts * 1000)
                if ts >= right_ms:
                    continue
                if key not in gates:
                    value = _numeric(value, unit, converter, positive=converter is None)
                points[(max(left_ms, ts) - start_ms) / _HOUR_MS] = value

    read_raw(detailed - means.keys(), start, query_end)
    # Group shared boundaries. Recorder's carried state belongs at the partial
    # interval's left edge, never at the start of the full chart.
    edges = {}
    for key, buckets in means.items():
        first, stop = min(buckets), max(buckets)
        edges.setdefault((start, datetime.fromtimestamp(first, UTC)), set()).add(key)
        if stop < end_ts:
            edges.setdefault((datetime.fromtimestamp(stop, UTC), query_end), set()).add(key)
        values[key].update({elapsed(t): v for t, v in buckets.items() if t < end_ts})
    for (left, right), keys in edges.items():
        read_raw(keys, left, right)
    series = {key: sorted(points.items()) for key, points in values.items()}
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
            ts = _timestamp(row["start"])
            if ts >= end_ts or ts + 3600 <= start_ts:
                continue
            t = elapsed(max(ts, start_ts))
            if t < limit:
                prior[t] = _numeric(row.get("mean"), positive=key not in converters)
                stop = elapsed(ts + 3600)
                if stop < min(limit, elapsed(end_ts)):
                    prior[stop] = None
        if prior:
            series[key] = sorted(prior.items()) + series[key]
            first_raw = start_ms + round(limit * _HOUR_MS) if isfinite(limit) else inf
            if key not in temperatures:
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
    """Cache the UTC result and the inputs needed to slice other local calendars."""

    start_ms: int
    end_ms: int
    calendar: Calendar
    data: dict
    expires: float

    def matches(self, start_ms, end_ms, tolerance):
        return (
            monotonic() < self.expires
            and abs(start_ms - self.start_ms) <= tolerance
            and abs(end_ms - self.end_ms) <= tolerance
        )


@dataclass(slots=True)
class _Cache:
    """Replace the entire generation after a successful scheduled refresh."""

    config: dict
    live: _Result
    live_snapshot: _Snapshot
    results: deque = field(default_factory=lambda: deque(maxlen=_MAX_RESULTS))
    snapshots: deque = field(default_factory=lambda: deque(maxlen=_MAX_SNAPSHOTS))

    def find_result(self, start_ms, end_ms, include_decay):
        for result in reversed(self.results):
            if result.calendar.include_decay == include_decay and result.matches(
                start_ms, end_ms, _RESULT_TOLERANCE_MS
            ):
                return result
        if self.live.matches(start_ms, end_ms, _LIVE_TOLERANCE_MS):
            return self.live
        if not include_decay:
            for result in reversed(self.results):
                if result.matches(start_ms, end_ms, _RESULT_TOLERANCE_MS):
                    return result
        return None

    def add_result(self, result):
        if result.calendar.include_decay and self.live.matches(
            result.start_ms, result.end_ms, _LIVE_TOLERANCE_MS
        ):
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
        self._reads = {}
        self.source_entities = source_ids(self.config)

    @property
    def config(self):
        return settings(self.entry)

    async def _async_read(
        self, config, start, end, hourly=False, include_decay=True, fit_only=False
    ):
        """Share identical in-flight work without letting a cancelled client cancel others."""
        key = (start, end, hourly, include_decay, fit_only)
        active = self._reads.get(key)
        if active is None or active[0] != config:
            task = self.hass.async_create_task(
                self._async_query(config, start, end, hourly, include_decay, fit_only)
            )
            self._reads[key] = config, task

            def done(completed):
                if self._reads.get(key) == (config, completed):
                    del self._reads[key]
                if not completed.cancelled():
                    completed.exception()  # All original callers may have disconnected.

            task.add_done_callback(done)
        else:
            _, task = active
        return await asyncio.shield(task)

    async def _async_query(self, config, start, end, hourly, include_decay, fit_only):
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
                include_decay,
                fit_only,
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

    async def _async_series(self, config, start, end, hourly=False, include_decay=True):
        snapshot = await self._async_read(config, start, end, hourly, include_decay)
        data, calendar = await self.hass.async_add_executor_job(
            partial(
                analyze,
                config,
                snapshot.events,
                start,
                end,
                model_points=snapshot.model_points,
                include_decay=include_decay,
                return_calendar=True,
            )
        )
        data["entry_id"] = self.entry.entry_id
        result = _Result(_ms(start), _ms(end), calendar, data, monotonic() + _RESULT_TTL)
        return result, snapshot

    async def _async_fit(self, config, cache, start, end, fit):
        start_ms, end_ms = _ms(start), _ms(end)
        snapshot = cache.find_snapshot(start_ms, end_ms) if cache else None
        if snapshot is None:
            snapshot = await self._async_read(config, start, end, fit_only=True)
            if cache:
                cache.add_snapshot(snapshot)

        def fit_selection():
            events, model_points = snapshot.select(start_ms, end_ms)
            return analyze(config, events, start, end, fit, None, model_points)

        return await self.hass.async_add_executor_job(fit_selection)

    async def async_analyze(
        self,
        start=None,
        end=None,
        fit=None,
        subperiods=None,
        force_refresh=False,
        days=None,
        include_decay=True,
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
        left, right = _ms(start), _ms(end)
        if left >= right:
            raise ValueError("Selection must span at least one millisecond")
        if subperiods and any(not left <= p["start_ms"] < p["end_ms"] <= right for p in subperiods):
            raise ValueError("Subperiods must lie within the requested interval")
        if days and any(p["start_ms"] >= p["end_ms"] for p in days):
            raise ValueError("Each day must have positive duration")
        result = (
            cache.find_result(left, right, include_decay) if cache and not force_refresh else None
        )
        if result is None:
            live = cache and cache.live.matches(left, right, _LIVE_TOLERANCE_MS)
            hourly = end - start >= _HOURLY_FROM and not live
            result, snapshot = await self._async_series(config, start, end, hourly, include_decay)
            if cache:
                cache.add_result(result)
                cache.add_snapshot(snapshot)
        project = partial(result.calendar.project, result.data, days, subperiods, include_decay)
        if days and sum(map(len, result.calendar.gates.values())) > 1000:
            return await self.hass.async_add_executor_job(project)
        return project()

    async def _async_update_data(self):
        # Entities keep using raw states for any averaging period.
        try:
            config = self.config
            if self.hass.is_running:
                check_sources(self.hass, self.entry, config)
            end = datetime.now(UTC)
            start = end - timedelta(days=config["averaging_days"])
            result, snapshot = await self._async_series(config, start, end)
        except (
            SQLAlchemyError,
            KeyError,
            RuntimeError,
            TimeoutError,
            OSError,
            ValueError,
            OverflowError,
        ) as exc:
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
