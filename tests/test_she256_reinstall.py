"""SHE-256: re-running the installer over a live install. From a real no-root
upgrade (home on NFS, old system Node): the re-run refused a machine it was
already running on, then broke node_modules under the running cockpit."""

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
TEXT = (REPO / "install.sh").read_text()
HELPERS = """set -euo pipefail
log()  { echo "log: $*"; }
warn() { echo "warn: $*" >&2; }
die()  { echo "die: $*" >&2; exit 1; }
"""


def _function(name):
    m = re.search(rf"^{name}\(\) \{{.*?^\}}$", TEXT, re.M | re.S)
    assert m, f"{name}() not found in install.sh"
    return m.group(0)


def _bash(script, **env):
    return subprocess.run(["bash", "-c", HELPERS + script], capture_output=True, text=True, timeout=60,
                          env={**os.environ, **{k: str(v) for k, v in env.items()}})


def _script(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"#!/bin/sh\n{body}\n")
    path.chmod(0o755)
    return path


def _unit(home, node):
    unit = home / ".config/systemd/user/shellteam-ai-chat.service"
    unit.parent.mkdir(parents=True)
    unit.write_text(f"[Service]\nExecStart={node} /x/server.mjs\n")


# The real check runs `node -e`; these stand-ins answer it as an old or a new Node.
OLD, NEW = "exit 1", "exit 0"


def _node_after(home, path_node):
    fns = _function("node_too_old") + "\n" + _function("use_recorded_node")
    return _bash(f"{fns}\nuse_recorded_node\ncommand -v node", HOME=home, PATH=f"{path_node.parent}:/usr/bin:/bin")


@pytest.fixture
def nodes(tmp_path):
    # node_too_old exits 1 ("not too old") for a good Node, 0 for an old one.
    return _script(tmp_path / "sys/node", NEW), _script(tmp_path / "opt/node", OLD)


def test_a_rerun_uses_the_node_the_services_already_run(tmp_path, nodes):
    system, recorded = nodes
    _unit(tmp_path, recorded)
    r = _node_after(tmp_path, system)
    assert r.returncode == 0, r.stderr
    assert r.stdout.splitlines()[-1] == str(recorded)


def test_a_good_node_in_path_wins_and_a_recorded_one_that_is_old_is_not_used(tmp_path, nodes):
    old, good = nodes
    _unit(tmp_path, old)
    assert _node_after(tmp_path, good).stdout.splitlines()[-1] == str(good)
    other_old = _script(tmp_path / "sys2/node", NEW)
    assert _node_after(tmp_path, other_old).stdout.splitlines()[-1] == str(other_old)


def test_no_root_install_accepts_an_old_system_node_when_the_recorded_one_is_good(tmp_path):
    """The whole installer, read-only: the case that was refused."""
    real = shutil.which("node")
    if not real or not (shutil.which("nginx") or Path("/usr/sbin/nginx").exists()):
        pytest.skip("needs node and nginx")
    old = _script(tmp_path / "sys/node", '[ "$1" = -v ] && echo v20.13.1; exit 0')
    _unit(tmp_path, real)
    env = {**os.environ, "HOME": str(tmp_path), "PATH": f"{old.parent}:/usr/bin:/bin:/usr/sbin"}
    r = subprocess.run(["bash", str(REPO / "install.sh"), "--no-root", "--plan"],
                       capture_output=True, text=True, timeout=60, env=env)
    assert "Node.js 22.19" not in r.stderr, r.stderr


def _deps(tmp_path, npm):
    repo = tmp_path / "repo"
    chat = repo / "computer/ai-chat"
    # A folder nothing can be deleted from, but whose parent can be renamed:
    # what an open file on NFS does to node-pty/build/Release.
    held = chat / "node_modules/node-pty/build/Release"
    held.mkdir(parents=True)
    (held / "pty.node").write_text("old")
    for f in ("package.json", "package-lock.json"):
        (chat / f).write_text("{}")
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    shutil.copy(REPO / ".gitignore", repo / ".gitignore")
    subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
    held.chmod(0o555)
    _script(tmp_path / "bin/npm", npm)
    fns = "\n".join(_function(f) for f in ("remove_old_cockpit_deps", "install_cockpit_deps"))
    r = _bash(f'REPO="{repo}"\n{fns}\ninstall_cockpit_deps', PATH=f"{tmp_path}/bin:/usr/bin:/bin")
    status = subprocess.run(["git", "-C", str(repo), "status", "--porcelain"], capture_output=True, text=True).stdout
    for d in repo.rglob("Release"):
        d.chmod(0o755)
    return r, chat, status


def test_new_dependencies_never_need_the_running_cockpits_files_deleted(tmp_path):
    r, chat, status = _deps(tmp_path, "mkdir -p node_modules/ws && echo new > node_modules/ws/v")
    assert r.returncode == 0, r.stderr
    assert (chat / "node_modules/ws/v").read_text() == "new\n"
    assert not (chat / "node_modules/node-pty").exists()
    # What could not be deleted is set aside, and does not look like an edit of
    # the checkout (that blocks the nightly update).
    assert list(chat.glob(".npm-old.*/node_modules/node-pty/build/Release/pty.node"))
    assert "??" not in status


def test_a_failed_npm_leaves_the_running_cockpits_dependencies_whole(tmp_path):
    r, chat, status = _deps(tmp_path, "mkdir -p node_modules/ws; exit 1")
    assert r.returncode == 1
    assert (chat / "node_modules/node-pty/build/Release/pty.node").read_text() == "old"
    assert not list(chat.glob(".npm-*")) and "??" not in status


def test_lan_host_keeps_the_names_of_an_earlier_run():
    fn = _function("merge_host_names")
    out = lambda *a: _bash(f"{fn}\nmerge_host_names {' '.join(repr(x) for x in a)}").stdout
    assert out("devbox", "devbox,devbox.corp.example") == "devbox,devbox.corp.example"
    assert out("new,devbox", "devbox,old") == "new,devbox,old"
    assert out("devbox", "") == "devbox"
    assert re.search(r'merge_host_names "\$LAN_HOSTS" "\$\(env_val SIBLING_PORT_HOSTS\)"', TEXT)


def test_a_failed_tool_says_the_command_that_works_on_this_machine():
    fn = _function("npm_global_command")
    assert _bash(f"NO_ROOT=1\n{fn}\nnpm_global_command").stdout == "npm install -g --prefix ~/.local"
    assert _bash(f"NO_ROOT=0\n{fn}\nnpm_global_command").stdout == "sudo npm install -g"
    assert "(sudo npm install -g <pkg>)" not in TEXT


@pytest.mark.parametrize("docker, said", [
    ("case \"$2\" in inspect) exit 1 ;; create) echo 'cannot restrict inter-container communication: please ensure that br_netfilter kernel module is loaded' >&2; exit 1 ;; esac", True),
    ("case \"$2\" in inspect) exit 1 ;; esac", False),
    ("[ \"$2\" = inspect ] && echo false", False),
])
def test_a_browser_that_cannot_start_is_said_first_with_what_to_ask_it_for(tmp_path, docker, said):
    _script(tmp_path / "docker", docker)
    fn = _function("warn_if_browser_cannot_start")
    r = _bash(f"{fn}\nwarn_if_browser_cannot_start", PATH=f"{tmp_path}:/usr/bin:/bin")
    assert r.returncode == 0, r.stderr   # the rest of ShellTeam installs without it
    assert ("modprobe br_netfilter" in r.stderr) is said
