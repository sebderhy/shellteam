# Private chats (SHE-244)

Date: 2026-12-15

## Context

The owner asked for chats that are "completely private": they do not feed
memory and can easily destroy themselves. A private chat must still use the
memory that already exists.

## Decision

A chat can be started as private. It differs from an ordinary chat in four ways:

1. **Memory writing is off.** The nightly job and `shellteam-memory search`
   skip every session the chat ever had (the cockpit lists them in the tab
   file as `sessionTrail`). `shellteam-memory note` refuses inside it
   (`SHELLTEAM_PRIVATE=1`). The agents' own memory features are off for it:
   Claude Code with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, Codex with
   `-c features.memories=false`. The conversation archive hook skips it.
2. **Memory reading is unchanged.** The launch text and memory search work as
   in any chat.
3. **Destroying it deletes what the agents saved of it on this computer.**
   Each agent's own delete where it has one (Codex `thread/delete`,
   `agy conversations clean`), then every file named after the chat's
   sessions (Claude Code transcript and its folders, Pi session, the cockpit's
   own record and kept transcript link), the copies a model switch made, and
   the files pasted into it. Only paths named by a session id are touched.
   Closing a private chat destroys it, after one confirmation.
4. **It destroys itself after 24 hours without use** (checked every 10
   minutes; never while the agent is working). The stale-tab sweep never closes
   one, since a plain close would leave its files behind.

## Why this shape

- Turning off the agents' transcripts entirely (Claude Code
  `--no-session-persistence`, Codex ephemeral threads) would break resuming a
  chat across turns and restarts, which every cockpit chat relies on. Keeping
  the files and destroying them on demand gives the same end state.
- 24 hours: long enough for a chat in use over a day, short enough that a
  forgotten one does not linger. It is one constant (`PRIVATE_IDLE_MS`).

## Limits, stated plainly

- What a provider keeps on its own servers (Anthropic, OpenAI, Google) is out
  of reach. Antigravity in particular keeps conversations on Google's side.
- Antigravity's local summary index (`conversation_summaries.db`) is left to
  `agy conversations clean`; ShellTeam does not edit another tool's database.
- A private conversation opened in another chat from Resume is the same
  conversation, not a copy: destroying the private chat deletes it there too.

## Revisit when

- The owner wants a different idle delay, or none.
- An agent gains a per-session "do not persist" mode that still allows resume.
