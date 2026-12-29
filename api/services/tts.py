"""Text-to-speech via ElevenLabs — the voice half of the cockpit's audio replies.

The mirror image of [stt.py](stt.py): the same owner key (`ELEVENLABS_API_KEY`),
the same "add it in Settings" failure, one direction of travel apart. When
ElevenLabs cannot answer, [gemini_voice.py](gemini_voice.py) does (SHE-253).

Managed (relay) boxes are deliberately NOT covered: the relay contract stt.py
speaks exposes `/stt` only, so calling a `/tts` that may not exist there would
fail at the worst possible moment — mid-reply, on someone else's box. On a relay
box voice output stays off and says why.
"""

import hashlib
import json
import logging
import os
from dataclasses import dataclass
from pathlib import Path

import httpx

from api.services import gemini_voice

log = logging.getLogger(__name__)

# "River" — calm, neutral, informative. A cockpit reply is information, not
# performance, so the default voice is the one you can listen to for an hour.
DEFAULT_VOICE = "SAz9YHcvj6GT2YYXdXww"
# The expressive generation, in its real-time variant: a one-minute note is ready
# in about 6 s, against about 20 s for eleven_v4, at half the credits (measured,
# SHE-250). eleven_flash_v2_5 is faster still and sounded like a machine.
DEFAULT_MODEL = "eleven_v4_turbo"
# Stability under the 0.5 default: more range in the voice, less monotone.
VOICE_SETTINGS = {"stability": 0.45, "similarity_boost": 0.8}
# A voice keeps its own accent in any other language (ElevenLabs docs), and
# River is English: its French sounded Canadian to the owner (SHE-239). Native
# voices from the shared library, used by id; SHELLTEAM_TTS_VOICE_<LANG> wins.
NATIVE_VOICES = {
    "fr": "gP52hjM48hyNoVCbizxO",  # Alexandre: calm, warm, Parisian; no credit surcharge
}

# Spend guard, not a UX limit: the cockpit already trims a reply to something
# listenable before it gets here (lib/speakable.mjs). Anything this long means a
# caller lost the plot, and a quiet 60k-character synthesis would eat a fifth of
# a month's quota without anyone noticing.
MAX_CHARS = 5000

# Notes already paid for (SHE-252): pressing play again must not buy them again.
SPEECH_DIR = Path.home() / ".shellteam" / "speech"
SPEECH_MAX_BYTES = 200 * 1024 * 1024  # about 150 one-minute notes; the oldest played go first


def voice_id(language: str = "") -> str:
    """The voice for `language` (a two-letter code, or '' when unknown)."""
    if language:
        chosen = os.environ.get(f"SHELLTEAM_TTS_VOICE_{language.upper()}", "").strip()
        if chosen or language in NATIVE_VOICES:
            return chosen or NATIVE_VOICES[language]
    return os.environ.get("SHELLTEAM_TTS_VOICE", "").strip() or DEFAULT_VOICE


def model_id() -> str:
    return os.environ.get("SHELLTEAM_TTS_MODEL", "").strip() or DEFAULT_MODEL


@dataclass(frozen=True)
class Speech:
    audio: bytes
    backup: bool = False  # read by Gemini, because ElevenLabs could not

    @property
    def media_type(self) -> str:
        return "audio/wav" if self.backup else "audio/mpeg"


def _kept_file(suffix: str, *spoken) -> Path:
    """Where this exact speech is kept: any change of text or voice is another file."""
    return SPEECH_DIR / f"{hashlib.sha256(json.dumps(spoken, sort_keys=True).encode()).hexdigest()}{suffix}"


def _keep(file: Path, audio: bytes) -> None:
    SPEECH_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    part = file.with_suffix(".part")
    part.touch(mode=0o600)
    part.write_bytes(audio)
    part.replace(file)
    kept = sorted((f for f in SPEECH_DIR.iterdir() if f.suffix in (".mp3", ".wav")), key=lambda f: f.stat().st_mtime, reverse=True)
    total = 0
    for old in kept:
        total += old.stat().st_size
        if total > SPEECH_MAX_BYTES and old != file:
            old.unlink()


async def synthesize(text: str, language: str = "", *, keep: bool = False) -> Speech:
    """Speak `text` with the owner's ElevenLabs key, or with Gemini when that fails.

    With `keep`, the audio stays on the box and the same speech is free next
    time. Off by default: a private chat must leave nothing behind (SHE-244).
    """
    voice, model = voice_id(language), model_id()
    file = _kept_file(".mp3", text, language, voice, model, VOICE_SETTINGS)
    backup_file = _kept_file(".wav", text, gemini_voice.VOICE, gemini_voice.SPEECH_MODEL)
    for kept in (file, backup_file) if keep else ():
        if kept.is_file():
            kept.touch()
            log.info("TTS replayed from the box: %d chars, nothing spent", len(text))
            return Speech(kept.read_bytes(), backup=kept == backup_file)

    key = os.environ.get("ELEVENLABS_API_KEY", "")
    if not key and not gemini_voice.configured():
        raise RuntimeError(
            "Spoken replies need an ElevenLabs API key — add it in Settings → Feature keys (no restart needed)"
        )
    if not text.strip():
        raise ValueError("Nothing to speak")
    if len(text) > MAX_CHARS:
        raise ValueError(f"Text is {len(text)} characters; the spoken-reply limit is {MAX_CHARS}")

    speech = await _speak(key, text, language, voice, model)
    if keep:
        _keep(backup_file if speech.backup else file, speech.audio)
    return speech


async def _speak(key: str, text: str, language: str, voice: str, model: str) -> Speech:
    if not key:
        return Speech(await gemini_voice.speak(text), backup=True)
    try:
        return Speech(await _elevenlabs(key, text, language, voice, model))
    except RuntimeError as e:
        if not gemini_voice.configured():
            raise
        log.warning("TTS falls back to Gemini: %s", e)
        try:
            return Speech(await gemini_voice.speak(text), backup=True)
        except RuntimeError as backup_error:
            raise RuntimeError(f"{e}, and the backup too: {backup_error}")


async def _elevenlabs(key: str, text: str, language: str, voice: str, model: str) -> bytes:
    try:
        async with httpx.AsyncClient(timeout=120) as client:
            resp = await client.post(
                f"https://api.elevenlabs.io/v1/text-to-speech/{voice}",
                headers={"xi-api-key": key},
                params={"output_format": "mp3_44100_128"},
                json={"text": text, "model_id": model, "voice_settings": VOICE_SETTINGS,
                      **({"language_code": language} if language else {})},
            )
    except httpx.HTTPError as e:
        log.warning("ElevenLabs TTS unreachable: %s", type(e).__name__)
        raise RuntimeError(f"Speech synthesis failed ({type(e).__name__})")

    if resp.status_code != 200:
        log.warning("ElevenLabs TTS failed: %s %s", resp.status_code, resp.text[:200])
        raise RuntimeError(f"Speech synthesis failed (HTTP {resp.status_code})")

    log.info(
        "TTS ok: %d chars -> %d bytes (voice=%s model=%s language=%s)",
        len(text), len(resp.content), voice, model, language or "?",
    )
    return resp.content
