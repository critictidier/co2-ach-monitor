"""Frontend module checks, plus the browser suite when Node 22 and Chrome are available."""

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from custom_components.co2_ach_monitor import CARD, FRONTEND, PANEL, _frontend_urls
from custom_components.co2_ach_monitor.const import STATIC_PATH

SUITE = Path(__file__).parent / "frontend" / "run.mjs"
MODULES = {path.name: path.read_text() for path in FRONTEND.glob("*.js")}
SHARDS = 2 if os.environ.get("CI") else 3


@pytest.mark.parametrize("name", [PANEL, CARD])
def test_registered_modules_define_their_element(name):
    source = MODULES[f"{name}.js"]
    assert f'"{name}"' in source
    assert "customElements.define(" in source


def test_registered_urls_use_manifest_version():
    version = json.loads((FRONTEND.parent / "manifest.json").read_text())["version"]
    assert _frontend_urls() == {
        name: f"{STATIC_PATH}/{name}.js?v={version}" for name in (CARD, PANEL)
    }


def test_modules_are_self_contained():
    for name, source in MODULES.items():
        for target in re.findall(r'(?:from|import)\s*\(?"([^"]+)"', source):
            assert target.startswith("./"), f"{name} imports {target}"
            assert target.removeprefix("./") in MODULES, f"{name} imports missing {target}"
        links = re.findall(r"https?://[^\s\"'`]+", source)
        assert all(link.startswith("https://github.com/") for link in links), (name, links)


def _node():
    """Return Node when it has the built-in WebSocket client that the suite uses."""
    node = os.environ.get("NODE") or shutil.which("node")
    if not node:
        return None
    version = subprocess.run([node, "--version"], capture_output=True, text=True, check=True)
    return node if int(re.match(r"v(\d+)", version.stdout)[1]) >= 22 else None


def _chrome():
    names = ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser")
    mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    return os.environ.get("CHROME") or any(map(shutil.which, names)) or Path(mac).exists()


def test_browser_suite():
    node = _node()
    if not node or not _chrome():
        pytest.skip("Node 22 or newer and Chrome are required")
    environment = {**os.environ, "PYTHON": sys.executable}
    runs = [
        subprocess.Popen(
            [node, str(SUITE), "--shard", f"{i}/{SHARDS}"],
            env=environment,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        for i in range(1, SHARDS + 1)
    ]
    output = [run.communicate(timeout=180)[0] for run in runs]
    assert not any(run.returncode for run in runs), "\n".join(output)
