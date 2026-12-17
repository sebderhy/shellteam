"""Private chats never feed memory (SHE-244).

A cockpit chat marked private (``"private": true`` in the tab file, with every
session id it ever had in ``sessionTrail``) is never read by the nightly job,
never found by memory search, and its agent cannot leave a memory note. It
still reads memory: only writing is off.
"""

import json
import subprocess
import sys
from pathlib import Path

import pytest

from api.services.memory import cli, nightly, notes, reading, search
from api.services.memory.store import memory_root
from tests.test_memory_nightly import Model, agent, owner, write_chat
from tests.test_memory_nightly import home as nightly_home  # noqa: F401  (fixture)

REPO = Path(__file__).resolve().parent.parent


def _tabs(home: Path, tabs: list[dict]) -> None:
    (home / ".claude-chat-tabs.json").write_text(json.dumps(tabs))


@pytest.fixture
def home(nightly_home, monkeypatch):
    monkeypatch.delenv(search.EXCLUDE_ENV, raising=False)
    monkeypatch.delenv("SHELLTEAM_PRIVATE", raising=False)
    write_chat(nightly_home, "shellteam", "public-chat", [
        owner("The heron box is the staging server."), agent("Noted.")])
    # Two sessions: the chat switched model once, so its first one counts too.
    write_chat(nightly_home, "shellteam", "private-before-switch", [
        owner("My heron diagnosis is confidential."), agent("Understood.")])
    write_chat(nightly_home, "shellteam", "private-now", [
        owner("More confidential heron details."), agent("Understood.")])
    _tabs(nightly_home, [
        {"id": 1, "sessionId": "public-chat", "cwd": str(nightly_home / "shellteam")},
        {"id": 2, "sessionId": "private-now", "private": True,
         "sessionTrail": ["private-before-switch", "private-now"], "cwd": str(nightly_home / "shellteam")},
    ])
    return nightly_home


def test_the_tab_file_names_every_session_of_a_private_chat(home):
    assert reading.private_sessions(home) == {"private-before-switch", "private-now"}


def test_the_night_never_reads_a_private_chat(home, monkeypatch):
    model = Model(monkeypatch)
    summary = nightly.run_night(home)
    text = model.read()
    assert "staging server" in text
    assert "confidential" not in text
    assert summary["read"]["conversations"] == 1 and summary["not_read"]["private"] == 2


def test_memory_search_never_finds_a_private_chat(home):
    said = [h.text for h in search.search(home, home / "shellteam", "heron")["conversations"]]
    assert said == ["the owner: The heron box is the staging server."]


def test_a_private_chat_cannot_leave_a_note(home, monkeypatch, capsys):
    monkeypatch.setenv("SHELLTEAM_PRIVATE", "1")
    monkeypatch.chdir(home / "shellteam")
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    assert cli.main(["note", "The heron box is confidential."]) == 2
    assert "private" in capsys.readouterr().err
    assert notes.load(memory_root(home)) == []


def test_a_private_chat_still_searches_memory(home, monkeypatch, capsys):
    monkeypatch.setenv("SHELLTEAM_PRIVATE", "1")
    monkeypatch.chdir(home / "shellteam")
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    assert cli.main(["search", "heron", "staging"]) == 0
    assert "staging server" in capsys.readouterr().out


def test_the_archive_hook_writes_nothing_for_a_private_chat(tmp_path):
    transcript = tmp_path / "t.jsonl"
    transcript.write_text(json.dumps({"type": "user", "message": {"content": "secret"}}) + "\n")
    hook = REPO / "computer" / "claude-config" / "hooks" / "precompact-archive.sh"
    env = {"HOME": str(tmp_path), "PATH": "/usr/bin:/bin", "SHELLTEAM_PRIVATE": "1"}
    subprocess.run(["bash", str(hook)], input=json.dumps({"transcript_path": str(transcript)}),
                   text=True, env=env, check=True)
    assert not (tmp_path / "conversations").exists()
