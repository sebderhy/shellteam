"""SHE-228: a machine reached by a name with no wildcard DNS behind it (a
company VDI: `devbox`, `devbox.corp.example`) frames the cockpit on its own
port, like localhost and a tailnet address do. Which names is said outright in
SIBLING_PORT_HOSTS; "the name has no dot" guessed right for the short name and
built an unresolvable `owner-3456.devbox.corp.example` for the full one."""

import os
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]


def test_listed_names_use_sibling_ports_and_serve_the_dashboard():
    # A fresh interpreter: the host lists are read once, at import.
    out = subprocess.run(
        [sys.executable, "-c",
         "from api import config, main\n"
         "for h in ('devbox', 'devbox.corp.example', 'other.corp.example'):\n"
         "    print(h, main.uses_sibling_ports(h), h in config.MAIN_HOSTS)"],
        cwd=REPO, capture_output=True, text=True, check=True,
        env={**os.environ, "SIBLING_PORT_HOSTS": "devbox, DevBox.corp.example"},
    ).stdout.split("\n")
    assert out[0] == "devbox True True"
    assert out[1] == "devbox.corp.example True True"
    assert out[2] == "other.corp.example False False"


def test_localhost_and_addresses_still_do_and_a_domain_still_does_not():
    from api import main

    for host in ("localhost", "127.0.0.1", "100.94.1.2"):
        assert main.uses_sibling_ports(host)
    assert not main.uses_sibling_ports("box.example.com")


def test_a_short_name_can_only_ever_be_a_sibling_port_host():
    """No wildcard DNS exists under a name without a dot."""
    from api import main

    assert main.uses_sibling_ports("devbox")


def test_the_cockpit_accepts_the_same_names():
    script = (
        "import { hostIsOurs } from './computer/ai-chat/lib/request-gate.mjs';"
        "console.log(hostIsOurs('devbox:3456'), hostIsOurs('devbox.corp.example:3456'), hostIsOurs('evil.example:3456'))"
    )
    out = subprocess.run(
        ["node", "--input-type=module", "-e", script], cwd=REPO, capture_output=True, text=True, check=True,
        env={**os.environ, "SIBLING_PORT_HOSTS": "devbox,devbox.corp.example", "APP_DOMAIN": "localhost"},
    ).stdout.strip()
    assert out == "true true false"


def test_a_box_reached_from_other_machines_needs_a_token(monkeypatch):
    from api import main

    for attr, value in (("API_HOST", "0.0.0.0"), ("SIBLING_PORT_HOSTS", {"devbox"})):
        with monkeypatch.context() as m:
            m.setattr(main, attr, value)
            assert main._reachable_off_machine()
    assert not main._reachable_off_machine()  # the suite's box: localhost, loopback


def test_the_unit_binds_what_env_says_and_loopback_by_default():
    unit = (REPO / "deploy/systemd/shellteam-api.service").read_text()
    assert "Environment=API_HOST=127.0.0.1" in unit
    assert "--host ${API_HOST} --port ${API_PORT}" in unit


def test_the_dashboard_frames_the_cockpit_on_its_port_for_a_listed_full_name():
    """End to end through the real app: `devbox.corp.example` used to get an
    `owner-3456.devbox.corp.example` frame that resolves nowhere."""
    script = (
        "from fastapi.testclient import TestClient\n"
        "from api.main import app\n"
        "c = TestClient(app, base_url='http://devbox.corp.example:8000')\n"
        "r = c.get('/', headers={'Authorization': 'Bearer tok-' + 'x' * 40})\n"
        "print(r.status_code)\n"
        "print('//devbox.corp.example:3456/' in r.text)\n"
        "print('http://devbox.corp.example:3456' in r.headers.get('content-security-policy', ''))\n"
        "print('owner-3456' in r.text)\n"
    )
    out = subprocess.run(
        [sys.executable, "-c", script], cwd=REPO, capture_output=True, text=True,
        env={**os.environ, "SIBLING_PORT_HOSTS": "devbox,devbox.corp.example", "OWNER_TOKEN": "tok-" + "x" * 40,
             "API_HOST": "0.0.0.0", "AI_CHAT_PORT": "3456", "APP_DOMAIN": "localhost"},
    )
    assert out.stdout.split() == ["200", "True", "True", "False"], out.stdout + out.stderr[-800:]
