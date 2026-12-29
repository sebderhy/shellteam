"""SHE-253: ElevenLabs ran out of credits for two weeks, and voice notes and the
mic both stopped. Google Gemini takes over, visibly."""

import base64
import json
import os

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from api.main import app
from api.services import tts

ELEVEN = r"https://api\.elevenlabs\.io/.*"
SPEECH = r"https://generativelanguage\.googleapis\.com/v1beta/models/gemini-3\.8-flash-lite-tts:generateContent"
WRITE = "https://generativelanguage.googleapis.com/v1beta/interactions"
WAV = b"RIFF....WAVE"
SPOKEN = {"candidates": [{"content": {"parts": [{"inlineData": {"data": base64.b64encode(WAV).decode()}}]}}]}
WRITTEN = {"steps": [{"type": "model_output", "content": [{"type": "text", "text": "Bonjour."}]}]}
OUT_OF_CREDITS = httpx.Response(401, json={"detail": {"status": "quota_exceeded"}})
HEADERS = {"Authorization": f"Bearer {os.environ['SHELLTEAM_AI_TOKEN']}", "X-Shellteam-User-Id": "u"}


@pytest.fixture(autouse=True)
def keys(monkeypatch, tmp_path):
    monkeypatch.setattr(tts, "SPEECH_DIR", tmp_path / "speech")
    for name in ("SHELLTEAM_RELAY_URL", "SHELLTEAM_RELAY_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("ELEVENLABS_API_KEY", "el-key")
    monkeypatch.setenv("GEMINI_API_KEY", "g-key")


def speak(**body):
    with TestClient(app) as client:
        return client.post("/internal/ai/tts", json={"text": "Bonjour.", "language": "fr", **body}, headers=HEADERS)


def write_out(**form):
    with TestClient(app) as client:
        return client.post("/internal/ai/stt", files={"file": ("n.webm", b"audio", "audio/webm;codecs=opus")},
                           data=form, headers=HEADERS)


@respx.mock
@pytest.mark.parametrize("failure", [{"return_value": OUT_OF_CREDITS}, {"side_effect": httpx.ConnectError("down")}])
def test_the_backup_reads_the_note_and_says_it_did(failure):
    respx.post(url__regex=ELEVEN).mock(**failure)
    route = respx.post(url__regex=SPEECH).mock(return_value=httpx.Response(200, json=SPOKEN))
    resp = speak()
    assert (resp.status_code, resp.content) == (200, WAV)
    assert resp.headers["content-type"] == "audio/wav"
    assert resp.headers["x-speech-backup"] == "1"
    assert route.calls.last.request.headers["x-goog-api-key"] == "g-key"


@respx.mock
def test_elevenlabs_stays_first():
    respx.post(url__regex=ELEVEN).mock(return_value=httpx.Response(200, content=b"mp3"))
    backup = respx.post(url__regex=SPEECH)
    resp = speak()
    assert resp.content == b"mp3" and "x-speech-backup" not in resp.headers
    assert not backup.called


@respx.mock
def test_a_replay_of_the_backup_voice_is_free_too():
    first = respx.post(url__regex=ELEVEN).mock(return_value=OUT_OF_CREDITS)
    backup = respx.post(url__regex=SPEECH).mock(return_value=httpx.Response(200, json=SPOKEN))
    speak(keep=True)
    again = speak(keep=True)
    assert again.content == WAV and again.headers["content-type"] == "audio/wav"
    assert (first.call_count, backup.call_count) == (1, 1)


@respx.mock
@pytest.mark.parametrize("answer", [httpx.Response(402, text="no credit"), httpx.Response(200, json={"candidates": []})])
def test_when_both_fail_the_error_names_both(answer):
    respx.post(url__regex=ELEVEN).mock(return_value=OUT_OF_CREDITS)
    respx.post(url__regex=SPEECH).mock(return_value=answer)
    resp = speak()
    assert resp.status_code == 502
    assert "HTTP 401" in resp.json()["detail"] and "Google Gemini" in resp.json()["detail"]


@respx.mock
@pytest.mark.parametrize("dictation,mode", [("true", "smart"), ("false", "verbatim")])
def test_the_backup_writes_out_the_mic(dictation, mode):
    respx.post(url__regex=ELEVEN).mock(return_value=OUT_OF_CREDITS)
    route = respx.post(WRITE).mock(return_value=httpx.Response(200, json=WRITTEN))
    resp = write_out(dictation=dictation)
    assert resp.json() == {"text": "Bonjour.", "language_code": "", "backup": True}
    sent = json.loads(route.calls.last.request.content)
    assert sent["generation_config"]["transcription_config"]["mode"] == mode
    assert sent["store"] is False, "Google must not keep the recording as a stored interaction"
    assert sent["input"][0]["mime_type"] == "audio/webm"


@respx.mock
def test_the_google_key_alone_is_enough(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "")
    respx.post(url__regex=SPEECH).mock(return_value=httpx.Response(200, json=SPOKEN))
    respx.post(WRITE).mock(return_value=httpx.Response(200, json=WRITTEN))
    assert speak().content == WAV
    assert write_out().json()["text"] == "Bonjour."


@respx.mock
def test_a_misplaced_ipv6_address_is_tried_again_over_ipv4(monkeypatch):
    """Found live: Google refused the box's IPv6 address and accepted its IPv4 one."""
    from api.services import gemini_voice

    bound = []
    real = httpx.AsyncHTTPTransport
    monkeypatch.setattr(gemini_voice.httpx, "AsyncHTTPTransport",
                        lambda **kw: bound.append(kw.get("local_address")) or real(**kw))
    refused = httpx.Response(400, json={"error": {"message": "User location is not supported for the API use."}})
    respx.post(url__regex=ELEVEN).mock(return_value=OUT_OF_CREDITS)
    route = respx.post(url__regex=SPEECH).mock(side_effect=[refused, httpx.Response(200, json=SPOKEN)])
    assert speak().content == WAV
    assert route.call_count == 2 and "0.0.0.0" in bound


@respx.mock
def test_a_country_google_refuses_is_an_error_not_a_loop():
    refused = httpx.Response(400, json={"error": {"message": "User location is not supported for the API use."}})
    respx.post(url__regex=ELEVEN).mock(return_value=OUT_OF_CREDITS)
    route = respx.post(url__regex=SPEECH).mock(return_value=refused)
    assert speak().status_code == 502
    assert route.call_count == 2
