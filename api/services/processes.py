"""Native (non-Docker) runtime backend for the OSS single-user edition.

In the native edition there is no per-user container: the cockpit (ai-chat),
file server (nginx), and the coding-agent CLIs all run as host processes on
localhost, started at boot by the process supervisor (systemd). This module
therefore does NOT spawn anything per request — it materializes agent config,
reports whether the local service stack is up, and resolves every lookup to
``127.0.0.1``.

It mirrors the public surface of ``containers.py`` (the Docker/Cloud backend)
so the routers can be backend-agnostic via ``api.services.runtime``.
"""

import asyncio
import fcntl
import hashlib
import logging
import os
import pty
import re
import socket
import struct
import termios
import subprocess
from pathlib import Path

from api.config import HOME_DIR, OWNER_ID, OWNER_USERNAME
from api.services.agent_layer import build_agent_layer, canonical_mcp_servers

log = logging.getLogger(__name__)

LOCALHOST = "127.0.0.1"
_LOOPBACK = {"127.0.0.1", "::1", "localhost"}

# The cockpit (ai-chat) is the liveness signal for "is the computer up?".
COCKPIT_PORT = int(os.environ.get("AI_CHAT_PORT", "3456"))

# systemd units the native install manages; start/stop are best-effort.
SERVICE_UNITS = [u.strip() for u in os.environ.get(
    "SHELLTEAM_UNITS", "shellteam-ai-chat shellteam-nginx"
).split() if u.strip()]


def user_home_dir(user_id: str = "") -> Path:
    """Single owner home — user_id is ignored (no per-user partitioning)."""
    return HOME_DIR


def _ensure_data_dir(user_id: str = "") -> Path:
    HOME_DIR.mkdir(parents=True, exist_ok=True)
    return HOME_DIR


def _port_open(port: int, host: str = LOCALHOST, timeout: float = 0.5) -> bool:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        sock.connect((host, port))
        return True
    except OSError:
        return False
    finally:
        sock.close()


def _stack_up() -> bool:
    return _port_open(COCKPIT_PORT)


def _systemctl(action: str) -> None:
    """Best-effort systemctl over the managed units. Never raises."""
    for unit in SERVICE_UNITS:
        try:
            subprocess.run(
                ["systemctl", "--user", action, unit],
                check=False, capture_output=True, timeout=10,
            )
        except (FileNotFoundError, subprocess.SubprocessError) as exc:
            log.warning("systemctl %s %s failed: %s", action, unit, exc)


def _materialize_config(username: str, email: str = "") -> None:
    """Refresh ShellTeam's *additive* agent layer — never the owner's dotfiles.

    The OSS box does NOT inject into the owner's coding-agent dotfiles (that was
    the Cloud behaviour that clobbered user config; see
    ``docs/design/vps-footprint.md``). Instead it builds an additive launch-layer
    under ``~/.shellteam/`` that the cockpit and managed terminal load at spawn time:

    - **Claude** — `--plugin-dir` + `--append-system-prompt-file`
    - **Codex** — `-c` overrides plus a ShellTeam-owned skills HOME overlay
    - **Antigravity** — a ShellTeam workspace plugin added with `--add-dir`
    - **Pi** — a ShellTeam extension loaded with `pi -e` (provider + MCP)

    None of these write the user's `~/.claude`, `~/.codex`, `~/.gemini`, or
    `~/.pi`.
    """
    home = _ensure_data_dir()
    uname = username or OWNER_USERNAME
    mcp = canonical_mcp_servers(home, OWNER_ID)
    build_agent_layer(home, uname, OWNER_ID, email, mcp_servers=mcp)


async def get_status(user_id: str = "") -> dict:
    if _stack_up():
        return {
            "status": "running",
            "container_id": "native",
            "ip": LOCALHOST,
            "username": OWNER_USERNAME,
        }
    return {"status": "stopped", "container_id": None, "ip": None, "username": OWNER_USERNAME}


async def start_computer(user_id: str = "", username: str = "", email: str = "") -> dict:
    """Sync agent config and ensure the local service stack is running.

    Unlike the Docker backend this does not create anything per request — the
    services are owned by systemd. We (re)materialize config (so MCP/provider
    updates land) and nudge the units up, then report status.
    """
    _materialize_config(username or OWNER_USERNAME, email)
    if not _stack_up():
        _systemctl("start")
    up = _stack_up()
    return {
        "status": "running" if up else "starting",
        "container_id": "native",
        "ip": LOCALHOST if up else None,
    }


async def stop_computer(user_id: str = "") -> dict:
    _systemctl("stop")
    return {"status": "stopped"}


async def recreate_container(user_id: str = "", username: str = "", email: str = "") -> dict:
    _systemctl("restart")
    return await start_computer(user_id, username, email)


# What the Settings "Restart ShellTeam" button restarts (SHE-156): the cockpit
# (new models, agent layer) and the control plane (MODULES, feature keys).
RESTART_UNITS = ("shellteam-ai-chat", "shellteam-api")


# What install.sh last applied (rendered units, nginx config): it writes this
# fingerprint when it finishes rendering. See ``restart_services``.
DEPLOY_STAMP = Path(
    os.environ.get("SHELLTEAM_STATE_DIR", str(Path.home() / ".local/state/shellteam"))
) / "deploy-applied"


def deploy_fingerprint() -> str:
    """sha256 over install.sh and the deployment templates, in byte order of
    their paths. install.sh computes the same value (``deploy_fingerprint``)."""
    files = [REPO_DIR / "install.sh", REPO_DIR / "deploy/nginx/shellteam.conf",
             *sorted((REPO_DIR / "deploy/systemd").iterdir(), key=lambda f: f.name.encode())]
    digest = hashlib.sha256()
    for f in files:
        digest.update(f.read_bytes())
    return digest.hexdigest()


def _deployment_is_current() -> bool:
    try:
        return DEPLOY_STAMP.read_text().strip() == deploy_fingerprint()
    except FileNotFoundError:
        return False


def restart_services() -> None:
    """Ask systemd to restart the cockpit and the control plane.

    When the checkout's deployment templates differ from what install.sh last
    applied (a pull changed a unit or the nginx config), a plain restart would
    run new code against old config, so the restart IS a re-run of install.sh,
    the one idempotent apply step (it restarts the services itself).

    Either way the command runs in its own transient unit, not as a child of
    this API: stopping shellteam-api kills everything in the API's cgroup, and
    a direct child was killed mid-call (the restart happened, but the API
    logged a false "refused"). ``--no-block`` returns once the unit is queued.
    Raises when systemd refuses to start it.
    """
    run = ["systemd-run", "--user", "--no-block", "--collect", "--quiet"]
    if _deployment_is_current():
        what = "Restart of " + " ".join(RESTART_UNITS)
        argv = [*run, "--description=ShellTeam restart from Settings",
                "systemctl", "--user", "restart", *RESTART_UNITS]
    else:
        what = "Re-apply of the install (the deployment changed since it was last applied)"
        argv = [*run, "--description=ShellTeam re-apply from Settings",
                f"--working-directory={REPO_DIR}", f"--setenv=PATH={os.environ.get('PATH', '')}",
                "bash", str(REPO_DIR / "install.sh")]
    proc = subprocess.run(argv, capture_output=True, text=True, timeout=10)
    if proc.returncode != 0:
        log.error("%s refused by systemd: %s", what, proc.stderr.strip())
        raise RuntimeError(proc.stderr.strip() or f"systemd-run exited {proc.returncode}")
    log.info("%s handed to systemd", what)


# ── Is a restart pending? (SHE-157) ─────────────────────────────────────────
# A service runs the code that was checked out when it started. The header
# chip asks for a restart when the checkout has since moved (an update, a
# pull, a commit) and the change touches something a running service loads.
REPO_DIR = Path(__file__).resolve().parents[2]
# Paths a running service never has in memory: docs and tests, plus the pages
# and browser scripts, which both services read from disk on every request (a
# page reload shows them; asking for a restart there is noise, SHE-167).
_NO_RESTART = re.compile(
    r"^(docs/|tests/|computer/ai-chat/test/|scripts/qa/|frontend/|computer/ai-chat/public/)|\.md$"
)


def _git(*args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(REPO_DIR), *args],
        capture_output=True, text=True, check=True, timeout=10,
    ).stdout


def _unit_started_at(unit: str) -> int | None:
    """Unix time the unit last became active, or None when it is not running."""
    out = subprocess.run(
        ["systemctl", "--user", "show", unit, "-p", "ActiveEnterTimestamp", "--timestamp=unix"],
        capture_output=True, text=True, timeout=10,
    ).stdout.strip()
    value = out.partition("=")[2].lstrip("@")
    return int(value) if value.isdigit() else None


def _head_at(ts: int) -> str | None:
    """The commit HEAD pointed at, at unix time ``ts`` (from HEAD's reflog)."""
    for line in _git("reflog", "show", "--date=unix", "--format=%H %gd", "HEAD").splitlines():
        sha, _, selector = line.partition(" ")  # selector: HEAD@{1794292110}
        if int(selector[selector.index("{") + 1:-1]) <= ts:
            return sha
    return None


def pending_restart() -> dict:
    """Which services run older code than the checkout, and which files changed."""
    head = _git("rev-parse", "HEAD").strip()
    stale: dict[str, list[str]] = {}
    for unit in RESTART_UNITS:
        started = _unit_started_at(unit)
        if started is None:
            log.warning("pending_restart: %s is not running under systemd; skipped", unit)
            continue
        booted = _head_at(started)
        if booted is None:
            log.warning("pending_restart: no reflog entry before %s started (%d); skipped", unit, started)
            continue
        if booted == head:
            continue
        files = [f for f in _git("diff", "--name-only", booted, head).splitlines() if not _NO_RESTART.search(f)]
        if files:
            stale[unit] = files
    if stale:
        log.info("Restart pending: %s run code older than %s", ", ".join(sorted(stale)), head[:9])
    return {
        "needed": bool(stale),
        "services": sorted(stale),
        "files": sorted({f for changed in stale.values() for f in changed}),
    }


async def get_container_ip(user_id: str = "") -> str | None:
    return LOCALHOST if _stack_up() else None


async def resolve_username(username: str) -> str | None:
    return LOCALHOST if _stack_up() else None


async def resolve_username_owner(username: str) -> tuple[str | None, str | None]:
    """Return (ip, owner_id). owner_id is always the single owner so the proxy
    can serve / auto-start; ip is None when the stack is down."""
    ip = LOCALHOST if _stack_up() else None
    return ip, OWNER_ID


async def verify_container_ip(user_id: str, source_ip: str) -> bool:
    return source_ip in _LOOPBACK


# --- Native terminal (PTY) ------------------------------------------------------


class PtyShell:
    """A login shell forked on a PTY, exposed as an async session.

    Reads are event-driven (``loop.add_reader`` on the master fd) — no threads,
    no polling. ``read()`` yields b"" exactly once, when the shell exits.
    """

    def __init__(self, fd: int, pid: int):
        self._fd = fd
        self._pid = pid
        self._chunks: asyncio.Queue[bytes] = asyncio.Queue()
        self._closed = False
        asyncio.get_running_loop().add_reader(fd, self._on_readable)

    def _on_readable(self) -> None:
        try:
            data = os.read(self._fd, 65536)
        except OSError:  # EIO — the child side of the PTY is gone
            data = b""
        if not data:
            asyncio.get_running_loop().remove_reader(self._fd)
        self._chunks.put_nowait(data)

    async def read(self) -> bytes:
        """Next chunk of shell output; b"" once the shell has exited."""
        if self._closed:
            return b""
        return await self._chunks.get()

    def write(self, data: bytes) -> None:
        os.write(self._fd, data)

    def resize(self, rows: int, cols: int) -> None:
        if self._closed:
            return
        winsize = struct.pack("HHHH", rows, cols, 0, 0)
        fcntl.ioctl(self._fd, termios.TIOCSWINSZ, winsize)

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        asyncio.get_running_loop().remove_reader(self._fd)
        os.close(self._fd)
        try:
            os.waitpid(self._pid, os.WNOHANG)
        except OSError:  # already reaped
            pass


async def open_shell(user_id: str = "") -> PtyShell:
    """Fork a login shell on a PTY in the owner's home."""
    pid, fd = pty.fork()
    if pid == 0:  # child
        os.environ["TERM"] = "xterm-256color"
        # The owner's shell does not need the master token, and one `env`
        # typed in it shows it on screen (child_env, SHE-147).
        os.environ.pop("OWNER_TOKEN", None)
        try:
            os.chdir(str(HOME_DIR))
        except OSError:
            pass
        shell = os.environ.get("SHELL", "/bin/bash")
        os.execvp(shell, [shell, "-l"])
        os._exit(1)  # unreachable
    return PtyShell(fd, pid)
