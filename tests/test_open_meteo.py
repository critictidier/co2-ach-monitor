"""Offline checks of the optional Open-Meteo Air Quality client."""

import asyncio
import logging
from types import SimpleNamespace

import pytest

from custom_components.co2_ach_monitor.const import DOMAIN

START = 1767225600000  # 2026-01-01 00:00 UTC
HOUR = 3600000
DAY = 24 * HOUR


@pytest.fixture
def hass():
    return SimpleNamespace(
        config=SimpleNamespace(latitude=0.01234, longitude=-0.06789), data={DOMAIN: {}}
    )


def test_query_utc_filtering_and_latest(meteo, hass):
    times = [f"2026-01-01T{hour:02d}:00" for hour in range(12)]
    meteo.response.json.return_value = {
        "hourly": {
            "time": [*reversed(times), "invalid date", None],
            "carbon_dioxide": [
                440,
                439,
                438,
                437,
                False,
                "bad",
                0,
                -1,
                None,
                "NaN",
                "inf",
                400,
                450,
                450,
            ],
        }
    }
    points = asyncio.run(meteo.client.async_fetch(hass, START + 1, START + 10 * HOUR))
    assert points == [(START + i * HOUR, float(429 + i)) for i in (8, 9, 10)]
    assert meteo.client.latest_value(points) == 437
    assert meteo.client.latest_value(points[1:]) is None
    assert meteo.client.latest_value([]) is None
    meteo.get_session.assert_called_once_with(hass)
    meteo.session.get.assert_called_once_with(
        "https://air-quality-api.open-meteo.com/v1/air-quality",
        params={
            "latitude": 0.01,
            "longitude": -0.07,
            "hourly": "carbon_dioxide",
            "timezone": "UTC",
            "start_date": "2026-01-01",
            "end_date": "2026-01-01",
        },
        timeout=10,
    )
    meteo.response.raise_for_status.assert_called_once()


def test_range_clamping_and_no_overlap(meteo, hass):
    fetch = meteo.client.async_fetch
    for start, end in [(-200, -91), (1, 4), (0, -1)]:
        assert asyncio.run(fetch(hass, START + start * DAY, START + end * DAY)) == []
    meteo.get_session.assert_not_called()
    asyncio.run(fetch(hass, START - 365 * DAY, START + 365 * DAY))
    params = meteo.session.get.call_args.kwargs["params"]
    assert params["start_date"] == "2025-10-03"
    assert params["end_date"] == "2026-01-01"


@pytest.mark.parametrize("coordinate", ["latitude", "longitude"])
def test_location_removed_after_setup(meteo, hass, coordinate):
    setattr(hass.config, coordinate, None)
    assert asyncio.run(meteo.client.async_fetch(hass, START, START + HOUR)) == []
    meteo.get_session.assert_not_called()


def test_cache_full_days_and_expiry(meteo, hass):
    fetch = meteo.client.async_fetch

    async def delayed_response():
        # Let the second selection start while the first request is in flight.
        await asyncio.sleep(0)
        return {
            "hourly": {
                "time": ["2026-01-01T00:00", "2026-01-01T01:00"],
                "carbon_dioxide": [410, 430],
            }
        }

    meteo.response.json.side_effect = delayed_response

    async def concurrent():
        return await asyncio.gather(
            fetch(hass, START, START + 1), fetch(hass, START + 1, START + HOUR)
        )

    assert asyncio.run(concurrent()) == [[(START, 410)], [(START + HOUR, 430)]]
    meteo.client.monotonic.return_value += 3599
    hass.config.latitude = 0.012
    assert len(asyncio.run(fetch(hass, START, START + HOUR))) == 2
    meteo.session.get.assert_called_once()
    meteo.client.monotonic.return_value += 1
    asyncio.run(fetch(hass, START, START + HOUR))
    assert meteo.session.get.call_count == 2
    hass.config.longitude = 0
    asyncio.run(fetch(hass, START, START + HOUR))
    assert meteo.session.get.call_count == 3
    for days in range(1, 33):
        asyncio.run(fetch(hass, START - DAY * days, START + HOUR))
    assert len(hass.data[DOMAIN]["open_meteo"]) == 32
    asyncio.run(fetch(hass, START, START + HOUR))
    assert meteo.session.get.call_count == 36


@pytest.mark.parametrize(
    "failure", ["offline", "timeout", "status", "json", "missing", "malformed"]
)
def test_failure_is_private_and_retries(meteo, hass, failure, caplog):
    caplog.set_level(logging.DEBUG, logger=meteo.client.__name__)
    error = meteo.client.ClientError("URL with private query")
    if failure == "offline":
        meteo.session.get.side_effect = error
    elif failure == "timeout":
        meteo.response.json.side_effect = TimeoutError
    elif failure == "status":
        meteo.response.raise_for_status.side_effect = error
    elif failure == "json":
        meteo.response.json.side_effect = ValueError("invalid JSON")
    elif failure == "missing":
        meteo.response.json.return_value = {"error": True}
    else:
        meteo.response.json.return_value = {"hourly": {"time": [], "carbon_dioxide": [410]}}
    for _ in range(2):
        assert asyncio.run(meteo.client.async_fetch(hass, START, START + HOUR)) == []
    assert "Open-Meteo" in caplog.text
    assert "private query" not in caplog.text and "0.01" not in caplog.text
    meteo.session.get.assert_called_once()
    meteo.client.monotonic.return_value += 60
    asyncio.run(meteo.client.async_fetch(hass, START, START + HOUR))
    assert meteo.session.get.call_count == 2
