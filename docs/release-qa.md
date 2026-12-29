# Release QA gates

The automated suites (`uv run pytest`, `npm test` in `computer/ai-chat`) run on
every push. This page lists the **release gates** — checks that exist because a
bug once shipped past a fully green suite, and that must be re-run before
tagging a release.

Each one is executable. None of them is a checklist item you can eyeball.

## Automated in CI

| Gate | Command | Catches |
|---|---|---|
| Fork-race behavioral | `node scripts/qa/fork-race-ws.mjs` | Two devices forking the same slot at the same instant collapsing into one tab. Drives real `server.mjs` over real WebSockets, so it covers the protocol wiring the unit suite can only emulate. |
| Search responsiveness | `node --test test/session-search-responsiveness-gate.test.mjs` (runs inside `npm test`) | A full-history session search freezing the shared cockpit event loop. Spawns real `server.mjs`, seeds ~300 MB of transcripts, and pings over a real WebSocket while a cold no-match search runs — fails if the worst ping round-trip exceeds 250 ms, or a superseded keystroke still answers. |
| Internal-endpoint CSRF | `node scripts/qa/internal-csrf.mjs` | A webpage the owner visits driving the cockpit's `/internal/*` routes. `/internal/mirror/kickoff` starts an agent from a caller-supplied prompt, and a cross-origin `fetch` with `Content-Type: text/plain` is a CORS-safelisted *simple* request — sent with no preflight, response opaque, side effect landed. Loopback is not a boundary here: the attacking browser runs on the box. |
| Subscription recovery | `node scripts/qa/subscription-recovery.mjs` | A provider blanking expired OAuth tokens while an API key is configured. Drives the real cockpit over WebSocket and requires a live transition from subscription to visibly metered fallback, then back to subscription after reconnect, without a restart. |

`fork-race-ws.mjs` is self-contained: it spawns its own cockpit on a throwaway
`HOME` and a free port, seeds one codex session as a fixture, and needs no agent
CLIs, no network, and no live box. The search-responsiveness gate is the same
shape: a throwaway `HOME`, a free port, a seeded large corpus, real WebSockets.
It exists because the round-7 audit found a two-character search blocked the
loop for 5.3 s on a mature history while both a green unit suite (tiny fixtures)
and a source-string wire assertion missed it — a static test cannot observe an
event-loop stall.

`internal-csrf.mjs` is the same shape and exists for the same reason: the fix
lives in a helper that unit tests cover well, but the vulnerability lived in a
*handler that never called it*. Only a real HTTP request replaying the exploit —
cross-origin simple request, no preflight — proves the route is closed, and the
gate also asserts the negative outcome that matters (no agent process spawned,
no tab state written) rather than just a status code.

## Manual — run before tagging

### Dependency audit

```bash
uv sync --frozen --extra dev && uv run pip-audit
(cd computer/ai-chat && npm audit --omit=dev --audit-level=high)
git ls-files -z '*.sh' | xargs -0 shellcheck --severity=warning
```

Public CI runs the same audit, but only after the tag is pushed: v0.1.36 went
out with urllib3 2.7.0 on the day three advisories against it were published,
and needed v0.1.37 an hour later. Sync with `--extra dev` exactly as CI does:
v0.1.43 passed a local audit of an environment without the dev extra while CI
failed on filelock, which only the dev tools pull in (v0.1.44). The last two
lines are the other CI jobs that run only after the tag: v0.1.69 went out with
a ws advisory against the cockpit and a ShellCheck warning in `install.sh`, and
needed v0.1.70 (SHE-247).

### Phone geometry

```bash
google-chrome --headless=new --remote-debugging-port=9222 &
BASE_URL=http://127.0.0.1:8000 AUTH_BEARER=$OWNER_TOKEN \
  node scripts/qa/phone-geometry.mjs
```

Loads first-party pages at 320/360/375/390 px and fails on any intrinsic
horizontal overflow or any primary action that is clipped or hidden. It also
opens the first-run wizard through the real product path on five short-phone
profiles (320×568 … 390×844) and fails if the modal opens pre-scrolled, the
title is off-screen, or a setup control's tap box is under 44 px — width-only
emulation reported green while short phones opened halfway through the risk
text (round-6 audit). It needs a
Chrome with a debugging port and a **running instance**, which is why it is not
in CI — and it must be pointed at the *deployed* box, not a dev tree: the Files
SPA once shipped a stale staged copy whose toolbar was unusable at 320 px while
every source-level suite stayed green.

### Codex mid-turn steering

```bash
node scripts/qa/codex-steer.mjs --url ws://127.0.0.1:3456/ws --model gpt-6.2-sol-max
```

Drives the **running** cockpit with a real Codex process: a message sent while
a tool call runs, Stop then send, two messages back-to-back, a follow-up the
instant a turn ends, and a same-family model switch mid-turn. Every case must
answer without "already has an active writer" in the chat (SHE-107/SHE-109).
It needs a Codex login or API key on the box and spends a few short turns,
which is why it is manual. Run it for Pi too (`--model glm-5p3`): on
16 Nov 2026 two messages sent back to back reached Pi before its run had
started, the second became a run of its own that ended at once, and it was
never answered. Only the real Pi showed it; the adapter's fake-Pi tests were
green. `--scenario hold` then a cockpit restart then
`--scenario resume --slot N` covers the restart case.

### Signed release tag

Every release tag is signed with the release key (SSH format). Boxes with
`AUTO_UPDATE` on refuse a tag that is not signed by a key listed in
`deploy/release-signers` of the version they already run (SHE-148), so an
unsigned tag stops every box from updating:

```bash
git -c gpg.format=ssh -c user.signingkey=~/.config/shellteam-release/release_ed25519 \
  tag -s vX.Y.Z -m "ShellTeam vX.Y.Z"
git -c gpg.format=ssh -c gpg.ssh.allowedSignersFile=deploy/release-signers verify-tag vX.Y.Z
```

Rotating the key: add the new public key to `deploy/release-signers`, ship one
release signed with the OLD key, then sign with the new one and drop the old.

### Sending a message: once, even when the page is newer than its server

```bash
PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs node scripts/qa/send-outbox-e2e.mjs
```

The real page in a real Chromium against an isolated cockpit, counting every
`send` that leaves the page, for an old server (no confirmations), a server
that never confirms, and a normal one. SHE-234: the cockpit serves its page
from disk, so after a push the owner's phone ran the new page against the not
yet restarted server; the page took the missing confirmations for a dead link
and sent one message to a paid agent 13 times, with every unit test green.
Run it after any change to how the page sends, resends or reconnects. **Any
page change that needs a new server answer must work against the old server
too**: the two are not updated at the same moment.

### A reply shows once when the owner switches chats mid-reply

```bash
PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs node scripts/qa/reply-switch-e2e.mjs
```

Plays an agent's reply into the real page while it switches to another chat
and back, both ending the reply while away and coming back mid-reply, and
expects one bubble with the full text. SHE-235: the restored screen kept a
cut-off copy and the rest of the reply drew a second bubble under it. Run it
after any change to tab switching, the saved screen or how replies stream.

### A recording shared from the phone is attached once, and a cut upload is kept

```bash
PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs node scripts/qa/share-audio-e2e.mjs
```

Hands the real page a shared recording the way the dashboard does, cuts its
first upload as a phone does, and expects: the file kept in the message box
with "Tap to retry", sending refused until it is uploaded, one upload per try,
and no transcription from the page. SHE-236: a long recording was sent twice
from the phone (attach and write out), both uploads were dropped, and the
failed one removed the file, which the phone no longer had. Run it after any
change to attachments, uploads or sharing.

### A phone gets a short reply and a voice note it pays for only on tap

```bash
PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs node scripts/qa/phone-reply-e2e.mjs
```

A phone's message says it came from a phone and a desktop's does not; a voice
note shows folded, makes audio only when tapped, and speaks the script alone
(SHE-238). Run it after any change to sending, spoken replies or code blocks.

### Agent browser: does it look ordinary, can the owner still see it

On a box running the browser module, and against any new Steel image before
moving the pin in `deploy/browser/run-steel.sh`:

```bash
uv run --with playwright scripts/browser-check.py          # exit 1 = it gives itself away
uv run --with playwright scripts/browser-check.py --sites  # also visits 12 real pages
node scripts/qa/browser-live-view.mjs                      # the Browser tab's picture
```

`browser-check.py` looks at the real browser the way a site does (SHE-207: it
ran headless with a spoofed fingerprint, a detector called it "headless
Chrome", 6 of 12 common pages refused it, and no test said so). The first form
must say "looks like an ordinary browser". The `--sites` count is compared
between releases, not gated: on 15 Nov 2026 it was 5 of 12 refused on first
load from a datacenter address, and the two bot-check pages opened after one
click by a person; before the fix it was 6, with no way through.

`browser-live-view.mjs` exists because the newest Steel build of that day
passed health, launched Chromium, answered CDP, and showed the owner nothing.

```bash
node scripts/qa/browser-gate-e2e.mjs    # run when no agent is browsing
```

Starts the real Playwright MCP server the way an agent's CLI does, through a
gate in front of the box's browser, and checks that every kind of tool call is
refused at once and in words while the owner has control (SHE-170: a refused
snapshot used to retry for 30 s and report only "Timeout"), and that the chat
is recognised from the process tree. Run it after any change to the gate and
after a Playwright MCP release that changes how errors are reported.

### Agent browser isolation

On a box running the browser module (`shellteam-steel` up):

```bash
SHELLTEAM_LIVE_DOCKER_TESTS=1 uv run pytest tests/test_she136_box_takeover.py -k live
```

Starts a throwaway `alpine` container on the default Docker bridge and probes
Steel's CDP (9223) and API (3000) on every address Steel has. Nothing may
answer (SHE-136: a container on the same host read the agent browser's cookies
through CDP). CI has no Docker daemon with Steel, so this is manual.

Then, from inside Steel, the host must answer only on its web ports
(SHE-148: a page the agent opened reached host services and the cloud
metadata address):

```bash
docker exec shellteam-steel curl -s -m 4 -o /dev/null -w '%{http_code}\n' http://10.250.0.1:8000/   # 000
docker exec shellteam-steel curl -s -m 4 -o /dev/null -w '%{http_code}\n' http://169.254.169.254/  # 000
docker exec shellteam-steel curl -s -m 4 -o /dev/null -w '%{http_code}\n' https://$APP_DOMAIN/health  # 200
```

### Backup browser (SHE-232)

```bash
bin/shellteam-secrets run BROWSER_USE_API_KEY -- scripts/qa/browser-backup-e2e.sh   # "Backup browser works."
```

A real Browser Use browser, an isolated control plane holding the key, the
gate, and the agents' real browser tool: a site that refuses the box opens on
the backup, the owner's turn still stops the agent, and `backup off` returns to
the box's browser. Costs well under a cent.

### Switching a chat to another agent, after a CLI update

```bash
PAIRS='claude>codex,codex>claude' node scripts/golden-portable-sessions.mjs
```

Run it whenever a release moves an agent CLI to a new version (all 12 pairs
before a launch). It switches a real chat and asks the target agent to recall
a codeword. Codex is resumed through its app server, as the cockpit does: Codex
0.177 refused every chat switched from Claude because the file ShellTeam wrote
had no `model_provider`, and `codex exec resume` let it through (SHE-242).
Uses the box's own sign-ins; delete the two session files it prints.

### Shared machine: no door without a credential

```bash
scripts/qa/shared-machine.sh        # exit 0, every line "ok"
```

Starts a real isolated stack (nginx on its unix socket, the control plane, the
cockpit; own home, own sign-in list, free ports) and knocks on every door the
way another account on the machine would: the cockpit's port and its shell
socket, the control plane from the box's own address, the file server, the
editor's file API (SHE-226). The unit suites mock the services apart; only this
run caught that an editor save forwarded by the control plane was refused by
the cockpit's cross-site check. Needs `nginx`, `uv` and `node`; touches nothing
of the installed ShellTeam.

### Reports beside the chat on a box opened by name

```bash
PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs node scripts/qa/lan-host-reports-e2e.mjs
```

Starts a real isolated stack the way `--lan-host` sets it up, opens it as
`http://devbox:<port>` (short name, full name, phone width), and checks that a
linked report opens in the side panel, that an edit reaches the file and that a
comment lands in the chat (SHE-255). The link fix of SHE-248 passed its unit
tests while the panel stayed shut on every such box.


## Why these are separate from the suites

Both gates exist because a static test cannot observe the property in question:
intrinsic layout width only exists in a real engine, and a race only exists
across real concurrent connections. When a bug survives a green suite, the fix
belongs here — not only in `test/`.
