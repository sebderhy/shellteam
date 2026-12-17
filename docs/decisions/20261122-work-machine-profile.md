# Decision: a supported install for a machine without root, one ShellTeam per home

- **Date:** 2026-11-22
- **Status:** IMPLEMENTED (Linear SHE-227, SHE-228). Regression:
  `tests/test_she228_no_root_install.py`, `tests/test_she228_sibling_hosts.py`,
  `computer/ai-chat/test/state-owner-she227.test.mjs`,
  `computer/ai-chat/test/node-version-she228.test.mjs`.
- **Deciders:** Seb + Claude
- **Goes with:** [20261122-no-trust-by-address.md](20261122-no-trust-by-address.md)

## Context

A field report from a real deployment on a company network (a personal VDI and
a shared validation server; written by the agent that ran it) listed what a
locked-down work machine looks like and where ShellTeam assumed a VPS:

- no `sudo`; the installer needed it for apt, a privileged port, linger;
- default ports taken; a short hostname and a full name, no wildcard DNS;
- only rootless Docker, on a network without IPv6;
- the home folder on NFS, mounted on several machines;
- other people able to log in.

The deployment worked only through a local patch set, re-applied by a
hand-written updater at every upgrade.

## Decision

1. **`./install.sh --no-root`** is a first-class path. It calls no root
   command (checked by running it with a `sudo` that records every call:
   zero), uses the tools already on the machine, and lists everything missing
   before changing anything (`--no-root --plan` only checks). It is recorded in
   `.env`, so re-runs and the nightly update stay no-root. It always generates
   a strong `OWNER_TOKEN`: a machine without root is treated as shared.
2. **Reaching it:** localhost and an SSH tunnel by default. `--lan-host` is an
   explicit opt-in for a private network: the control plane and the cockpit
   bind the interface, the names go in `SIBLING_PORT_HOSTS`, and the cockpit is
   framed on its own port for exactly those names. Plain HTTP.
3. **One ShellTeam per home folder.** The cockpit's state (open chats, running
   tasks, the agents' transcripts) lives in the home. On a shared home the
   installer pins every unit to the installing machine (`ConditionHost=`), a
   second install is refused unless `--move-here`, the cockpit holds a claim on
   its state, and a task record names its machine.
4. **Rootless Docker** is a supported browser runtime: no group, no sudo, no
   host firewall (said, not silent), and Steel started without its internal
   nginx, whose start-up check binds IPv6.
5. **Small hygiene from the same report:** the Node version is declared
   (`engines`) and checked at boot; the suites ignore a company gateway in the
   developer's environment; every rendered unit's program is checked to exist.

## Why

- **The no-root user is the same user as before**, on a machine their employer
  locks down: a developer whose laptop and terminal are the bottleneck. It
  widens who can install, without a second product.
- **A flag, not detection.** "No sudo available" also happens on a VPS between
  two installs. The owner says which machine this is; the choice is then
  remembered.
- **SSH tunnel as the default.** It is encrypted and exposes nothing. A direct
  HTTP bind is convenient on a VPN (a phone on it works) and is the owner's
  call, so it is a named option with its limits printed.
- **One machine per home rather than N.** Running several from one home needs
  per-machine units, env, virtualenv, native Node modules and state: the report
  did it by hand and still had a second cockpit resume the first one's task on
  the wrong machine. Refusing clearly is safe; a second ShellTeam runs from its
  own home folder.
- **`ConditionHost` only on a shared home.** A VPS whose provider renames it
  must keep starting.

## What is deliberately not here

- SSO, audit-log retention, admin consoles, per-seat anything. ShellTeam stays
  a single-owner tool; this is "runs where its user works", not an enterprise
  edition.
- TLS on `--lan-host`. A company that needs it terminates TLS on its own proxy
  (INSTALL.md §4.5).
- The Browser tab's live view on a host without wildcard DNS (localhost, a
  tailnet address, `--lan-host`): the view is built for the `owner-<port>`
  subdomain. Agents browse normally; only watching live is missing there.
- Downloading Node or nginx for the owner. The installer says exactly what is
  missing and takes hand-placed ones (`PATH`, `NGINX_BIN`).

## What would make us revisit

- People ask for two machines on one home often enough to justify per-machine
  state.
- A `--lan-host` user gets hurt by plain HTTP: require a certificate, or drop
  the option.
- The live browser view is wanted on these hosts: route its socket through the
  control plane on the main host.
- Steel's image changes its entrypoint (`--no-nginx` is read from the pinned
  image; re-check on every digest bump).
