# Decision: no ShellTeam service trusts a request for where it comes from

- **Date:** 2026-11-22
- **Status:** IMPLEMENTED (Linear SHE-226). Regression:
  `tests/test_she226_shared_machine.py`,
  `computer/ai-chat/test/owner-gate-she226.test.mjs`. Release gate:
  `scripts/qa/shared-machine.sh` (a real isolated stack, 22 checks).
- **Deciders:** Seb + Claude

## Context

ShellTeam was written for a box with one owner. Three services leaned on
"it only listens on loopback" as if loopback were private:

1. **The cockpit** checked that a request did not come from another website
   (Host and Origin, SHE-145) and never who sent it. `/ws/shell` is a login
   shell.
2. **The file server** (nginx) served the owner's home on a loopback port with
   no check at all.
3. **The control plane** skipped the sign-in when the client address equalled
   the backend address ("in-box trust"). On this edition the backend is
   127.0.0.1, so every loopback client was the owner.

Loopback is per machine, not per user. A field report from a company VDI and a
shared validation server (no root, home on NFS, colleagues able to log in)
showed the consequence: on such a machine any account can open a shell as the
owner with one unauthenticated WebSocket. Measured on a live box on
2026-11-22, with no credential: the cockpit's `app.js` 200, a private file from
the file server's port 200, the same file through the control plane with a
subdomain `Host` 200.

## Decision

Nothing trusts an address. Each service checks a credential itself.

- **Cockpit:** every request and socket presents the box's internal secret
  (`SHELLTEAM_AI_TOKEN`, in `X-Shellteam-Internal`) or a sign-in the control
  plane confirms (`computer/ai-chat/lib/owner-gate.mjs`). The proxy adds the
  secret to what it forwards to the cockpit after authenticating the browser,
  and strips that header from whatever a client sent. A browser that reaches
  the cockpit's port directly (localhost, a tailnet address, a host without
  wildcard DNS) is recognised by the dashboard's own session cookie, which
  arrives there because cookies ignore ports: the cockpit asks
  `/api/auth/session` and remembers a yes for 30 seconds.
- **File server:** no port. nginx listens on a unix socket in the owner's
  runtime dir (`$XDG_RUNTIME_DIR/shellteam/files.sock`, a 0700 directory that
  exists per machine). Only the control plane opens it.
- **Editor file API:** the control plane sends `/_api/*` to the cockpit itself
  with the secret and a marker. It used to pass through nginx, which marked it
  with `X-Forwarded-By: nginx`, a header any loopback client could send. The
  cockpit accepts that API only with the secret (never a mere sign-in) plus
  the marker, so its own origin, which renders model output, cannot reach it.
- **Control plane:** the in-box trust shortcut is deleted, for HTTP and for
  WebSockets. A request from the box signs in like any other.

## Why this shape

- **No new step for a single-owner box.** The proxy presents the secret on its
  own; a direct browser already holds the cookie; with no `OWNER_TOKEN` the
  box is in localhost-trust mode and the cockpit follows the control plane.
  Nobody signs in twice and no setting was added.
- **One place judges a sign-in.** The cockpit does not learn to read the
  session store; it asks the control plane. Two implementations of "is this
  session live" would drift.
- **A socket instead of a secret for the file server.** The kernel enforces a
  directory mode; a header compared inside nginx is one more secret to render
  and rotate, and nginx does not compare in constant time. It also removed the
  installer's last use of a privileged port (`setcap`, which needed root).
- **Not a mode.** A "shared machine" switch would leave the default open and
  rely on detecting other accounts, which fails on directory-backed logins.

## What was given up

- A localhost install with a token, browsing an app at
  `owner-<port>.localhost:<api port>`: the shortcut was what let that through
  (browsers do not send a `Domain=localhost` cookie to its subdomains;
  verified in Chromium and WebKit). It now shows the sign-in page. Agents are
  taught `http://localhost:<port>` for that case, and nothing in the product
  builds the subdomain form on localhost.
- An agent could fetch a private page from the box with a hand-written `Host`
  header. The agents' instructions claimed more than that ("requests from the
  box are owner-trusted") and were already wrong for the real URL, which
  answers 401 from the box. The sentence is corrected.

## Not covered (documented in SECURITY.md)

- The browser module: the Steel container's port and the browser gate are
  loopback with no credential. On a shared machine any account can drive the
  agents' browser, signed-in sites included.
- Apps an agent starts on a local port, like any dev server.
- A box with no `OWNER_TOKEN`: everything is open by design; never on a shared
  machine.
- Whoever is root on the machine.

## What would make us revisit

- Docker gains a way to publish a container port to a unix socket, or Steel
  gains authentication: the browser module can then be closed the same way.
- A real need for cookie-less app previews on a tokened localhost install: add
  a sign-in handoff from the main host to the port's subdomain, not an address
  check.
- The 30 second memory proves too long (a revoked session must die faster) or
  too chatty for the control plane.
