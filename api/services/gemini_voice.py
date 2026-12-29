"""Google Gemini as the backup for voice, in and out (SHE-253).

Used by [tts.py](tts.py) and [stt.py](stt.py) when ElevenLabs cannot answer (out
of credits, down) or has no key. One key, `GEMINI_API_KEY`, covers both.

What is sent is the text of a voice note, or the recording from the mic. On a
paid Google plan it is not used to improve Google's products; on the free plan
it is (https://ai.google.dev/gemini-api/terms, read 2026-12-25). A key does not
say which plan it is on, so Settings says it next to the key.
"""

import base64
import logging
import os

import httpx

log = logging.getLogger(__name__)

API = "https://generativelanguage.googleapis.com/v1beta"
SPEECH_MODEL = "gemini-3.8-flash-lite-tts"  # a one-minute note in about 7 s
VOICE = "Charon"  # speaks every language the model does; picked by ear, in French
TRANSCRIBE_MODEL = "gemini-transcribe-1"


def configured() -> bool:
    return bool(os.environ.get("GEMINI_API_KEY"))


async def _post(path: str, body: dict, what: str) -> dict:
    resp = await _send(path, body, what)
    if resp.status_code == 400 and "location is not supported" in resp.text:
        # Google places some IPv6 ranges in the wrong country: a server in France
        # was refused over IPv6 and served over IPv4 (measured, 2026-12-25). Only
        # then, because a set transport skips the owner's HTTPS_PROXY.
        log.info("Gemini %s: location refused, trying once more over IPv4", what)
        resp = await _send(path, body, what, transport=httpx.AsyncHTTPTransport(local_address="0.0.0.0"))
    if resp.status_code != 200:
        log.warning("Gemini %s failed: %s %s", what, resp.status_code, " ".join(resp.text.split())[:400])
        raise RuntimeError(f"Google Gemini failed (HTTP {resp.status_code})")
    return resp.json()


async def _send(path: str, body: dict, what: str, **client_options) -> httpx.Response:
    try:
        async with httpx.AsyncClient(timeout=120, **client_options) as client:
            return await client.post(f"{API}/{path}", json=body,
                                     headers={"x-goog-api-key": os.environ["GEMINI_API_KEY"]})
    except httpx.HTTPError as e:
        log.warning("Gemini %s unreachable: %s", what, type(e).__name__)
        raise RuntimeError(f"Google Gemini could not be reached ({type(e).__name__})")


async def speak(text: str) -> bytes:
    """Speak `text`. Returns WAV bytes."""
    data = await _post(f"models/{SPEECH_MODEL}:generateContent", {
        "contents": [{"parts": [{"text": text}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": VOICE}}},
        },
    }, "speech")
    # A refused text answers 200 with no audio in it.
    parts = (data.get("candidates") or [{}])[0].get("content", {}).get("parts", [])
    audio = b"".join(base64.b64decode(p["inlineData"]["data"]) for p in parts if "inlineData" in p)
    if not audio.startswith(b"RIFF"):
        log.warning("Gemini speech returned no playable audio (%d bytes)", len(audio))
        raise RuntimeError("Google Gemini returned no audio")
    log.info("Gemini speech ok: %d chars -> %d bytes", len(text), len(audio))
    return audio


async def transcribe(audio_bytes: bytes, content_type: str, *, dictation: bool) -> str:
    """Write out a recording; `dictation` leaves out hesitations and stutters."""
    data = await _post("interactions", {
        "model": TRANSCRIBE_MODEL,
        "store": False,
        "input": [{
            "type": "audio",
            "data": base64.b64encode(audio_bytes).decode(),
            # A browser says "audio/webm;codecs=opus"; the API takes the bare type.
            "mime_type": content_type.split(";")[0].strip(),
        }],
        "generation_config": {"transcription_config": {"mode": "smart" if dictation else "verbatim"}},
    }, "transcription")
    text = "".join(c.get("text", "") for step in data.get("steps", []) if step.get("type") == "model_output"
                   for c in step.get("content", []))
    log.info("Gemini transcription ok: %d bytes -> %d chars", len(audio_bytes), len(text))
    return text
