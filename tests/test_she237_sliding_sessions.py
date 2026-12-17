"""SHE-237: every device was signed out at once every 14 days, silently.

Sessions had an ABSOLUTE 14-day life and were never renewed by use; devices
added from a sign-in inherited its end date, so on 2026-11-30 Seb's laptop,
phone and work PC all dropped at the same second, and the dashboard bounced
them to the landing page with no word of why (third time that month).

Decision (Seb, 2026-12-11): a sign-in in use stays valid. It ends after
14 days WITHOUT use, or at a hard limit of 90 days. Two days before the limit
the owner is warned (dashboard bar and an off-box message), and an ended
sign-in sees "your sign-in expired" instead of the silent bounce.
"""

import time

import pytest
from fastapi.testclient import TestClient

from api import config
from api.main import app
from api.services import auth, sessions
from api.services import security_watch as sw
from tests._owner_session import reset_sessions_store

DAY = 86400
LOCAL = {"host": "localhost"}


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    """A movable clock for the sessions module, and no real alerts."""
    now = [time.time()]
    monkeypatch.setattr(sessions.time, "time", lambda: now[0])
    reset_sessions_store()
    yield now
    reset_sessions_store()


@pytest.fixture
def alerts(monkeypatch):
    sent = []
    monkeypatch.setattr(sw, "_alert", lambda title, body: sent.append((title, body)))
    return sent


def test_a_sign_in_in_use_outlives_14_days(clock):
    m = sessions.mint("login")
    for _ in range(30):              # used every day for a month
        clock[0] += DAY
        assert sessions.lookup(m.token) is not None
    assert sessions.lookup_files_cred(m.files_cred) is not None


def test_a_sign_in_unused_for_14_days_ends(clock):
    m = sessions.mint("login")
    clock[0] += 13 * DAY
    assert sessions.lookup(m.token) is not None   # used on day 13: renewed
    clock[0] += 14 * DAY + 60
    assert sessions.lookup(m.token) is None


def test_the_hard_limit_is_90_days_even_in_daily_use(clock):
    m = sessions.mint("login")
    for _ in range(89):
        clock[0] += DAY
        assert sessions.lookup(m.token) is not None
    clock[0] += DAY + 60
    assert sessions.lookup(m.token) is None


def test_renewal_writes_the_store_at_most_once_an_hour(clock):
    m = sessions.mint("login")
    sessions.lookup(m.token)
    before = sessions.store_path().stat().st_mtime_ns
    for _ in range(50):
        clock[0] += 30
        sessions.lookup(m.token)
    assert sessions.store_path().stat().st_mtime_ns == before


def test_devices_added_from_a_sign_in_live_on_their_own_but_never_past_its_limit(clock):
    """The laptop going idle no longer signs the phone out; a stolen cookie
    still can't enroll a device that outlives its own hard limit (SHE-147)."""
    parent = sessions.mint("login")
    clock[0] += 10 * DAY
    sessions.lookup(parent.token)
    child = sessions.mint("enroll", parent=sessions.lookup(parent.token))
    assert sessions.lookup_id(child.id)["hard_expires"] == sessions.lookup_id(parent.id)["hard_expires"]
    for _ in range(40):              # only the phone is used
        clock[0] += DAY
        assert sessions.lookup(child.token) is not None
    assert sessions.lookup(parent.token) is None


def test_sessions_minted_before_the_change_get_a_hard_limit_from_their_creation(clock):
    m = sessions.mint("login")
    with sessions._lock:
        data = sessions._read()
        data["sessions"][m.id].pop("hard_expires")
        sessions._store(data)
    clock[0] += 13 * DAY             # due to end at 14 days; used on day 13
    assert sessions.lookup(m.token) is not None
    rec = sessions.lookup_id(m.id)
    assert rec["hard_expires"] == rec["created"] + sessions.SESSION_MAX_TTL


def test_the_owner_is_warned_once_two_days_before_the_hard_limit(clock, alerts):
    m = sessions.mint("login")
    alerts.clear()                   # the sign-in alert itself
    for _ in range(87):
        clock[0] += DAY
        sessions.lookup(m.token)
    assert alerts == []
    clock[0] += DAY + 3600           # 1 day 23 h left
    sessions.lookup(m.token)
    sessions.lookup(m.token)
    assert len(alerts) == 1
    assert "sign in again" in alerts[0][1].lower()


def test_the_cookie_outlives_the_session_so_an_ended_one_can_be_told_so(clock):
    with TestClient(app) as c:
        r = c.post("/api/auth/login", json={"token": auth.OWNER_TOKEN}, headers=LOCAL)
        assert r.status_code == 200
        ages = [int(p.split("Max-Age=")[1].split(";")[0]) for p in r.headers.get_list("set-cookie")
                if p.startswith((f"{auth.MASTER_COOKIE}=s1.", f"{auth.FILES_COOKIE}=f1."))]
        assert len(ages) == 2 and min(ages) > sessions.SESSION_MAX_TTL


def test_opening_the_dashboard_refreshes_an_old_short_cookie(clock):
    """Cookies set before the change end with the old 14-day session: the
    dashboard re-issues them for the new life, or the browser drops them."""
    m = sessions.mint("login")
    with TestClient(app) as c:
        c.cookies.set(auth.MASTER_COOKIE, m.token)
        r = c.get("/", headers=LOCAL, follow_redirects=False)
        assert r.status_code == 200
        cookies = r.headers.get_list("set-cookie")
        assert any(p.startswith(f"{auth.MASTER_COOKIE}={m.token}") and "Max-Age=" in p for p in cookies)
        assert any(p.startswith(f"{auth.FILES_COOKIE}={m.files_cred}") for p in cookies)


def test_session_probe_says_when_this_sign_in_ends_and_when_it_ended(clock):
    m = sessions.mint("login")
    with TestClient(app) as c:
        c.cookies.set(auth.MASTER_COOKIE, m.token)
        r = c.get("/api/auth/session", headers=LOCAL)
        assert r.status_code == 200
        assert r.json()["ends_at"] == sessions.lookup_id(m.id)["hard_expires"]
        clock[0] += 15 * DAY
        r = c.get("/api/auth/session", headers=LOCAL)
        assert r.status_code == 401
        assert r.json()["expired"] is True
    with TestClient(app) as stranger:
        r = stranger.get("/api/auth/session", headers=LOCAL)
        assert r.status_code == 401 and r.json()["expired"] is False


def test_an_ended_sign_in_sees_the_sign_in_screen_not_the_landing(clock, monkeypatch):
    monkeypatch.setattr(config, "VISITOR_REDIRECT_URL", "https://landing.example")
    m = sessions.mint("login")
    clock[0] += 15 * DAY
    with TestClient(app) as c:
        c.cookies.set(auth.MASTER_COOKIE, m.token)
        r = c.get("/", headers=LOCAL, follow_redirects=False)
        assert r.status_code == 200, "an ended sign-in gets the sign-in screen"
    with TestClient(app) as c:
        c.cookies.set(auth.MASTER_COOKIE, "not-a-session")
        assert c.get("/", headers=LOCAL, follow_redirects=False).status_code == 302


def test_the_dashboard_says_why_and_warns_before_the_limit():
    html = open("frontend/dashboard.html").read()
    assert "Your sign-in expired" in html
    assert "ends_at" in html and "Sign in again" in html
