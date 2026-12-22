"""SHE-228: `./install.sh --no-root`, for a machine where you have no sudo
(a company VDI). Behaviour is checked by running the installer's read-only
paths (`--plan`, flag refusals) for real, on this machine."""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
INSTALL = REPO / "install.sh"
TEXT = INSTALL.read_text()


def _run(*flags, env=None):
    return subprocess.run(
        ["bash", str(INSTALL), *flags], capture_output=True, text=True, timeout=120,
        env={**os.environ, **(env or {})},
    )


def test_no_root_refuses_what_needs_root():
    for flags in (("--no-root", "--remote"), ("--no-root", "--domain", "example.com")):
        r = _run(*flags)
        assert r.returncode == 1
        assert "need root" in r.stderr and "--lan-host" in r.stderr
    r = _run("--no-root", "--create-owner", "bob")
    assert r.returncode == 1 and "needs root" in r.stderr


BASICS = ("bash", "sh", "cat", "grep", "sed", "awk", "cut", "head", "tr", "id", "dirname", "readlink",
          "stat", "getent", "hostname", "printf", "env", "systemctl", "loginctl", "seq", "sleep")


def _tool_dir(tmp_path, *names):
    """A PATH holding only the named tools."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for name in names:
        found = shutil.which(name)
        if found:
            (bin_dir / name).symlink_to(found)
    return str(bin_dir)


def test_no_root_lists_everything_missing_at_once_and_changes_nothing(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    r = _run("--no-root", "--plan", env={"PATH": _tool_dir(tmp_path, *BASICS), "HOME": str(home)})
    assert r.returncode == 1
    for missing in ("'curl' is not installed", "'git' is not installed", "Node.js 22.19 or newer"):
        assert missing in r.stderr, r.stderr
    assert "Nothing was changed" in r.stderr
    assert list(home.iterdir()) == []


@pytest.mark.skipif(not shutil.which("nginx") and not Path("/usr/sbin/nginx").exists(), reason="nginx not installed")
def test_no_root_plan_on_a_ready_machine_promises_no_root_and_changes_nothing(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    r = _run("--no-root", "--plan", env={"HOME": str(home)})
    assert r.returncode == 0, r.stderr
    assert "It will NOT: call sudo" in r.stdout
    assert list(home.iterdir()) == []


def _function(name):
    start = TEXT.index(f"\n{name}() {{") + 1
    line_end = TEXT.index("\n", start)
    if TEXT[start:line_end].rstrip().endswith("}"):  # a one-liner
        return TEXT[start:line_end]
    return TEXT[start:TEXT.index("\n}\n", start) + 2]


def test_a_hand_placed_nginx_is_found_by_name(tmp_path):
    """Without root, nginx is often an unpacked build under the home dir."""
    prefix = tmp_path / "opt" / "nginx"
    (prefix / "sbin").mkdir(parents=True)
    (prefix / "etc" / "nginx").mkdir(parents=True)
    nginx = prefix / "sbin" / "nginx"
    nginx.write_text("#!/bin/sh\n")
    nginx.chmod(0o755)
    (prefix / "etc" / "nginx" / "mime.types").write_text("types {}\n")
    script = "\n".join([
        f"REPO={tmp_path}", _function("saved_env"), _function("find_nginx"), _function("find_mime"),
        'n="$(find_nginx)"; echo "$n"; find_mime "$n"',
    ])
    out = subprocess.run(
        ["bash", "-c", script], capture_output=True, text=True,
        env={"PATH": "/usr/bin:/bin", "HOME": str(tmp_path), "NGINX_BIN": str(nginx)},
    )
    assert out.stdout.split() == [str(nginx), str(prefix / "etc" / "nginx" / "mime.types")], out.stderr


def test_no_root_never_reaches_a_sudo_call():
    """Every sudo in the installer sits behind a no-root guard or in a function
    the no-root path does not call."""
    for guard in (
        'if [ "$NO_ROOT" != 1 ]; then\n    command -v sudo',
        'if [ "$NO_ROOT" = 1 ]; then\n    log "No-root install: using the tools already on this machine',
        'if [ "$NO_ROOT" != 1 ] && node_too_old; then',
        '[ "$NO_ROOT" = 1 ] && npm_global=(npm install -g --prefix "$HOME/.local")',
        'docker_needs_sudo() { ! docker_is_rootless && ! id -nG | grep -qw docker && [ "$NO_ROOT" != 1 ]; }',
        "WITH_COMMAND_LOG=0   # auditd is root's",
    ):
        assert guard in TEXT, guard
    # A no-root box stays no-root on re-runs (the nightly update passes no flags).
    assert "grep -q '^INSTALL_NO_ROOT=1' \"$REPO/.env\"; then NO_ROOT=1" in TEXT
    assert "set_env INSTALL_NO_ROOT 1" in TEXT


def test_no_root_and_lan_installs_always_get_a_token():
    assert 'ensure_strong_token "a machine without root is treated as shared"' in TEXT
    lan = TEXT[TEXT.index('if [ -n "$LAN_HOSTS" ]; then'):]
    lan = lan[:lan.index("\nfi\n")]
    for line in ("set_env SIBLING_PORT_HOSTS", "set_env API_HOST 0.0.0.0", "set_env AI_CHAT_HOST 0.0.0.0", "ensure_strong_token"):
        assert line in lan
    # SHE-248: agents learn the box's address from APP_DOMAIN; left at localhost,
    # every link they write is dead from the laptop that opens the box.
    assert 'set_env APP_DOMAIN "${LAN_HOSTS%%,*}"' in lan


def test_units_are_pinned_to_the_machine_only_on_a_shared_home():
    block = TEXT[TEXT.index('if home_is_shared; then\n    log "This home folder is shared'):]
    block = block[:block.index("\nfi\n")]
    assert "ConditionHost=$(hostname)" in block
    # Never unconditionally: a renamed VPS must keep starting.
    assert TEXT.count("ConditionHost=$(hostname)") == 1
    assert "--move-here" in TEXT and "belongs to machine" in TEXT


def test_pinning_a_unit_puts_the_condition_in_its_unit_section(tmp_path):
    unit = tmp_path / "shellteam-api.service"
    unit.write_text((REPO / "deploy/systemd/shellteam-api.service").read_text())
    line = next(l.strip() for l in TEXT.splitlines() if "ConditionHost=$(hostname)" in l)
    subprocess.run(["bash", "-c", f'f="{unit}"; hostname() {{ echo devbox; }}; {line}'], check=True)
    lines = unit.read_text().splitlines()
    assert lines[lines.index("[Unit]") + 1] == "ConditionHost=devbox"
    assert unit.read_text().count("ConditionHost=") == 1


def test_rootless_docker_skips_the_group_the_firewall_and_the_internal_proxy():
    assert "docker_is_rootless && steel_extra+=(--no-internal-nginx)" in TEXT
    steel = (REPO / "deploy/browser/run-steel.sh").read_text()
    assert "--no-internal-nginx) entry_args+=(--no-nginx); shift ;;" in steel
    assert 'exec /app/api/entrypoint.sh "$@"' in steel
