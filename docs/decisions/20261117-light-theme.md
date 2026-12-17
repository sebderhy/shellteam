# A light theme, following the device by default

Date: 2026-11-17. Ticket: SHE-217. Decided by the owner.

## Context

ShellTeam was dark only. On 12 Nov 2026 the owner asked whether it should go
lighter, like the chat products people use daily; a prototype on real screens
was made and the build then waited. On 17 Nov the owner asked for it, with the
device's setting as the default, as in his other product.

## Decision

- Settings, Appearance: **Match my device** (default), **Light**, **Dark**.
- One script, `frontend/static/theme.js`, runs first in the `<head>` of every
  ShellTeam screen and sets `<html data-theme="light|dark">`, so a page is
  drawn in the right theme from its first paint. The cockpit serves the same
  file through a symlink; the file editor gets a copy from `install.sh`.
- The choice is a cookie (`shellteam_theme`) the dashboard writes for its host
  and every subdomain: the cockpit and the files live on other addresses, and
  cookies ignore ports, so localhost and bare-IP boxes share it too. Choosing
  in Settings tells the framed screens to look again, so everything switches
  at once.
- Colour rule, from the prototype: **amber, never orange**. On paper, amber is
  a fill with dark text on it (buttons, the active marker, the logo); text
  and links are ink. Amber used as text goes through `--accent-text` (cockpit)
  and `--brand-text` (dashboard pages), amber in the dark theme and ink in the
  light one.
- **Terminals stay dark** in both themes. The agents running in them (Claude
  Code, Codex, Pi) choose their colours for a dark background; a light
  terminal would make their output unreadable.
- The server's stand-alone pages (404, sign-in required, device enrollment)
  follow the device's setting with a CSS media query: they can appear where
  the theme script and its cookie are out of reach.
- Reports and apps the agents make keep their own look.

## Evidence

Screenshots of every screen in both themes at 1440, 390 and 340 px in an
isolated copy (dashboard, cockpit chat and menus, model list, usage panel,
Settings, Reports, Apps, browser tab, file editor including Monaco, phone list
and chat). Small text meets WCAG AA on every light surface (the prototype's
faintest grey did not and was darkened to #6b6256).

## What would make us revisit

- People ask for a light terminal: it would need a light ANSI palette tested
  with each agent's TUI.
- A screen shows unreadable text in one theme: the fix is a token, not a
  one-off colour.

## Consequences

New styles must use the tokens (`--text*`, `--surface*`, `--border`,
`--accent-text`/`--brand-text`), never a literal colour written for one
theme. `computer/ai-chat/test/theme-she217.test.mjs` pins the script, the
screens that load it, and amber never being used as text directly.
