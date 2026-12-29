"""Proxy endpoints for AI tools (STT + the Fireworks proxy for Pi).

Keys stay on the host — in-box tools authenticate with per-user HMAC tokens.
"""

import json
import logging
import os

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from api.services.internal_auth import verify_token
from api.services.ratelimit import RateLimiter
from api.services import browser_backup, feature_keys, stt, tts

log = logging.getLogger(__name__)
router = APIRouter(prefix="/internal/ai", tags=["ai-tools"])

# --- Auth + rate limit ---

_bearer = HTTPBearer()
_ai_limit = RateLimiter(rate=50, period=86400, key="user")  # 50 req/day per user


async def _verify_token(
    request: Request,
    creds: HTTPAuthorizationCredentials = Depends(_bearer),
) -> None:
    user_id = request.headers.get("X-Shellteam-User-Id", "").strip()
    if not user_id or not verify_token(creds.credentials, user_id):
        raise HTTPException(status_code=401, detail="Invalid token")
    # Set user_id for per-user rate limiting
    request.state.rate_limit_user_id = user_id


async def _verify_stt_token(
    request: Request,
    creds: HTTPAuthorizationCredentials = Depends(_bearer),
) -> None:
    """Auth for the voice routes (/stt, /status): the in-box token, or — org
    module — a per-guest scoped STT capability token.

    Employee cockpits deliberately never hold the master ``SHELLTEAM_AI_TOKEN``
    (it unlocks every /internal/ai capability on the owner's keys, including the
    Fireworks proxy). Voice input is the one AI capability they DO get, so it
    rides its own token, per the one-token-one-capability rule. The Fireworks
    routes keep ``_verify_token`` and never accept it.
    """
    user_id = request.headers.get("X-Shellteam-User-Id", "").strip()
    if user_id and verify_token(creds.credentials, user_id):
        request.state.rate_limit_user_id = user_id
        return
    raise HTTPException(status_code=401, detail="Invalid token")


def _require_env_key(var: str) -> str:
    """Return the provider key from the environment or fail with a clear 503."""
    key = os.environ.get(var, "")
    if not key:
        raise HTTPException(status_code=503, detail=f"{var} not configured")
    return key


# --- Availability status (cockpit polls this instead of stale process env) ---


@router.get("/status", dependencies=[Depends(_verify_stt_token)])
async def ai_status(request: Request) -> dict:
    """Which key-gated AI capabilities this box has RIGHT NOW.

    Read from os.environ at request time so a key saved via the dashboard
    (Settings → Feature keys) flips availability without any restart. No rate
    limit beyond auth — the cockpit polls this to keep its status live. The
    key→capability mapping lives ONLY in feature_keys.FEATURE_KEYS.

    A guest STT token sees only the ``stt`` flag: its holder's single
    capability. Everything else reads false in their cockpit, which is also
    the truth — the other capabilities are not lent to them.
    """
    status = feature_keys.capability_status()
    if getattr(request.state, "stt_guest", ""):
        return {"stt": status.get("stt", False)}
    return status


# --- Speech-to-text (cockpit voice input) ---


@router.post("/stt", dependencies=[Depends(_verify_stt_token), Depends(_ai_limit)])
async def speech_to_text(file: UploadFile = File(...), dictation: bool = Form(False)):
    """Transcribe audio. Returns JSON {text, language_code, backup}; `backup` when Gemini wrote it."""
    audio_bytes = await file.read()
    try:
        transcript = await stt.transcribe(
            audio_bytes,
            filename=file.filename or "audio.mp3",
            content_type=file.content_type or "audio/mpeg",
            dictation=dictation,
        )
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e))
    return {"text": transcript.text, "language_code": "", "backup": transcript.backup}


# --- Text-to-speech (cockpit spoken replies) ---
#
# Its own budget rather than _ai_limit's 50/day: voice INPUT is something you
# do a few times a day, voice OUTPUT happens once per assistant turn, so
# sharing a counter would silence replies mid-afternoon. The real spend
# backstop is the character cap in tts.py plus the ElevenLabs plan itself.
_tts_limit = RateLimiter(rate=300, period=86400, key="user")


class SpeakRequest(BaseModel):
    text: str
    # The language the text is in, when the writer said (SHE-239): picks a voice
    # native to it. A code, never free text: it ends up in an env var name.
    language: str = Field("", pattern=r"^([a-z]{2})?$")
    # Keep the audio on the box so playing it again is free (SHE-252).
    keep: bool = False


@router.post("/tts", dependencies=[Depends(_verify_token), Depends(_tts_limit)])
async def text_to_speech(req: SpeakRequest):
    """Speak text with the owner's ElevenLabs key. Returns raw MP3 bytes, or WAV
    with `X-Speech-Backup: 1` when Gemini read it instead.

    Deliberately behind ``_verify_token``, not ``_verify_stt_token``: a guest's
    scoped voice token buys exactly one capability (transcription), and spending
    the owner's synthesis quota is a different one. Granting voice output to
    employees means adding a token for it, never widening this one.
    """
    try:
        speech = await tts.synthesize(req.text, req.language, keep=req.keep)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e))
    return Response(content=speech.audio, media_type=speech.media_type,
                    headers={"X-Speech-Backup": "1"} if speech.backup else None)


# --- The backup browser (SHE-232) ---
# The cockpit asks for a Browser Use browser when an agent is refused by a
# site; the key stays here. Master in-box token only, like /tts.


@router.post("/browser-backup", dependencies=[Depends(_verify_token)])
async def start_browser_backup():
    try:
        return await browser_backup.start()
    except browser_backup.NotConfigured as e:
        raise HTTPException(status_code=409, detail=str(e))
    except browser_backup.Refused as e:
        raise HTTPException(status_code=502, detail=str(e))


@router.post("/browser-backup/{browser_id}/stop", dependencies=[Depends(_verify_token)])
async def stop_browser_backup(browser_id: str):
    try:
        return await browser_backup.stop(browser_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Not a browser id")
    except browser_backup.NotConfigured as e:
        raise HTTPException(status_code=409, detail=str(e))
    except browser_backup.Refused as e:
        raise HTTPException(status_code=502, detail=str(e))


# --- Fireworks proxy (the Pi family) ---
#
# Pi runs on the box and never sees FIREWORKS_API_KEY.
# Its launch-layer extension (computer/pi-layer/shellteam.ts) points an
# OpenAI-compatible provider at these endpoints with a per-user HMAC
# bearer; we swap in the real Fireworks key server-side. This means every user
# gets a working coding agent without bringing their own credentials.

FIREWORKS_UPSTREAM = "https://api.fireworks.ai/inference/v1"
# The set of upstream model ids we forward is the catalog's Pi models
# (config/models.json → api/services/model_catalog.py). Add a Fireworks model
# there + restart the API to allowlist it — no code change here.
from api.services.model_catalog import fireworks_allowlist

# Explicit budgets for every Fireworks upstream call — never an unbounded
# client. `read` is the inter-chunk budget: streaming turns legitimately stay
# open for minutes, but 300s with zero bytes from upstream means it is dead —
# a stalled upstream must not hold sockets/tasks forever.
FIREWORKS_TIMEOUT = httpx.Timeout(connect=10, read=120, write=30, pool=10)
FIREWORKS_STREAM_TIMEOUT = httpx.Timeout(connect=10, read=300, write=30, pool=10)

# Per-owner daily turn cap: a guardrail against a runaway local agent spending
# through the owner's Fireworks key.
_fireworks_limit = RateLimiter(rate=200, period=86400, key="user")


def _fireworks_key() -> str:
    return _require_env_key("FIREWORKS_API_KEY")


def _log_fireworks_usage(user_id: str, model: str, usage: dict | None) -> None:
    """Emit a single INFO line per turn so we can attribute spend per user.

    Hook for future $/day enforcement — aggregate these records offline or via Redis counter.
    """
    if not usage:
        log.warning("fireworks: no usage reported user_id=%s model=%s", user_id, model)
        return
    prompt = usage.get("prompt_tokens") or 0
    completion = usage.get("completion_tokens") or 0
    total = usage.get("total_tokens") or (prompt + completion)
    log.info(
        "fireworks user_id=%s model=%s prompt_tokens=%d completion_tokens=%d total_tokens=%d",
        user_id, model, prompt, completion, total,
    )


@router.post("/fireworks/v1/chat/completions", dependencies=[Depends(_verify_token), Depends(_fireworks_limit)])
async def fireworks_chat_completions(request: Request):
    """Proxy POST to Fireworks /v1/chat/completions, substituting our API key.

    Forwards streaming (SSE) and non-streaming responses unchanged, but enforces
    a model allowlist and attributes token usage to the calling user.
    """
    user_id = request.headers.get("X-Shellteam-User-Id", "").strip()

    body_bytes = await request.body()
    try:
        body = json.loads(body_bytes)
    except json.JSONDecodeError:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    model = body.get("model", "")
    if model not in fireworks_allowlist():
        log.warning("fireworks: rejected non-allowlisted model user_id=%s model=%s", user_id, model)
        raise HTTPException(status_code=400, detail=f"Model '{model}' is not allowed")

    # Force include_usage so we always get accounting on streaming turns.
    is_stream = bool(body.get("stream"))
    if is_stream:
        body.setdefault("stream_options", {})["include_usage"] = True

    upstream_headers = {
        "Authorization": f"Bearer {_fireworks_key()}",
        "Content-Type": "application/json",
        "Accept": "text/event-stream" if is_stream else "application/json",
    }

    if not is_stream:
        async with httpx.AsyncClient(timeout=FIREWORKS_TIMEOUT) as client:
            resp = await client.post(
                f"{FIREWORKS_UPSTREAM}/chat/completions",
                json=body,
                headers=upstream_headers,
            )
        if resp.status_code != 200:
            log.warning(
                "fireworks: upstream error user_id=%s status=%d body=%s",
                user_id, resp.status_code, resp.text[:300],
            )
            return Response(
                content=resp.content,
                status_code=resp.status_code,
                media_type=resp.headers.get("content-type", "application/json"),
            )
        data = resp.json()
        _log_fireworks_usage(user_id, model, data.get("usage"))
        return data

    # Streaming: passthrough SSE chunks while tail-parsing the last usage chunk.
    client = httpx.AsyncClient(timeout=FIREWORKS_STREAM_TIMEOUT)

    async def relay():
        last_data_chunk: str | None = None
        try:
            async with client.stream(
                "POST",
                f"{FIREWORKS_UPSTREAM}/chat/completions",
                json=body,
                headers=upstream_headers,
            ) as upstream:
                if upstream.status_code != 200:
                    err = await upstream.aread()
                    log.warning(
                        "fireworks: upstream stream error user_id=%s status=%d body=%s",
                        user_id, upstream.status_code, err[:300],
                    )
                    yield err
                    return
                async for line in upstream.aiter_lines():
                    if line.startswith("data: "):
                        payload = line[6:].strip()
                        if payload and payload != "[DONE]":
                            last_data_chunk = payload
                    yield (line + "\n").encode()
        finally:
            await client.aclose()
            if last_data_chunk:
                try:
                    parsed = json.loads(last_data_chunk)
                    _log_fireworks_usage(user_id, model, parsed.get("usage"))
                except json.JSONDecodeError:
                    pass

    return StreamingResponse(relay(), media_type="text/event-stream")


@router.get("/fireworks/v1/models", dependencies=[Depends(_verify_token)])
async def fireworks_models():
    """Return the allowlisted Fireworks models (not a full upstream list)."""
    return {
        "object": "list",
        "data": [{"id": m, "object": "model", "owned_by": "fireworks"} for m in sorted(fireworks_allowlist())],
    }
