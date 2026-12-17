# Decision: a message sent from a phone asks for a short reply and a voice note (SHE-238)

- **Date:** 2026-12-03
- **Status:** Implemented
- **Deciders:** Seb (what), Claude (how)

## Context

In the box's usage count (19 days, from 4 Nov 2026), 368 of 938 messages came
from a phone-width screen, and all 116 mic taps. The "read replies out loud"
button recorded none: a mode to remember to turn on is not used.

## Decision

1. **Only with the persona module** (`--full`), and then on by default, with a
   switch in Settings (`PHONE_REPLIES`). A minimal install is only a UX overlay
   on the agents: it adds nothing to a message.
2. **The page says where a message was sent from; the server adds the note.**
   An older server ignores the field, an unknown flag adds nothing, and the
   cockpit's history keeps what the owner typed. Works the same for every agent.
   Slash commands are left alone: the note would become their arguments.
3. **The note shortens the reply, not the work**, and says never to drop a
   failure or a doubt to be short.
4. **The agent knows it is recording.** Talking is not writing: the note asks
   for spoken wording, in the owner's language, that makes sense to the ear alone.
5. **The script is a `voice-note` fenced block**, so it is plain text in any
   other client. The cockpit shows a play button and the script folded. Audio is
   made on tap, so an unplayed note costs nothing.

## Revisit if

- Agents cut work short on messages from a phone.
- Voice notes are rarely played (`class.voice-note-play` in `shellteam-usage`).
- Agents add the block when nothing more needs saying.
