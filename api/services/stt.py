"""Speech-to-text via ElevenLabs Scribe v3.

Three ways to get there, checked in order:

1. **Own key** (`ELEVENLABS_API_KEY`) — direct call. Always wins when set.
2. **Managed relay** (`SHELLTEAM_RELAY_URL` + `SHELLTEAM_RELAY_TOKEN`) — for
   managed (ShellTeam Cloud) boxes: the box holds only a revocable, quota-capped
   relay token and the provider key never touches its disk. The relay exposes
   the same contract (`POST {url}/stt` multipart → `{"text": …}`).
3. **Google Gemini** (`GEMINI_API_KEY`): the backup when the first two are
   missing or fail, out of credits included (SHE-253).

Dictation (the cockpit mic, a feedback voice note) leaves out hesitations and
stutters. Anything else stays word for word: leaving them out also rewords the
speech slightly, which is wrong for a recorded meeting someone will quote.

None configured → a loud, actionable error. The backup is never silent: it logs
a warning, and the caller learns of it.
"""

import logging
import os
from dataclasses import dataclass

import httpx

from api.services import gemini_voice

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Transcript:
    text: str
    backup: bool = False  # written by Gemini, because the usual one could not


def _relay() -> tuple[str, str]:
    return (os.environ.get("SHELLTEAM_RELAY_URL", "").rstrip("/"),
            os.environ.get("SHELLTEAM_RELAY_TOKEN", ""))


def relay_configured() -> bool:
    """True when this box can transcribe through the managed relay (no own key
    needed). Feeds the cockpit's voice-input availability, so a managed box
    shows the mic exactly when transcription would actually work."""
    return all(_relay())


async def transcribe(audio_bytes: bytes, filename: str = "audio.mp3", content_type: str = "audio/mpeg",
                     *, dictation: bool = False) -> Transcript:
    """Write out a recording, with Gemini when ElevenLabs cannot."""
    key = os.environ.get("ELEVENLABS_API_KEY", "")
    try:
        if key:
            return Transcript(await _transcribe_direct(key, audio_bytes, filename, content_type, dictation))
        if relay_configured():
            return Transcript(await _transcribe_via_relay(*_relay(), audio_bytes, filename, content_type, dictation))
    except RuntimeError as e:
        if not gemini_voice.configured():
            raise
        log.warning("STT falls back to Gemini: %s", e)
        try:
            return Transcript(await gemini_voice.transcribe(audio_bytes, content_type, dictation=dictation), backup=True)
        except RuntimeError as backup_error:
            raise RuntimeError(f"{e}, and the backup too: {backup_error}")

    if gemini_voice.configured():
        return Transcript(await gemini_voice.transcribe(audio_bytes, content_type, dictation=dictation), backup=True)
    raise RuntimeError("Voice transcription needs an ElevenLabs API key — add it in Settings → Feature keys (no restart needed)")


async def _post(url: str, what: str, **request) -> httpx.Response:
    try:
        async with httpx.AsyncClient(timeout=120) as client:
            return await client.post(url, **request)
    except httpx.HTTPError as e:
        log.warning("%s unreachable: %s", what, type(e).__name__)
        raise RuntimeError(f"Speech-to-text failed ({type(e).__name__})")


async def _transcribe_direct(key: str, audio_bytes: bytes, filename: str, content_type: str,
                             dictation: bool) -> str:
    options = {"no_verbatim": "true", "tag_audio_events": "false"} if dictation else {}
    resp = await _post(
        "https://api.elevenlabs.io/v1/speech-to-text", "ElevenLabs STT",
        headers={"xi-api-key": key},
        files={"file": (filename, audio_bytes, content_type)},
        data={"model_id": "scribe_v3", **options},
    )

    if resp.status_code != 200:
        log.warning("ElevenLabs STT failed: %s %s", resp.status_code, resp.text[:200])
        raise RuntimeError(f"Speech-to-text failed (HTTP {resp.status_code})")

    return resp.json().get("text", "")


async def _transcribe_via_relay(relay_url: str, relay_token: str, audio_bytes: bytes,
                                filename: str, content_type: str, dictation: bool) -> str:
    resp = await _post(
        f"{relay_url}/stt", "STT relay",
        headers={"Authorization": f"Bearer {relay_token}"},
        files={"file": (filename, audio_bytes, content_type)},
        data={"dictation": "true"} if dictation else {},
    )

    if resp.status_code != 200:
        log.warning("STT relay failed: %s %s", resp.status_code, resp.text[:200])
        raise RuntimeError(f"Speech-to-text failed (relay HTTP {resp.status_code})")

    log.info("STT via managed relay ok (%d bytes)", len(audio_bytes))
    return resp.json().get("text", "")
