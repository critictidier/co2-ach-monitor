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


class _DayRange:
    """Share one request across simultaneous selections of the same UTC days."""

    def __init__(self):
        self.lock = asyncio.Lock()
        self.expires = 0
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
    cache = hass.data[DOMAIN].setdefault("open_meteo", {})
    if key not in cache:
        if len(cache) >= _MAX_ENTRIES:
            del cache[next(iter(cache))]
        cache[key] = _DayRange()
    entry = cache[key]
    async with entry.lock:
        if monotonic() >= entry.expires:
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
                    entry.points = _parse(await response.json())
            except (ClientError, TimeoutError, ValueError, KeyError, TypeError) as err:
                # Exception messages can include the URL and location.
                _LOGGER.debug("Open-Meteo outdoor CO₂ unavailable (%s)", type(err).__name__)
                entry.points = []
                entry.expires = monotonic() + _RETRY_AFTER
                return []
            entry.expires = monotonic() + _CACHE_TTL
        return [(ts, ppm) for ts, ppm in entry.points if start_ms <= ts <= end_ms]


def latest_value(points):
    """Return the most recent valid ppm at or before now, ignoring future hours."""
    now_ms = datetime.now(UTC).timestamp() * 1000
    return next((v for ts, v in reversed(points) if ts <= now_ms and v is not None), None)
