"""The backup browser (SHE-232): a Browser Use cloud browser, for a site that
refuses the box's own browser.

Measured on 45 everyday sites (2026-11-22/23): the box's browser opened 30,
a Browser Use browser 44, with or without its residential proxy. So the
backup runs without the proxy (that is where its cost goes) and with a hard
time limit, set at creation, so a forgotten browser stops billing on its own.

Only the control plane holds BROWSER_USE_API_KEY. The cockpit gets back the
browser's websocket (to route one chat's browser tool there) and the owner's
live view; neither is shown to agents. A Browser Use connection address is
itself a credential (anyone holding it drives that browser until it stops),
so neither is ever logged.
"""

import logging
import os
import re

import httpx

log = logging.getLogger(__name__)

API = "https://api.browser-use.com/api/v2"
# A backup browser lives at most this long, whatever happens on the box.
MAX_MINUTES = int(os.environ.get("BROWSER_BACKUP_MAX_MINUTES", "30"))
_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")
_TIMEOUT = 30.0


class NotConfigured(Exception):
    """No Browser Use key: the owner has not turned the backup browser on."""


class Refused(Exception):
    """Browser Use answered with an error; the message is safe to show."""


def _key() -> str:
    key = os.environ.get("BROWSER_USE_API_KEY", "")
    if not key:
        raise NotConfigured(
            "No backup browser on this box: add a Browser Use key in Settings to turn it on."
        )
    return key


def _detail(resp: httpx.Response) -> str:
    try:
        body = resp.json()
        detail = body.get("detail") if isinstance(body, dict) else None
    except ValueError:
        detail = None
    return f"Browser Use answered HTTP {resp.status_code}" + (f": {detail}" if isinstance(detail, str) else "")


async def start() -> dict:
    """Start one backup browser. Returns {id, ws, live_url}."""
    key = _key()
    async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
        resp = await client.post(
            f"{API}/browsers",
            headers={"X-Browser-Use-API-Key": key},
            json={"proxyCountryCode": None, "timeout": MAX_MINUTES},
        )
        if resp.status_code >= 300:
            log.warning("Backup browser: start refused (%s)", _detail(resp))
            raise Refused(_detail(resp))
        made = resp.json()
        # cdpUrl is the DevTools HTTP endpoint; the gate needs the browser's websocket.
        version = await client.get(f"{made['cdpUrl'].rstrip('/')}/json/version")
        version.raise_for_status()
    log.info("Backup browser %s started (at most %d min, no proxy)", made["id"], MAX_MINUTES)
    return {"id": made["id"], "ws": version.json()["webSocketDebuggerUrl"], "live_url": made.get("liveUrl")}


async def stop(browser_id: str) -> dict:
    """Stop a backup browser. Returns what it cost, in US dollars."""
    if not _ID.match(browser_id):
        raise ValueError("not a browser id")
    key = _key()
    async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
        resp = await client.patch(
            f"{API}/browsers/{browser_id}",
            headers={"X-Browser-Use-API-Key": key},
            json={"action": "stop"},
        )
    if resp.status_code >= 300:
        log.warning("Backup browser %s: stop refused (%s)", browser_id, _detail(resp))
        raise Refused(_detail(resp))
    body = resp.json()
    cost = round(float(body.get("browserCost") or 0) + float(body.get("proxyCost") or 0), 4)
    log.info("Backup browser %s stopped (cost $%.4f)", browser_id, cost)
    return {"cost_usd": cost}
