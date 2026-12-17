"""SHE-238: phone replies need the persona module, and Settings can turn them off."""

import pytest

from api import config
from api.services import feature_keys


@pytest.fixture
def env_file(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    env.write_text("")
    monkeypatch.setenv("SHELLTEAM_ENV_FILE", str(env))
    monkeypatch.setenv("PHONE_REPLIES", "")
    return env


def test_core_install_never_on(monkeypatch, env_file):
    monkeypatch.setattr(config, "MODULES", frozenset())
    monkeypatch.setenv("PHONE_REPLIES", "on")
    assert feature_keys.capability_status()["phone_replies"] is False


def test_on_with_persona_and_off_in_settings(client, auth_header, monkeypatch, env_file):
    monkeypatch.setattr(config, "MODULES", frozenset({"persona"}))
    url = "/api/settings/phone-replies"
    assert client.get(url).status_code == 401
    assert client.get(url, headers=auth_header).json() == {"on": True, "available": True}
    assert client.post(url, json={"on": False}, headers=auth_header).json()["on"] is False
    assert "PHONE_REPLIES=off" in env_file.read_text()
    assert feature_keys.capability_status()["phone_replies"] is False
