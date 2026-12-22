"""Shared configuration constants — single source of truth."""

import logging
import os
from pathlib import Path

APP_DOMAIN = os.environ.get("APP_DOMAIN", "localhost")

# --- Single-user (OSS) ownership ---
# ShellTeam OSS is single-tenant: one owner controls the whole box. The owner's
# identity is fixed from the environment (no database, no per-request users).
OWNER_ID = os.environ.get("OWNER_ID", "owner")
OWNER_EMAIL = os.environ.get("OWNER_EMAIL", "owner@localhost")
OWNER_USERNAME = os.environ.get("OWNER_USERNAME", "owner")

# Auth model: localhost-trust by default; OWNER_TOKEN required on a public bind.
# When OWNER_TOKEN is set, every request must present it (Bearer/query/cookie).
# When empty, the box is assumed bound to localhost and all requests are trusted.
OWNER_TOKEN = os.environ.get("OWNER_TOKEN", "")

# Control-plane state (profile, port/report visibility). The default lives
# under the owner's home so a fresh native install works without any
# privileged directory setup; Cloud deployments override with DATA_DIR=/data/users.
# The single owner's home directory — where agent config is materialized and
# where the cloud-computer file server is rooted. In the native edition this is
# the VPS user's $HOME (no per-user partitioning).
HOME_DIR = Path(os.environ.get("SHELLTEAM_HOME", str(Path.home())))
# Under HOME_DIR, not Path.home(): an isolated copy of the API (SHELLTEAM_HOME
# set, its own OWNER_TOKEN) must not share the live box's sessions store, or its
# first sign-in revokes every real session as a "token change" (SHE-196).
DATA_DIR = Path(os.environ.get("DATA_DIR", str(HOME_DIR / ".local/state/shellteam/data")))
# True when DATA_DIR was set explicitly (Cloud, or a custom native path); the
# startup migration below only touches the default location.
DATA_DIR_OVERRIDDEN = bool(os.environ.get("DATA_DIR"))
_LEGACY_DATA_DIR = Path("/data/users")  # the pre-2026-07 Cloud-era default


def migrate_legacy_state_dir() -> None:
    """Move control-plane state from the old /data/users default to DATA_DIR.

    The DATA_DIR default moved from ``/data/users`` to
    ``~/.local/state/shellteam/data`` in 2026-07. ``install.sh`` migrates on a
    full install, but the documented upgrade path (``git pull`` + service
    restart) never runs it — so a box that never set ``DATA_DIR`` would restart
    into empty state: published reports 404, public ports flip owner-only, the
    profile resets. Mirror the installer's migration here at startup so both
    upgrade paths converge. Idempotent; logs loudly on either outcome. Called
    from the FastAPI lifespan before the state seeders.
    """
    import logging
    import shutil

    log = logging.getLogger(__name__)
    if DATA_DIR_OVERRIDDEN:
        return  # explicit DATA_DIR (incl. Cloud's /data/users) — nothing to move
    legacy = _LEGACY_DATA_DIR / OWNER_ID
    target = DATA_DIR / OWNER_ID
    if not legacy.is_dir():
        return
    if target.exists() and any(target.iterdir()):
        return  # already migrated, or fresh state already present — don't clobber
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(legacy, target, dirs_exist_ok=True)
        log.warning(
            "Migrated control-plane state %s → %s (DATA_DIR default moved off "
            "/data/users). The old copy is left in place — remove it once verified.",
            legacy, target,
        )
    except OSError:
        log.error(
            "FAILED to migrate control-plane state %s → %s. Published reports and "
            "public-port visibility stay empty until resolved — copy it manually or "
            "set DATA_DIR=%s in .env and restart.",
            legacy, target, _LEGACY_DATA_DIR, exc_info=True,
        )

# Hosts that serve the dashboard + the owner's files directly (not `<user>.`
# subdomains). VPS_IP must be set explicitly in production — no hardcoded
# default. EXTRA_MAIN_HOSTS lets a deployment register additional hostnames
# (e.g. a staging domain) so SubdomainProxyMiddleware treats them as the main
# host instead of trying to resolve them as `<user>.<APP_DOMAIN>`.
_vps_ip = os.environ.get("VPS_IP", "")
_extra_main_hosts = {
    h.strip() for h in os.environ.get("EXTRA_MAIN_HOSTS", "").split(",") if h.strip()
}
# Names this box is reached by that have no wildcard DNS behind them (a
# company VDI: `devbox`, `devbox.corp.example`). They serve the dashboard like
# any main host, and the cockpit is framed on its own port there
# (`<name>:<AI_CHAT_PORT>`) instead of at an `owner-<port>.<name>` subdomain
# nothing resolves. Said outright rather than guessed from the name (SHE-228).
SIBLING_PORT_HOSTS = {
    h.strip().lower() for h in os.environ.get("SIBLING_PORT_HOSTS", "").split(",") if h.strip()
}
MAIN_HOSTS = (
    {APP_DOMAIN, "localhost", "127.0.0.1"}
    | ({_vps_ip} if _vps_ip else set())
    | _extra_main_hosts
    | SIBLING_PORT_HOSTS
)

# --- Runtime backend ---
# The public edition is always native: agents + services run as host processes.
RUNTIME = "native"

# --- Opt-in modules (the core-purity gate) ---
# Empty (the default) = pure core: cockpit-spawned agents get ZERO ShellTeam
# injection — no plugin/skills, no MCP servers, no appended system prompt;
# behavior is bit-identical to running the CLI by hand (contract-tested).
# Each module re-enables exactly the layer pieces it needs:
#   persona  — ShellTeam's system prompt + skills + hooks + docs MCP (context7,
#              deepwiki): the full "assistant with superpowers" experience
#   browser  — the shared Steel browser MCP (part of install.sh --full)
#   composio — Composio app connections over MCP (also needs COMPOSIO_API_KEY)
#   linear   — Linear MCP (also needs LINEAR_API_KEY)
#   dreaming — memory: a systemd --user timer reads the day's conversations
#              into ~/.shellteam/memory/ (a knowledge tree that mirrors the
#              folders), agents spawn with their folder's card, and the
#              dashboard gains a Knowledge tab
#              (see docs/decisions/20261113-memory-nightly-operations.md)
KNOWN_MODULES = {"persona", "browser", "composio", "linear", "dreaming"}
def parse_modules(value: str) -> list[str]:
    """Normalize a MODULES= comma list (shared with the feature-keys .env
    round-trip, so the two can never parse the same line differently)."""
    return [m.strip().lower() for m in value.split(",") if m.strip()]


MODULES = frozenset(parse_modules(os.environ.get("MODULES", "")))


def validate_modules() -> None:
    """Log unknown MODULES entries loudly (called from the API lifespan)."""
    import logging

    unknown = MODULES - KNOWN_MODULES
    if unknown:
        logging.getLogger(__name__).error(
            "Unknown MODULES entries %s ignored — known modules: %s",
            sorted(unknown), sorted(KNOWN_MODULES),
        )

# Trial banner: when this file exists ({"ends_at": <epoch>, "label", "cta_url",
# "cta_label"}), the dashboard shows a countdown to ends_at plus the link. Written
# by whoever runs a time-boxed box (the shellteam.sh live demo); absent otherwise.
TRIAL_FILE = HOME_DIR / ".shellteam" / "trial.json"

# The file server (nginx) has no auth of its own, so it does not listen on a
# port: a loopback port is open to every account on the machine. It listens on
# a unix socket in the owner's runtime dir (0700, per machine, gone at logout),
# which only the owner's processes can open (SHE-226).
FILES_SOCKET = os.environ.get("SHELLTEAM_FILES_SOCKET") or os.path.join(
    os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}", "shellteam", "files.sock"
)
# What the socket is called in a URL (httpx needs one; it is only a Host header).
FILE_SERVER_URL = "http://file-server"

# The file host's route number: the subdomain proxy maps a bare-username host
# (no "-<port>" suffix) to it, and it carries the read-only / public-folder
# auth rules. Nothing listens on it.
FILE_PORT = 80

# ShellTeam's own service ports. API_PORT/AI_CHAT_PORT mirror what install.sh
# renders into the systemd units; STEEL_PORT is the host-side loopback port the
# Steel browser container is published on. Steel deliberately defaults OFF
# :3000 — that is the default dev port of Next.js/CRA/Rails, and a user's app
# must be able to claim it (the container previously hardcoded 3000 and any
# `npm run dev` on a --full box died with EADDRINUSE).
API_PORT = int(os.environ.get("API_PORT", "8000"))
# The address browsers open the dashboard at. Behind a TLS proxy (Caddy, or a
# company proxy per INSTALL.md §4.5) it is https://APP_DOMAIN. A box reached by
# name on a private network (install.sh --lan-host: APP_DOMAIN is one of
# SIBLING_PORT_HOSTS) has no proxy: plain HTTP on API_PORT (SHE-248).
APP_DOMAIN_IS_DIRECT = APP_DOMAIN.lower() in SIBLING_PORT_HOSTS
APP_URL = f"http://{APP_DOMAIN}:{API_PORT}" if APP_DOMAIN_IS_DIRECT else f"https://{APP_DOMAIN}"
# The address the control plane binds (the unit passes it to uvicorn). Loopback
# unless the box is reached directly over a private network by name
# (install.sh --lan-host): no Caddy in front, so it listens on the interface.
API_HOST = os.environ.get("API_HOST", "127.0.0.1")
AI_CHAT_PORT_NUM = int(os.environ.get("AI_CHAT_PORT", "3456"))
STEEL_PORT = int(os.environ.get("STEEL_PORT", "3877"))
# Where agents' browser tools connect: the cockpit's gate in front of Steel
# (computer/ai-chat/lib/browser-gate.mjs, SHE-170), not Steel itself. The gate
# is what lets the owner take the browser and keeps two chats off one page.
BROWSER_GATE_PORT = int(os.environ.get("BROWSER_GATE_PORT", "3878"))


def reserved_service_ports() -> set[int]:
    """Ports owned by ShellTeam's own services — never publishable, never
    shareable, and (for the control plane itself) never proxied. Keeping this a
    function keeps test overrides of the env honest."""
    return {API_PORT, AI_CHAT_PORT_NUM, FILE_PORT, STEEL_PORT, BROWSER_GATE_PORT}

# PUBLIC_SHARING=off keeps a box from making ANYTHING world-readable: no
# public ports, no signed share links, no published reports, and anything
# already marked public on disk is served as private. For boxes that strangers
# drive (a live demo, a box run for someone else) so a visitor cannot host a
# page on the operator's domain. Default on: sharing is a core feature.
PUBLIC_SHARING = os.environ.get("PUBLIC_SHARING", "on").strip().lower() not in (
    "0", "false", "no", "off",
)

# "Made with ShellTeam" footer on HTML served to third parties — published
# reports and signed share links. The owner's own views are never badged
# (docs/decisions/20260715-share-footer.md). Set SHARE_FOOTER=false to disable.
SHARE_FOOTER = os.environ.get("SHARE_FOOTER", "true").strip().lower() not in (
    "0", "false", "no", "off",
)

# VISITOR_REDIRECT_URL sends a browser that opens the dashboard WITHOUT a
# session (no cookie, no Bearer) to that page instead of showing the
# OWNER_TOKEN prompt, so a stranger who types the domain lands on your site
# rather than on a login form. The owner still gets in by opening the one-time
# `/?token=` link the installer printed: it is redeemed into the session
# cookies before the redirect is considered. Empty (default) keeps the prompt.
# Ignored in localhost-trust mode (OWNER_TOKEN unset), where nobody is a visitor.
VISITOR_REDIRECT_URL = os.environ.get("VISITOR_REDIRECT_URL", "").strip()
if VISITOR_REDIRECT_URL and not VISITOR_REDIRECT_URL.startswith("https://"):
    import logging

    logging.getLogger(__name__).error(
        "Ignoring VISITOR_REDIRECT_URL=%r: must start with https:// (the token prompt stays)",
        VISITOR_REDIRECT_URL,
    )
    VISITOR_REDIRECT_URL = ""

# Branded 404 page (dark theme, matches app design)
# The stand-alone pages the server writes itself (404, sign-in required, device
# enrollment) follow the device's light or dark setting (SHE-217). They can be
# shown where the theme script and its cookie are out of reach, and "match my
# device" is the default choice anyway.
LIGHT_PAGE_CSS = (
    "@media (prefers-color-scheme: light){"
    "body{background:#fbfaf7!important;color:#1c1915!important}"
    "p{color:#5d564b!important}h1,h2{color:#1c1915!important}"
    "a.go{color:#1c1915!important}}"
)

NOT_FOUND_HTML = (
    '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">'
    '<meta name="viewport" content="width=device-width,initial-scale=1.0">'
    '<title>404 \u2014 ShellTeam</title>'
    '<link rel="icon" type="image/svg+xml" href="/static/favicon.svg?v=4">'
    '<style>'
    'body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;'
    'background:#0a0a0a;color:#e5e5e5;font-family:system-ui,-apple-system,sans-serif;'
    'text-align:center}'
    '.wrap{max-width:400px;padding:24px}'
    'h1{font-size:4rem;margin:0;color:#f59e0b;font-weight:700}'
    'p{color:#888;line-height:1.6;margin:16px 0 32px}'
    'a{display:inline-block;padding:10px 24px;background:#f59e0b;color:#0a0a0a;'
    'border-radius:8px;text-decoration:none;font-weight:600;font-size:0.9rem}'
    'a:hover{background:#d97706}'
    + LIGHT_PAGE_CSS +
    '</style></head><body><div class="wrap">'
    '<h1>404</h1>'
    '<p>This page doesn\u2019t exist. It may have been moved or you may have mistyped the URL.</p>'
    '<a href="/">Back to ShellTeam</a>'
    '</div></body></html>'
)

# Same visual shell, guest flavor: shown when a guest link/cookie is invalid,
# expired, or revoked. Deliberately does not say which.
GUEST_DENIED_HTML = NOT_FOUND_HTML.replace(
    "<h1>404</h1>", "<h1>401</h1>"
).replace(
    "This page doesn\u2019t exist. It may have been moved or you may have mistyped the URL.",
    "This guest link is invalid, expired, or was revoked. "
    "Ask the owner for a fresh link.",
).replace('<a href="/">Back to ShellTeam</a>', "").replace(
    "<title>404 \u2014 ShellTeam</title>", "<title>Guest access \u2014 ShellTeam</title>"
)


# A visit with no guest pass at all (a new device, a cleared browser): not a
# bad link, just a device that never opened it (Serge, 17 Nov 2026).
GUEST_NO_PASS_HTML = GUEST_DENIED_HTML.replace(
    "This guest link is invalid, expired, or was revoked. "
    "Ask the owner for a fresh link.",
    "This device isn’t signed in yet. To get in, open the link you were sent "
    "on this device, once. If you no longer have it, ask the owner to send it again.",
)

def lock_state_dir() -> None:
    """Keep ``~/.shellteam`` owner-only. Files inside (the agent layer's MCP
    config, the guest registry) are written group/world-readable and rely on
    this directory mode, which until SHE-164 was only set by a vault save."""
    state = Path.home() / ".shellteam"
    if state.is_dir() and (state.stat().st_mode & 0o077):
        state.chmod(0o700)
        logging.getLogger(__name__).info("Set %s to owner-only (0700)", state)


def child_env() -> dict[str, str]:
    """The environment for agents and commands the control plane starts: ours
    minus the master token, which none of them needs (they use
    SHELLTEAM_AI_TOKEN). One `env` in an agent's shell put it in a transcript
    and on the model provider's servers (SHE-147)."""
    env = dict(os.environ)
    env.pop("OWNER_TOKEN", None)
    return env
