"""Serve the frontend modules with the integration's real WebSocket handlers.

Only Home Assistant's own interfaces are stubbed. Requests pass the real schemas and
handlers, so a payload that drifts from the contract fails here as it would in production.
All readings are simulated.
"""

import asyncio
import json
import math
import sys
import threading
from bisect import bisect_right
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import voluptuous as vol

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
NOW = datetime(2026, 1, 31, 20, tzinfo=UTC)
HISTORY_DAYS = 45
STEP = 1 / 12
SCHEMAS = {}
SESSIONS = {}
ANALYSES = {}
LOCK = threading.Lock()


def _stub(path, **attributes):
    sys.modules[path] = SimpleNamespace(**attributes)


def _register(schema):
    SCHEMAS[schema["type"]] = vol.Schema({**schema, vol.Required("id"): int})
    return lambda func: func


_stub("homeassistant.auth.permissions.const", POLICY_READ="read")
_stub(
    "homeassistant.components",
    websocket_api=SimpleNamespace(
        websocket_command=_register,
        async_response=lambda func: func,
        async_register_command=lambda hass, handler: None,
    ),
)
api = import_module("custom_components.co2_ach_monitor.websocket_api")
analyze = import_module("custom_components.co2_ach_monitor.analysis").analyze
const = import_module("custom_components.co2_ach_monitor.const")
production = import_module("custom_components.co2_ach_monitor.co2_production")
scaled_production_bounds = production.scaled_production_bounds
api.register_commands(None)

# name, volume, outdoor-level offset, (from hour, to hour, ppm per hour) while people are home
ROOMS = (
    ("Living room", 45, 8, ((16.5, 23, 260), (7, 8, 220))),
    ("Kitchen", 32, 4, ((16.5, 20, 420), (7, 8, 380))),
    ("Dining room", 28, 11, ((17.5, 21, 330), (7, 8, 280))),
    ("Main bedroom", 34, 12, ((22.5, 24, 420), (0, 8, 420))),
    ("Bedroom 2", 26, 12, ((20.5, 24, 330), (0, 8, 330))),
    ("Home office", 20, 10, ((10, 16, 25),)),
)


# Two people whose schedule releases about as much CO2 as the simulated rooms receive.
# The documentation screenshots use this household.
DEMO_PEOPLE = [{"gender": "average", "age": 38}, {"gender": "average", "age": 36}]
DEMO_SCHEDULE = [
    {"start": start, "person_activities": activities}
    for start, activities in (
        ("00:00", ["Sleeping", "Sleeping"]),
        ("07:00", ["Standing tasks", "Standing tasks"]),
        ("08:00", ["Away", "Away"]),
        ("16:30", ["Sitting", "Cooking"]),
        ("18:00", ["Sitting", "Sitting"]),
        ("22:30", ["Sleeping", "Sleeping"]),
    )
]


def _wind(day, hour):
    of_month = (NOW - timedelta(days=HISTORY_DAYS) + timedelta(days=day)).day
    level = 11 if 20 <= of_month <= 23 else 1.8 if 4 <= of_month <= 7 else 4
    return round(level + 0.8 * math.sin(day * 2.1 + hour / 3), 2)


def _history():
    """Mass balance per room: five-minute states, hours measured from the first sample."""
    start = NOW - timedelta(days=HISTORY_DAYS)
    first_hour = start.hour
    data = {f"sensor.room{i}_co2": [] for i in range(len(ROOMS))}
    data |= {f"sensor.{name}": [] for name in ("wind", "indoor", "outdoor", "outdoor_co2")}
    levels = [600.0] * len(ROOMS)
    for n in range(int(HISTORY_DAYS * 24 / STEP) + 1):
        t = n * STEP
        clock = first_hour + t
        day, hour = int(clock // 24), clock % 24
        wind = _wind(day, hour)
        for i, (_, _, offset, sources) in enumerate(ROOMS):
            rate = 0.26 + 0.05 * wind + 0.02 * i
            base = 420 + offset
            source = sum(ppm for a, b, ppm in sources if a <= hour < b)
            levels[i] += (source - rate * (levels[i] - base)) * STEP
            ripple = 3 * math.sin(n * 1.7 + i) + 2 * math.sin(n * 0.61 + 2 * i)
            data[f"sensor.room{i}_co2"].append((t, round(levels[i] + ripple, 1)))
        if n % 3 == 0:
            data["sensor.wind"].append((t, wind))
            data["sensor.indoor"].append((t, round(20.5 + math.sin(clock / 4), 2)))
            data["sensor.outdoor"].append((t, round(6.5 + 3 * math.sin(clock / 24), 2)))
            # Calm air collects a little more CO2 near the ground than windy weather.
            data["sensor.outdoor_co2"].append((t, round(436 - 2 * wind + math.sin(clock / 5), 1)))
    return data


HISTORY = _history()


def _model(offset=0, days=HISTORY_DAYS):
    """Hourly outdoor estimates in the shape that open_meteo.async_fetch returns."""
    first = (NOW - timedelta(days=HISTORY_DAYS)).timestamp() * 1000
    hourly = HISTORY["sensor.outdoor_co2"][::4]
    return [
        (round(first + t * 3600000), ppm + offset)
        for t, ppm in hourly
        if t >= (HISTORY_DAYS - days) * 24
    ]


def _hole(points, start, end):
    """Replace readings with one unavailable marker. Hours are counted back from NOW."""
    a, b = HISTORY_DAYS * 24 - start, HISTORY_DAYS * 24 - end
    return [p for p in points if p[0] < a] + [(a, None)] + [p for p in points if p[0] >= b]


class Coordinator:
    """The recorder-facing half of the real coordinator, over simulated history."""

    def __init__(self, key, name, changes, data, scenario, model=()):
        rooms = [
            {
                "id": f"{key}-room{i}",
                "name": room[0],
                "co2_entity": f"sensor.room{i}_co2",
                "volume_m3": room[1],
                "color": const.COLORS[i],
                "occupancy_entity": None,
                "window_entity": None,
            }
            for i, room in enumerate(ROOMS)
        ]
        self.entry = SimpleNamespace(entry_id=key)
        self.data = data
        self.model = model
        self.scenario = scenario
        self.hass = SimpleNamespace(async_add_executor_job=self._run)
        self.config = {
            **const.DEFAULTS,
            **dict.fromkeys(const.SOURCES),
            "name": name,
            "rooms": rooms,
            "wind_speed_entity": "sensor.wind",
            "indoor_temp_entity": "sensor.indoor",
            "outdoor_temp_entity": "sensor.outdoor",
            "outdoor_co2_mode": "sensor" if changes.get("outdoor_co2_entity") else "fallback",
            **changes,
        }

    async def _run(self, func, *args):
        return func(*args)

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
        end = end or NOW
        start = start or end - timedelta(days=self.config["averaging_days"])
        if start >= end:
            raise ValueError("Start must be before end")
        # The clock is fixed, so pages repeat the same requests. Analyse each one once.
        key = json.dumps(
            [
                self.scenario,
                self.config,
                str(start),
                str(end),
                fit,
                subperiods,
                days,
                include_decay,
            ],
            sort_keys=True,
        )
        with LOCK:
            if key not in ANALYSES:
                try:
                    ANALYSES[key] = self._analyze(start, end, fit, subperiods, days, include_decay)
                except ValueError as err:
                    ANALYSES[key] = err
        if isinstance(ANALYSES[key], ValueError):
            raise ANALYSES[key]
        return deepcopy(ANALYSES[key])

    def _analyze(self, start, end, fit, subperiods, days, include_decay):
        shift = (start - (NOW - timedelta(days=HISTORY_DAYS))).total_seconds() / 3600
        length = (end - start).total_seconds() / 3600
        events = {}
        for key, points in self.data.items():
            first = bisect_right(points, shift, key=lambda p: p[0])
            last = bisect_right(points, shift + length + 1e-9, key=lambda p: p[0])
            before = [(0, v) for _, v in points[max(0, first - 1) : first]]
            events[key] = before + [(t - shift, v) for t, v in points[first:last]]
        first_hour = start.replace(minute=0, second=0, microsecond=0).timestamp() * 1000
        model = [p for p in self.model if first_hour <= p[0] <= end.timestamp() * 1000]
        result = analyze(
            self.config, events, start, end, fit, subperiods, model, days, include_decay
        )
        if fit is None:
            result["entry_id"] = self.entry.entry_id
        return result

    async def async_set_production(self, liters, **changes):
        if not const.PRODUCTION_MIN <= liters <= const.PRODUCTION_MAX:
            raise ValueError("Saved production must be between 100 and 5000 L/day")
        bounds = scaled_production_bounds(self.config, liters)
        self.config = {**self.config, **changes, **bounds, "daily_co2_liters": liters}
        return bounds


def _session(scenario):
    """Each page gets its own buildings, so saved schedules never leak between checks."""
    changes, data, model = {}, dict(HISTORY), ()
    if scenario == "no-wind":
        changes = {"wind_speed_entity": None}
    elif scenario == "no-temps":
        changes = {"indoor_temp_entity": None, "outdoor_temp_entity": None}
    elif scenario == "no-decay":
        for i in range(len(ROOMS)):
            key = f"sensor.room{i}_co2"
            data[key] = [(t, 700 + 5 * math.sin(t)) for t, _ in data[key]]
    elif scenario == "outage":
        data["sensor.room0_co2"] = _hole(data["sensor.room0_co2"], 30, 5)
        # A silent sensor: no unavailable marker and no states for five hours.
        cut = HISTORY_DAYS * 24
        data["sensor.room1_co2"] = [
            p for p in data["sensor.room1_co2"] if not cut - 25 < p[0] < cut - 20
        ]
    elif scenario in ("outdoor", "whole-home"):
        changes = {"outdoor_co2_entity": "sensor.outdoor_co2"}
        if scenario == "whole-home":
            changes["building_volume_m3"] = 240
    elif scenario == "demo":
        liters = production.calculate_schedule(DEMO_PEOPLE, DEMO_SCHEDULE)["daily_co2_liters"]
        changes = {
            "outdoor_co2_entity": "sensor.outdoor_co2",
            "occupants": DEMO_PEOPLE,
            "schedule": DEMO_SCHEDULE,
            **scaled_production_bounds(const.DEFAULTS, liters),
            "daily_co2_liters": liters,
        }
    elif scenario == "outdoor-sparse":
        # Only the last three days have outdoor readings.
        changes = {"outdoor_co2_entity": "sensor.outdoor_co2"}
        first = (HISTORY_DAYS - 3) * 24
        data["sensor.outdoor_co2"] = [p for p in data["sensor.outdoor_co2"] if p[0] >= first]
    elif scenario.startswith("open-meteo"):
        # An offline request returns no readings. The offset reads above the simulated rooms.
        changes = {"outdoor_co2_mode": "open_meteo"}
        if scenario == "open-meteo-sparse":
            model = _model(days=3)
        elif scenario != "open-meteo-offline":
            model = _model(offset=30 if "offset" in scenario else 0)
    elif scenario == "outdoor-offset":
        changes = {"outdoor_co2_entity": "sensor.outdoor_co2"}
        data["sensor.outdoor_co2"] = [(t, v + 30) for t, v in data["sensor.outdoor_co2"]]
    elif scenario == "profiles":
        changes = {
            "occupants": [{"gender": "male", "age": 38}, {"gender": "female", "age": 38}],
            "schedule": [{"start": "00:00", "person_activities": ["Sleeping", "Sleeping"]}],
        }
    elif scenario == "fortnight":
        changes = {"averaging_days": 14}
    coordinators = {"house": Coordinator("house", "House", changes, data, scenario, model)}
    if scenario in ("one-room", "one-room-reader"):
        coordinators["house"].config["rooms"] = coordinators["house"].config["rooms"][:1]
    if scenario == "no-rooms":
        coordinators["house"].config["rooms"] = []
    elif scenario == "hostile":
        coordinators["house"].config["rooms"][0] |= {
            "name": '<img src=x onerror="window.hacked=1">',
            "color": 'red"><script>window.hacked=1</script>',
        }
    if scenario == "buildings":
        coordinators["annexe"] = Coordinator("annexe", "Garden annexe", {}, data, scenario)
        coordinators["annexe"].config["rooms"] = coordinators["annexe"].config["rooms"][:1]
    user = SimpleNamespace(
        is_admin=scenario not in ("non-admin", "one-room-reader", "open-meteo-offset-reader"),
        permissions=SimpleNamespace(check_entity=lambda entity_id, policy: True),
    )
    entries = {} if scenario == "no-entry" else coordinators
    hass = SimpleNamespace(data={const.DOMAIN: {"entries": entries}})
    return SimpleNamespace(hass=hass, user=user)


def call(scenario, session, message):
    """Return the reply that Home Assistant would send for one message."""
    if (scenario, session) not in SESSIONS:
        SESSIONS[scenario, session] = _session(scenario)
    state = SESSIONS[scenario, session]
    try:
        validated = SCHEMAS[message["type"]]({**message, "id": 1})
    except (KeyError, vol.Invalid) as err:
        return {"error": {"code": "invalid_format", "message": str(err)}}
    reply = {}
    connection = SimpleNamespace(
        user=state.user,
        send_result=lambda _, result: reply.update(result=result),
        send_error=lambda _, code, text: reply.update(error={"code": code, "message": text}),
    )
    asyncio.run(api.handle_command(state.hass, connection, validated))
    return reply


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        path = urlsplit(path).path
        prefix = const.STATIC_PATH + "/"
        if path == "/index.html":
            return str(Path(__file__).with_name("index.html"))
        name = path.removeprefix(prefix).removeprefix(VERSION + "/")
        if path.startswith(prefix) and name.endswith(".js") and Path(name).name == name:
            return str(api_path / name)
        return str(api_path / "not-found")

    def _send(self, body, status=200):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/favicon.ico":
            self._send(b"", 204)
        else:
            super().do_GET()

    def do_POST(self):
        query = {k: v[0] for k, v in parse_qs(urlsplit(self.path).query).items()}
        message = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        reply = call(query["scenario"], query["session"], message)
        self._send(json.dumps(reply, allow_nan=False).encode())

    def log_message(self, *args):
        pass


class Server(ThreadingHTTPServer):
    request_queue_size = 128  # Browsers open many connections at once.

    def handle_error(self, request, client_address):
        if not isinstance(sys.exception(), ConnectionError):  # A page closed mid-request.
            super().handle_error(request, client_address)


api_path = ROOT / "custom_components" / const.DOMAIN / "frontend"
VERSION = json.loads((api_path.parent / "manifest.json").read_text())["version"]

if __name__ == "__main__":
    Handler.extensions_map[".js"] = "text/javascript"
    server = Server(("127.0.0.1", 0), Handler)
    print(server.server_address[1], flush=True)
    server.serve_forever()
