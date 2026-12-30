"""Opt-in hourly Copernicus CAMS outdoor CO₂ via Open-Meteo."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from math import isfinite
from time import monotonic

from aiohttp import ClientError
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)
_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
_MAX_ENTRIES = 32
_CACHE_TTL = 3600
_RETRY_AFTER = 60
_STALE_TTL = 24 * 3600


class _DayRange:
    """Share one request across simultaneous selections of the same UTC days."""

    def __init__(self):
        self.lock = asyncio.Lock()
        self.expires = self.retry_at = 0
        self.points = []


def _parse(payload):
    """Read UTC hours, discarding invalid readings without shifting timestamps."""
    hourly = payload["hourly"]
    times, values = hourly["time"], hourly["carbon_dioxide"]
    if not isinstance(times, list) or not isinstance(values, list):
        raise ValueError("Expected hourly arrays")
    points = {}
    for stamp, value in zip(times, values, strict=True):
        if not isinstance(stamp, str) or len(stamp) != 16 or stamp[10] != "T":
            continue
        if value is None or isinstance(value, bool):
            continue
        try:
            ts = datetime.fromisoformat(stamp).replace(tzinfo=UTC)
            ppm = float(value)
        except (TypeError, ValueError, OverflowError):
            continue
        if isfinite(ppm) and ppm > 0:
            points[round(ts.timestamp() * 1000)] = ppm
    return sorted(points.items())


async def async_fetch(hass, start_ms, end_ms):
    """Cache full UTC days per HA instance and return only the inclusive selection."""
    latitude, longitude = hass.config.latitude, hass.config.longitude
    if latitude is None or longitude is None or start_ms > end_ms:
        return []
    today = datetime.now(UTC).date()
    first = max(datetime.fromtimestamp(start_ms / 1000, UTC).date(), today - timedelta(days=90))
    last = min(datetime.fromtimestamp(end_ms / 1000, UTC).date(), today)
    if first > last:
        return []

    lat, lon = round(latitude, 2), round(longitude, 2)
    key = (lat, lon, first, last)
    state = hass.data[DOMAIN]
    cache = state.setdefault("open_meteo", {})
    now = monotonic()

    def select(points):
        return [(ts, ppm) for ts, ppm in points if start_ms <= ts <= end_ms]

    # A wider chart may already contain every hour needed for a manual fit.
    fresh = max(
        (
            item
            for (x, y, a, b), item in cache.items()
            if (x, y) == (lat, lon) and a <= first and last <= b and now < item.expires
        ),
        key=lambda item: item.expires,
        default=None,
    )
    if fresh is not None:
        return select(fresh.points)
    if key not in cache:
        if len(cache) >= _MAX_ENTRIES:
            del cache[next(iter(cache))]
        cache[key] = _DayRange()
    entry = cache[key]
    async with entry.lock:
        now = monotonic()
        if now < entry.expires:
            return select(entry.points)
        if now >= entry.retry_at:
            params = {
                "latitude": lat,
                "longitude": lon,
                "hourly": "carbon_dioxide",
                "timezone": "UTC",
                "start_date": first.isoformat(),
                "end_date": last.isoformat(),
            }
            try:
                session = async_get_clientsession(hass)
                async with session.get(_URL, params=params, timeout=10) as response:
                    response.raise_for_status()
                    points = _parse(await response.json())
            except (ClientError, TimeoutError, OSError, ValueError, KeyError, TypeError) as err:
                # Exception messages can include a URL with the location.
                if not state.get("open_meteo_unavailable"):
                    _LOGGER.warning("Open-Meteo outdoor CO₂ unavailable (%s)", type(err).__name__)
                state["open_meteo_unavailable"] = True
                entry.retry_at = monotonic() + _RETRY_AFTER
            else:
                if state.pop("open_meteo_unavailable", False):
                    _LOGGER.info("Open-Meteo outdoor CO₂ available again")
                entry.points = points
                entry.expires = monotonic() + _CACHE_TTL
                return select(points)

        # Never extend data lifetime on failure. Include partial overlap across midnight.
        stale = {}
        for (x, y, a, b), item in sorted(cache.items(), key=lambda pair: pair[1].expires):
            if (
                (x, y) == (lat, lon)
                and a <= last
                and first <= b
                and item.expires
                and now - (item.expires - _CACHE_TTL) <= _STALE_TTL
            ):
                stale.update(select(item.points))
        return sorted(stale.items())


def latest_value(points):
    """Return the most recent valid ppm at or before now, ignoring future hours."""
    now_ms = datetime.now(UTC).timestamp() * 1000
    return next((v for ts, v in reversed(points) if ts <= now_ms and v is not None), None)
