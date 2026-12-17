"""Owner login sessions: the value the browser cookie carries (SHE-136).

Before SHE-136 the dashboard cookie WAS the master ``OWNER_TOKEN``: whoever read
one browser's cookie jar (on 2026-11-03, a container on the default Docker
bridge reading the agent browser through its CDP port) held a never-expiring
credential for the terminal, the files and the agents.

Now ``OWNER_TOKEN`` only bootstraps a login (dashboard login, one-time
enrollment link, ``GET /?token=``) and stays valid as a Bearer header for
in-box tooling. Every login mints a random session here:

  - cookie value ``s1.<id>.<secret>``; the store keeps ``sha256(secret)`` only
    (a copied store file logs nobody in);
  - the read-only files credential is ``f1.<id>.<HMAC(master, id)>``, so it
    lives and dies with its session;
  - a session in use stays valid (SHE-237): it ends after ``SESSION_TTL_DAYS``
    (default 14) WITHOUT use, or at a hard limit of ``SESSION_MAX_DAYS``
    (default 90) from sign-in; two days before that limit the owner is told
    once. Sessions can be revoked one by one (log out) or all at once (log out
    everywhere);
  - the store is bound to the current master by an HMAC "epoch": rotating
    ``OWNER_TOKEN`` revokes every session when the API next starts
    (``reconcile_rotation``). Any other process whose token does not match the
    store (an in-box script, an agent shell with no token) sees no sessions
    and can never rewrite the store (SHE-213: one such read signed the owner
    out of every device).

This module is the single owner of ``DATA_DIR/<owner>/sessions.json`` (0600).
The OSS control plane is one uvicorn process; a process lock serialises
writes, and the file is re-read when its mtime changes so an out-of-process
revocation (another tool rewriting the file) still applies.
"""

import hashlib
import hmac
import json
import logging
import os
import secrets
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from api.config import DATA_DIR, OWNER_ID

log = logging.getLogger(__name__)

# A session ends after SESSION_TTL without use, and at SESSION_MAX_TTL from
# sign-in whatever the use (SHE-237: an absolute 14 days signed every device
# out at once, twice a month). Use renews it at most once per _RENEW_EVERY so a
# busy dashboard does not rewrite the store on every request.
SESSION_TTL = int(float(os.environ.get("SESSION_TTL_DAYS", "14")) * 86400)
SESSION_MAX_TTL = max(SESSION_TTL, int(float(os.environ.get("SESSION_MAX_DAYS", "90")) * 86400))
# The browser keeps the cookie past the hard limit, so an ended sign-in can be
# told "your sign-in expired" instead of being taken for a stranger.
COOKIE_GRACE = 30 * 86400
WARN_BEFORE = 2 * 86400
_RENEW_EVERY = 3600

_TOKEN_PREFIX = "s1"
_FILES_PREFIX = "f1"
_lock = threading.Lock()
_cache: dict = {"mtime": None, "data": None}


@dataclass(frozen=True)
class Minted:
    id: str
    token: str
    files_cred: str
    expires: int
    hard_expires: int


def _master() -> str:
    # Read at call time from the auth module (the one place the rest of the app
    # reads OWNER_TOKEN from), so a rotation is seen without a re-import.
    from api.services import auth

    return auth.OWNER_TOKEN


def _hmac(purpose: str) -> str:
    return hmac.new(_master().encode(), purpose.encode(), hashlib.sha256).hexdigest()


def _epoch() -> str:
    return _hmac("sessions-epoch-v1")


def _hash(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8", "ignore")).hexdigest()


def store_path() -> Path:
    return DATA_DIR / OWNER_ID / "sessions.json"


def _empty() -> dict:
    return {"version": 1, "epoch": _epoch(), "sessions": {}}


def _read() -> dict:
    """The store, re-read from disk only when it changed. Caller holds _lock."""
    path = store_path()
    try:
        mtime = path.stat().st_mtime_ns
    except FileNotFoundError:
        if _cache["data"] is None or _cache["mtime"] is not None:
            _cache.update(mtime=None, data=_empty())
        return _cache["data"]
    if _cache["mtime"] != mtime or _cache["data"] is None:
        _cache.update(mtime=mtime, data=json.loads(path.read_text()))
    return _cache["data"]


def _store(data: dict) -> None:
    """Atomic 0600 write. Caller holds _lock."""
    path = store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, indent=1)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    _cache.update(mtime=path.stat().st_mtime_ns, data=data)


def _ours(data: dict) -> bool:
    """True if the store on disk was written under this process's token (or
    has no token yet: a first start)."""
    epoch = str(data.get("epoch", ""))
    return not epoch or hmac.compare_digest(epoch, _epoch())


def _write(data: dict) -> None:
    """Write the store, refusing when it belongs to another token. Caller holds _lock."""
    if not _ours(_read()):
        raise RuntimeError(
            "this process holds a different OWNER_TOKEN than the sessions store; "
            "refusing to rewrite it (a rotation applies when the API restarts)"
        )
    _store(data)


def _live() -> dict:
    """The current store with expired sessions dropped. When it was written
    under another token, an empty view: this process can't use those
    sessions, and only ``reconcile_rotation`` may revoke them. Caller holds _lock."""
    data = _read()
    if not _ours(data):
        return _empty()
    now = time.time()
    expired = [sid for sid, s in data["sessions"].items() if s["expires"] <= now]
    for sid in expired:
        del data["sessions"][sid]
    if expired:
        _write(data)
    return data


def reconcile_rotation() -> int:
    """Called once by the API at startup, the one process that holds the token
    from .env: if OWNER_TOKEN changed since the store was written, revoke every
    session and tell the owner. Returns how many were revoked."""
    if not _master():
        return 0
    with _lock:
        data = _read()
        if _ours(data):
            return 0
        n = len(data.get("sessions", {}))
        _store(_empty())
    log.warning("OWNER_TOKEN changed since the sessions were issued: revoked %d session(s)", n)
    from api.services import security_watch
    security_watch.note_token_changed(n)
    return n


def hard_expires(rec: dict) -> int:
    """The hard limit of a session. Sessions minted before SHE-237 have none
    recorded: their limit counts from their creation."""
    return int(rec.get("hard_expires") or rec["created"] + SESSION_MAX_TTL)


def _touch(sid: str) -> dict | None:
    """The live record for ``sid``, renewed by this use. Caller holds _lock."""
    data = _live()
    rec = data["sessions"].get(sid)
    if rec is None:
        return None
    now = int(time.time())
    hard = hard_expires(rec)
    renewed = min(now + SESSION_TTL, hard)
    changed = False
    if "hard_expires" not in rec:
        rec["hard_expires"] = hard
        changed = True
    if renewed - rec["expires"] >= _RENEW_EVERY:
        rec["expires"] = renewed
        changed = True
    warn = hard - now <= WARN_BEFORE and not rec.get("warned")
    if warn:
        rec["warned"] = True
        changed = True
    if changed:
        _write(data)
    if warn:
        log.warning("Session %s reaches its hard limit in %.1f h: the owner is told to sign in again",
                    sid, (hard - now) / 3600)
        from api.services import security_watch
        security_watch.note_session_ending(rec.get("ua"), hard)
    return rec


def files_cred_for(sid: str) -> str:
    """The read-only files credential bound to one session."""
    return f"{_FILES_PREFIX}.{sid}.{_hmac(f'files-v2|{sid}')}"


def mint(
    kind: str, ip: str | None = None, ua: str | None = None, parent: dict | None = None,
) -> Minted:
    """Create a session.

    ``parent`` is the session that minted an enrollment link (SHE-147): the new
    device inherits its end date and dies with it, so a stolen cookie can't
    launder itself into a longer-lived, unrevocable one.
    """
    if not _master():
        raise RuntimeError("sessions need OWNER_TOKEN (localhost-trust mode has no logins)")
    sid = secrets.token_hex(8)
    secret = secrets.token_urlsafe(32)
    now = int(time.time())
    record = {
        "hash": _hash(secret),
        "kind": kind,
        "created": now,
        "expires": now + SESSION_TTL,
        "hard_expires": now + SESSION_MAX_TTL,
        "ip": (ip or "")[:64],
        "ua": (ua or "")[:200],
    }
    if parent is not None:
        # A device added from a sign-in lives on its own (its own use renews
        # it) but never past that sign-in's hard limit, and dies when it is
        # revoked: a stolen cookie can't enroll a longer-lived device.
        record["hard_expires"] = min(record["hard_expires"], hard_expires(parent))
        record["expires"] = min(record["expires"], record["hard_expires"])
        record["parent"] = parent["id"]
    with _lock:
        data = _live()
        data["sessions"][sid] = record
        _write(data)
    log.info("Session %s minted (kind=%s, ip=%s, ttl=%ds)", sid, kind, record["ip"] or "?", SESSION_TTL)
    from api.services import security_watch
    security_watch.note_signin(kind, record["ip"], ua)
    return Minted(sid, f"{_TOKEN_PREFIX}.{sid}.{secret}", files_cred_for(sid), record["expires"], record["hard_expires"])


def _split(value: str | None, prefix: str) -> tuple[str, str] | None:
    if not isinstance(value, str) or not value:
        return None
    parts = value.split(".")
    if len(parts) != 3 or parts[0] != prefix or not parts[1] or not parts[2]:
        return None
    return parts[1], parts[2]


def lookup(token: str | None) -> dict | None:
    """The live session record (with ``id``) for a session token, else None."""
    if not _master():
        return None
    parsed = _split(token, _TOKEN_PREFIX)
    if parsed is None:
        return None
    sid, secret = parsed
    with _lock:
        rec = _live()["sessions"].get(sid)
        if rec is None or not hmac.compare_digest(rec["hash"], _hash(secret)):
            return None
        rec = _touch(sid)
    return None if rec is None else {"id": sid, **rec}


def lookup_id(sid: str) -> dict | None:
    """The live session record for an id (no secret: internal use only, so it
    does not count as a use)."""
    with _lock:
        rec = _live()["sessions"].get(sid)
    return None if rec is None else {"id": sid, "hard_expires": hard_expires(rec), **rec}


def lookup_files_cred(cred: str | None) -> dict | None:
    """The live session a files credential belongs to, else None."""
    if not _master():
        return None
    parsed = _split(cred, _FILES_PREFIX)
    if parsed is None:
        return None
    sid, _sig = parsed
    if not hmac.compare_digest(cred.encode("utf-8", "ignore"), files_cred_for(sid).encode()):
        return None
    with _lock:
        rec = _touch(sid)
    return None if rec is None else {"id": sid, **rec}


def revoke(sid: str) -> bool:
    """Revoke a session and every device it enrolled (and theirs)."""
    with _lock:
        data = _live()
        doomed, frontier = set(), {sid}
        while frontier:
            doomed |= frontier
            frontier = {k for k, r in data["sessions"].items() if r.get("parent") in frontier} - doomed
        gone = [k for k in doomed if data["sessions"].pop(k, None) is not None]
        if gone:
            _write(data)
    log.info("Session %s revoked (existed=%s, enrolled devices also revoked: %d)",
             sid, sid in gone, max(0, len(gone) - (sid in gone)))
    return sid in gone


def revoke_all() -> int:
    """Log out everywhere. Returns how many sessions were revoked."""
    with _lock:
        data = _live()
        n = len(data["sessions"])
        _write(_empty())
    if n:
        log.warning("All %d session(s) revoked (log out everywhere)", n)
    from api.services import security_watch
    security_watch.note_signout_all(n)
    return n


def list_sessions() -> list[dict]:
    """Metadata of the live sessions (never the hashes)."""
    with _lock:
        items = list(_live()["sessions"].items())
    return [
        {k: v for k, v in {"id": sid, **rec}.items() if k != "hash"}
        for sid, rec in sorted(items, key=lambda kv: kv[1]["created"], reverse=True)
    ]
