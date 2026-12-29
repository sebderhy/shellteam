# Google Gemini backs up voice, in and out (SHE-253)

**Context.** ElevenLabs credits ran out on 2026-12-25 with 16 days to go before
they renew. Voice notes and the mic both depend on that one key. The owner asked
for a cheap or free backup, then: only on a plan where his data is not used.

**Decision.** When ElevenLabs fails or has no key, `gemini-3.8-flash-lite-tts`
(voice Charon) reads notes and `gemini-transcribe-1` writes out the mic, with
`mode: smart` for dictation (no hesitations) and `verbatim` otherwise. One
optional key, `GEMINI_API_KEY`. The page says when the backup was used.

**Why these.** The owner compared four backup voices by ear and picked this one.
A one-minute note took 7 s, against 13 s for the full Flash voice, 14 s for
Kokoro and 37 s for Pocket TTS on the box (one run each, run together).
Transcription of a 40 s French recording took about 1 s, against 10 to 15 s for
Whisper large-v3-turbo on the box, which would also add a model of over 1 GB to
every install. Fireworks listed no voice model; Replicate had no free plan.

**Data.** Google's terms (read 2026-12-25): content sent on a paid plan is not
used to improve its products, and is logged for a limited time to detect abuse;
on the free plan it is used. Recordings are sent with `store: false`. ShellTeam
cannot read the plan from a key, so Settings, README and .env.example say it.

**Price.** Listed at $6 per million audio tokens until 2026-12-31 and $12 after,
at 25 tokens a second: about 1 cent, then 2 cents, for a one-minute note.

**Revisit when** ElevenLabs is dropped, Google changes those terms, or an owner
needs voice that never leaves the machine (Kokoro and Whisper worked).
