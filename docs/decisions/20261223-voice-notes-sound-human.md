# Voice notes should sound like a person (SHE-250)

**Context.** The owner found the cockpit's voice notes mechanical, and those of
a sister product very human. The differences, read in both codebases: that
product uses `eleven_v4`, stability 0.45 and similarity 0.8, the voice Koraly,
and asks its agent for "your words, as on the phone to someone you know, not
your written reply read out". The cockpit used `eleven_flash_v2_5`, no voice
settings, the voice Alexandre, and a longer instruction that still produced a
spoken report.

**Decision.** Same generation, settings and French voice, and a rewritten
instruction (`lib/phone-note.mjs`): start with what matters to the listener,
take a position, admit mistakes, tell it as a story, 1200 characters instead of
2000. The model is `eleven_v4_turbo`, not `eleven_v4`.

**Measured (2026-12-23), one note of about a minute, one run each.**
flash with Alexandre: 1.6 s, 606 credits. v4 with Koraly: 20 to 23 s, 2286. v4
turbo with Koraly: 6.1 s, 1143. v4 with Alexandre: 19 s, 1070: the voice Koraly
carries a surcharge of about 2.1. Audio is made on tap, so the 20 s would be
spent waiting. The same facts given to the same model with the old and the new
instruction (two cases) gave a report, then someone talking.

**Changed on 2026-12-25.** French goes back to Alexandre: Koraly's surcharge
doubled the price of a note, and the month's credits ran out. The owner chose.
Played notes are kept on the box, so a replay is free: about 7,000 of the 28,000
credits spent on notes in two days looked like replays.

**Not used.** Written audio tags like [sighs]: shown in the folded text, and a
model without tag support may read them out.

**Revisit when** the owner prefers `eleven_v4` by ear, the credits run out
before the month does, or notes sound like an act.
