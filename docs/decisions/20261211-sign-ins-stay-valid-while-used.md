# A sign-in stays valid while it is used (SHE-237)

Date: 2026-12-11. Decided by the owner.

## Context

Since SHE-136 (2026-11-04) every browser sign-in is a session with an
**absolute** life of 14 days, never renewed by use. Devices added from a
sign-in (Settings, Add a device) inherited its end date (SHE-147). So the
owner's laptop, phone and work PC, all added from one sign-in, ended at the
same second every 14 days. With `VISITOR_REDIRECT_URL` set, a browser without
a session is sent to the landing page, so the owner saw no sign-in prompt and
no reason. It happened three times in November 2026 (the last on 30 Nov,
15:11 UTC), and the next one was due on 14 Dec.

## Decision

- A session ends after **14 days without use** (`SESSION_TTL_DAYS`) or at a
  **hard limit of 90 days** from sign-in (`SESSION_MAX_DAYS`), whichever is
  first. Use renews it, at most once an hour (one store write per hour).
- A device added from a sign-in renews on its own use, but its hard limit is
  never later than its parent's, and revoking the parent still ends it. A
  stolen cookie still cannot enroll a longer-lived device (SHE-147 holds).
- Two days before the hard limit, a sign-in that is used gets a dashboard bar
  with "Sign in again", and the owner gets one off-box message.
- Cookies live 30 days past the hard limit. An ended sign-in still presents
  its dead cookie, so the dashboard says "Your sign-in expired" and asks for
  the token, instead of bouncing the owner to the landing page. A dead cookie
  grants nothing.
- Opening the dashboard re-issues the live cookies with their full life (same
  values), which also carries over cookies set under the old 14-day rule.

## Reasoning

The 14-day absolute rule cost the owner a lockout every two weeks and gave
little in return: a stolen cookie in active use by a thief would usually be
noticed through sign-in alerts and the Devices list, not through expiry.
Idle-timeout plus hard-cap is the common pattern for long-lived web sessions.

Trade-off accepted: a stolen session that the thief keeps using now lives up
to 90 days instead of 14. Mitigations stay: sign-in alerts, the Devices list
with per-device revoke, "Log out everywhere", and rotating `OWNER_TOKEN`.

## Revisit if

- A session is ever stolen and used: shorten `SESSION_MAX_DAYS` or bind
  sessions to the device.
- The owner is still signed out unexpectedly (check `journalctl` for
  "Session ... reaches its hard limit" and "Ended sign-in").
