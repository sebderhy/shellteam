# Decision: a backup browser for sites that refuse the box's own

- **Date:** 2026-11-23
- **Status:** IMPLEMENTED (Linear SHE-232). Regression:
  `tests/test_she232_browser_backup.py`,
  `computer/ai-chat/test/browser-backup-she232.test.mjs`. Release check:
  `scripts/qa/browser-backup-e2e.sh` (a real Browser Use browser, under a cent).
- **Deciders:** Seb + Claude
- **Amends:** [20261115-honest-browser.md](20261115-honest-browser.md), points 1
  and 5, for the backup browser only.

## Context

The owner wanted a much sturdier browser and was ready to pay. Measured on the
same 45 everyday sites (home pages, no sign-in, one run each, 12 s a page),
details in `~/research/web-access-2026-11/reach-test/RESULTS.md` on Seb's box:

| Browser | Address | Opens |
|---|---|---|
| Our Steel, honest Chromium | the box (OVH) | 30 |
| CloakBrowser, Chromium patched in C++ (free key) | the box (OVH) | 33 |
| Browserbase | their datacenter / US residential proxy | 37 / 40 |
| Browser Use | their datacenter / US residential proxy | 44 / 44 |

Browser Use alone reaches the level the owner asked for, and its residential
proxy changes nothing on these pages (it is where the cost goes). Making our
own Steel match it means building and maintaining a patched Chromium, which is
that company's whole business. CloakBrowser on our address barely moved the
number, is a closed binary that checks a license online, and may not be
redistributed.

## Decision

- **An optional key**, `BROWSER_USE_API_KEY`, in Settings next to ElevenLabs
  and Composio. Pasting it is the owner's consent. Without it nothing changes,
  for the open-source install and for ShellTeam's hosted boxes alike (the
  operator decides whether to provide one).
- **The agent switches its own chat**, `shellteam-browser backup on|off`, when
  a site refuses the box's browser. The gate sends that chat's browser tool to
  the backup; every other chat stays on the box. The gate keeps its rules: the
  owner's turn, one chat at a time. Every agent (Claude Code, Codex, Pi,
  Antigravity) gets it, since it is a shell command and the same gate.
- **Signed-in work stays on the box's browser.** The backup is signed in to
  nothing; agents are told never to sign in there, and never to use it for a
  site the owner is signed in to here. Passwords, codes, cards and payments
  stay the owner's, as before.
- **The owner watches it and can take over** in the Browser tab: Browser Use's
  live view replaces the box's while the chat browsing is on the backup, under
  the same "Take control" bar.
- **Cost bounded**: no proxy; a time limit set at creation (30 minutes,
  `BROWSER_BACKUP_MAX_MINUTES`) that Browser Use enforces whatever happens on
  the box; stopped on `backup off` and on cockpit shutdown. About $0.06 an hour.
- **The key stays in the control plane** (`/internal/ai/browser-backup`). The
  cockpit receives the browser's address, which is itself a credential, and
  never shows it to an agent or a log.

## Amending the honest browser

The 15 Nov rule said: no disguise, and no captcha solving. It still holds for
the box's browser, where the owner's sign-ins are. The backup is a disguised
browser that solves captchas: that is why it gets through. The owner accepted
that for this opt-in route; the 15 Nov reasoning "disguise is what gets
caught" was true of Steel's script-level injection and false of a browser
patched at the source, as the 44/45 shows.

## Not done, and why

- **Copying the owner's sign-ins to the backup.** Their sessions would live on
  a vendor's machines. A rotating fingerprint may also trigger "new device"
  checks; not measured.
- **Switching automatically.** A block page is not always recognisable (Fnac
  shows a "maintenance" page); the agent sees the page and decides, and says so
  in the chat.
- **CloakBrowser.** 33/45 on our address; closed binary; revisit if a test shows
  it close to Browser Use.

## What would make us revisit

- Browser Use's pass rate drops, its price changes, or it stops offering live
  view or CDP access.
- Owners ask to stay signed in on the backup: measure a profile reused across
  sessions on a site that flags new devices, then decide.
- A self-hostable browser reaches the backup's level from the box's own
  address.
