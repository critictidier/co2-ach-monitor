"""Shared offline HTTP boundary for client and integration tests."""

import sys
from datetime import UTC, datetime
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, Mock

import pytest

from custom_components.co2_ach_monitor.const import DOMAIN


@pytest.fixture
def meteo(monkeypatch):
    """Run the real client against a shared fake session and a fixed UTC clock."""

    class ClientError(Exception):
        pass

    session = MagicMock()
    response = session.get.return_value.__aenter__.return_value
    response.raise_for_status = Mock()
    response.json = AsyncMock(return_value={"hourly": {"time": [], "carbon_dioxide": []}})
    get_session = Mock(return_value=session)
    monkeypatch.setitem(sys.modules, "aiohttp", SimpleNamespace(ClientError=ClientError))
    monkeypatch.setitem(
        sys.modules,
        "homeassistant.helpers.aiohttp_client",
        SimpleNamespace(async_get_clientsession=get_session),
    )
    path = Path(__file__).parents[1] / "custom_components" / DOMAIN / "open_meteo.py"
    spec = spec_from_file_location(f"custom_components.{DOMAIN}.open_meteo", path)
    module = module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)
    spec.loader.exec_module(module)
    now = datetime(2026, 1, 1, 8, tzinfo=UTC)
    module.datetime = Mock(wraps=datetime)
    module.datetime.now.return_value = now
    module.monotonic = Mock(return_value=100)
    return SimpleNamespace(
        client=module, get_session=get_session, session=session, response=response, now=now
    )
