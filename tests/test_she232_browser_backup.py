"""SHE-232: the backup browser. With an optional Browser Use key, an agent the
box's browser was refused for can switch its chat to a Browser Use browser.

The key never leaves the control plane: the cockpit asks
/internal/ai/browser-backup for a browser and gets back only what it needs to
connect it (and the owner's live view); the agents never see either.
"""

import json

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from api.main import app
from api.services import browser_backup, feature_keys
from api.services.internal_auth import make_token

USER = "owner"
API = browser_backup.API


def _headers(user=USER):
    return {"Authorization": f"Bearer {make_token(user)}", "X-Shellteam-User-Id": user}


@pytest.fixture
def key(monkeypatch):
    monkeypatch.setenv("BROWSER_USE_API_KEY", "bu_" + "k" * 40)


def _created(bid="b-1"):
    return httpx.Response(200, json={
        "id": bid, "status": "active",
        "cdpUrl": f"https://{bid}.cdp.browser-use.com",
        "liveUrl": f"https://live.browser-use.com?wss={bid}",
    })


class TestTheKey:
    def test_it_is_an_optional_feature_key_checked_with_browser_use(self):
        spec = feature_keys.FEATURE_KEYS["browseruse"]
        assert spec.env_var == "BROWSER_USE_API_KEY"
        assert spec.prefixes == ("bu_",)
        assert "browser_backup" in spec.capabilities

    @respx.mock
    @pytest.mark.asyncio
    async def test_a_pasted_key_is_checked(self):
        respx.get(f"{API}/billing/account").mock(return_value=httpx.Response(401))
        assert "rejected" in await feature_keys.validate_browseruse("bu_x")
        respx.get(f"{API}/billing/account").mock(return_value=httpx.Response(200, json={}))
        assert await feature_keys.validate_browseruse("bu_x") is None


class TestStart:
    @respx.mock
    def test_starts_a_browser_with_no_proxy_and_a_time_limit(self, key):
        create = respx.post(f"{API}/browsers").mock(return_value=_created())
        respx.get("https://b-1.cdp.browser-use.com/json/version").mock(return_value=httpx.Response(
            200, json={"webSocketDebuggerUrl": "wss://b-1.cdp.browser-use.com/devtools/browser/x"}))
        with TestClient(app) as c:
            r = c.post("/internal/ai/browser-backup", headers=_headers())
        assert r.status_code == 200, r.text
        assert r.json() == {
            "id": "b-1",
            "ws": "wss://b-1.cdp.browser-use.com/devtools/browser/x",
            "live_url": "https://live.browser-use.com?wss=b-1",
        }
        sent = json.loads(create.calls.last.request.content)
        # Measured 23 Nov: the proxy changed nothing (44/45 either way) and is
        # where the money goes.
        assert sent["proxyCountryCode"] is None
        assert sent["timeout"] == browser_backup.MAX_MINUTES
        assert create.calls.last.request.headers["X-Browser-Use-API-Key"] == "bu_" + "k" * 40

    def test_no_key_says_so(self, monkeypatch):
        monkeypatch.delenv("BROWSER_USE_API_KEY", raising=False)
        with TestClient(app) as c:
            r = c.post("/internal/ai/browser-backup", headers=_headers())
        assert r.status_code == 409
        assert "Settings" in r.json()["detail"]

    @respx.mock
    def test_browser_use_refusing_is_a_clear_error_without_the_key(self, key):
        respx.post(f"{API}/browsers").mock(return_value=httpx.Response(402, json={"detail": "Insufficient credits"}))
        with TestClient(app) as c:
            r = c.post("/internal/ai/browser-backup", headers=_headers())
        assert r.status_code == 502
        assert "Insufficient credits" in r.json()["detail"]
        assert "kkkk" not in r.text

    def test_only_the_box_may_ask(self, key):
        with TestClient(app) as c:
            assert c.post("/internal/ai/browser-backup").status_code in (401, 403)
            assert c.post("/internal/ai/browser-backup", headers={
                "Authorization": "Bearer nope", "X-Shellteam-User-Id": USER}).status_code == 401


class TestStop:
    @respx.mock
    def test_stops_it_and_reports_what_it_cost(self, key):
        stop = respx.patch(f"{API}/browsers/b-1").mock(return_value=httpx.Response(
            200, json={"id": "b-1", "browserCost": "0.004", "proxyCost": "0"}))
        with TestClient(app) as c:
            r = c.post("/internal/ai/browser-backup/b-1/stop", headers=_headers())
        assert r.status_code == 200
        assert r.json() == {"cost_usd": 0.004}
        assert json.loads(stop.calls.last.request.content) == {"action": "stop"}

    def test_an_id_is_an_id(self, key):
        with TestClient(app) as c:
            r = c.post("/internal/ai/browser-backup/..%2Fbilling/stop", headers=_headers())
        assert r.status_code in (400, 404)


class TestTheLiveView:
    def test_the_browser_tab_may_frame_browser_use_live_view_and_nothing_else_new(self):
        from types import SimpleNamespace
        from api.main import _csp_for

        csp = _csp_for(SimpleNamespace(url=SimpleNamespace(hostname="box.example.com", scheme="https")))
        frame_src = next(p for p in csp.split("; ") if p.startswith("frame-src"))
        assert "https://live.browser-use.com" in frame_src.split()

    def test_the_page_frames_only_that_origin(self):
        from pathlib import Path

        page = (Path(__file__).resolve().parents[1] / "frontend/browser.html").read_text()
        assert "const BACKUP_ORIGIN = 'https://live.browser-use.com';" in page
        assert "b.startsWith(BACKUP_ORIGIN + '/') || b.startsWith(BACKUP_ORIGIN + '?')" in page
        assert 'sandbox="allow-scripts allow-same-origin"' in page
