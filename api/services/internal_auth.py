"""Auth for in-box → control-plane API calls (``/internal/*``).

Cloud (multi-tenant): each container is handed a per-user token,
HMAC(secret, user_id), so one tenant can't borrow another tenant's id.

OSS (single-user): there are no tenants. The cockpit and the owner's agents
read the **master** ``SHELLTEAM_AI_TOKEN`` straight from ``.env`` and present it
directly — so the master secret is itself the valid in-box credential.
``verify_token`` accepts either form.

NOTE: on a public deploy Caddy forwards ALL paths, so ``/internal/*`` is
internet-reachable — this HMAC check IS the security boundary for those
endpoints (plus ``_require_loopback`` for the Caddy TLS probe). Never assume
they are loopback-only.
"""

import hashlib
import hmac
import os

_SECRET = os.environ.get("SHELLTEAM_AI_TOKEN", "").encode()


def make_token(user_id: str) -> str:
    """Derive a per-container token from the master secret + user_id.

    The ``user-v1:`` prefix keeps this family apart from the scoped tokens
    below (``notify-v1``, ``ship:<guest>``, ...). They were all a bare HMAC of a
    string, and the user id comes from a request header: a guest's notify
    token sent with ``X-Shellteam-User-Id: notify-v1`` passed as a full
    internal credential (SHE-164).
    """
    return hmac.new(_SECRET, b"user-v1:" + user_id.encode(), hashlib.sha256).hexdigest()


def verify_token(token: str, user_id: str) -> bool:
    """Accept the master secret (OSS single-user) or the per-user HMAC (Cloud)."""
    if not _SECRET:
        return False
    if hmac.compare_digest(token.encode(), _SECRET):
        return True
    # Bytes, not str: compare_digest raises TypeError on non-ASCII str (a 500).
    return hmac.compare_digest(token.encode(), make_token(user_id).encode())


# --- Scoped notify credential (M0 §0.4) ---
# A capability token that authorizes ONLY /internal/notify — nothing else. It is
# handed to guest sessions (SHELLTEAM_NOTIFY_TOKEN in the guest spawn env) so the
# escalate/ship tools can ping the owner, WITHOUT giving the guest the master
# SHELLTEAM_AI_TOKEN (which would unlock the whole /internal/ai proxy = billable
# LLM/media on the owner's keys). A leaked notify token can, at worst, send the
# owner a rate-limited message.


def notify_token() -> str:
    """The scoped token that authorizes /internal/notify only. Rotates with the
    master secret; empty when no secret is set."""
    if not _SECRET:
        return ""
    return hmac.new(_SECRET, b"notify-v1", hashlib.sha256).hexdigest()


def verify_notify_token(token: str) -> bool:
    """True if ``token`` may call /internal/notify: the master secret or the
    scoped notify token. Constant-time."""
    if not _SECRET or not token:
        return False
    return hmac.compare_digest(token.encode(), _SECRET) or hmac.compare_digest(
        token.encode(), notify_token().encode()
    )


# --- Scoped MCP relay credential (SHE-203) ---
# Agents reach MCP servers that need a key (Composio, Linear) through
# /internal/mcp/*, which adds the key itself: the launch layer, readable by
# every agent, holds this token instead of the keys. It opens the relay and
# nothing else: a leaked relay token lets someone use those tools from this
# box, never read a key.


def mcp_relay_token() -> str:
    if not _SECRET:
        return ""
    return hmac.new(_SECRET, b"mcp-relay-v1", hashlib.sha256).hexdigest()


def verify_mcp_relay_token(token: str) -> bool:
    if not _SECRET or not token:
        return False
    return hmac.compare_digest(token.encode(), mcp_relay_token().encode())




# --- The control plane proving itself to the cockpit (SHE-226) -------------------
# The cockpit checks a credential on its own socket: loopback is per machine,
# not per user, so on a shared machine any account could reach it. Everything
# the control plane sends there carries this header, and the proxy strips it
# from whatever a client sent.
INTERNAL_HEADER = "X-Shellteam-Internal"


def cockpit_headers() -> dict[str, str]:
    """The header that lets a control-plane request through the cockpit's gate."""
    secret = os.environ.get("SHELLTEAM_AI_TOKEN", "")  # read per call: tests override it
    return {INTERNAL_HEADER: secret} if secret else {}
