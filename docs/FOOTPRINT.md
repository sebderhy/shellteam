# What ShellTeam touches on your box

ShellTeam is an **additive layer on top of your VPS, not a mutation of it.** This
page is the complete, honest manifest of everything `install.sh` adds or changes —
so you (or a coding agent) can audit it before installing and reverse it after.

This manifest is also **executable**: `./install.sh --plan` (plus any flags you
intend to use, e.g. `--plan --full --remote`) prints every change that exact
combination would make, evaluated against your box, and exits without touching
anything.

The guiding rule: **ShellTeam never writes to your coding-agent config or your
dotfiles.** Run `claude` / `codex` / `agy` / `pi` in your own shell and you get *your*
config, untouched. Run an agent *through ShellTeam* and you get your config **plus**
ShellTeam's additions, composed at launch and persisted only in ShellTeam's own
namespace. See [design/vps-footprint.md](design/vps-footprint.md) for the why.

This extends to the third-party installers `install.sh` runs (uv, Antigravity):
some like to append PATH lines to `~/.bashrc` / `~/.profile` / fish's `conf.d`.
The installer snapshots those files around each such step and restores any edit,
loudly (their binaries land in `~/.local/bin`, which ShellTeam's service PATH
already covers — the edits are unnecessary). Pinned by
`tests/test_install_bootstrap.py`.

## Tier 1 — ShellTeam's own stuff (namespaced, fully removable)

> **`./install.sh --no-root`** (a machine without sudo) writes only the rows
> under your home folder: nothing under `/etc`, no system package, no root
> unit. `./install.sh --no-root --plan` checks the machine and changes nothing.

| What | Where | Removed by |
|---|---|---|
| systemd `--user` services | `~/.config/systemd/user/shellteam-{api,ai-chat,nginx}.service` | `uninstall.sh` |
| Dreaming timer (only with the `dreaming` module) | `~/.config/systemd/user/shellteam-dream.{service,timer}` | `uninstall.sh` (or dropping the module + re-running `install.sh`) |
| Self-update timer (inert unless `AUTO_UPDATE` is on in `.env`) | `~/.config/systemd/user/shellteam-update.{service,timer}` | `uninstall.sh` |
| Runtime state (rendered nginx config, etc.) | `~/.local/state/shellteam/` | `uninstall.sh` |
| The cockpit's state: open chats and their running background tasks, the last model picked, and which machine holds this state when a home folder is shared between machines (`.owner`, SHE-227). The agents' own conversations stay where each CLI keeps them | `~/.claude-chat-tabs.json`, `~/.claude-chat-tabs.json.owner`, `~/.claude-chat-session.json`, `~/.claude-chat-model.txt` | `uninstall.sh --purge` |
| **Agent launch-layer** (skills, hooks, MCP, persona) | `~/.shellteam/agent-layer/` | `uninstall.sh` |
| Memory (facts, printed views, bookmarks, its own git history; a box that had the old knowledge files keeps them 30 days at `~/.shellteam/knowledge/`) | `~/.shellteam/memory/` | `uninstall.sh --purge` |
| Dream run artifacts (audit trail: prompts, deltas, reports) | `~/.shellteam/dream/` | `uninstall.sh --purge` |
| Images pasted into the chat for Codex, Pi and Antigravity (kept 7 days) | `~/.shellteam/attachments/` | `uninstall.sh --purge` |
| Voice notes you played, so playing one again is free (200 MB at most, the oldest go first; never from a private chat) | `~/.shellteam/speech/` | `uninstall.sh --purge` |
| Secrets vault: your API keys (Settings -> Secrets), owner-only `0600`, plus where agents wrote each one | `~/.shellteam/secrets.json` | `uninstall.sh --purge` |
| What you use in the cockpit: a count per control (a fixed name such as `chat.compact`), per day and per screen. Never anything you wrote. Read with `bin/shellteam-usage` | `~/.config/shellteam/ui-use.json` (owner-only `0600`, kept 400 days) | `uninstall.sh --purge` |
| Steel browser (opt-in: part of `--full`) | Docker container `shellteam-steel` on its own network `shellteam-browser-net` (inter-container traffic off) | `uninstall.sh` |
| The browser gate: agents' browser tools connect to the cockpit on loopback `127.0.0.1:3878` (`BROWSER_GATE_PORT`), which forwards to the browser. No new process: it runs inside the cockpit service | a listening port, nothing on disk | stops with ShellTeam |
| The agent browser's profile: the sites you signed in to from it, so they stay signed in across restarts and updates | Docker volume `shellteam-browser-profile` | `uninstall.sh --purge` |
| Daily security check | `~/.config/systemd/user/shellteam-security.{service,timer}`; known addresses in `~/.shellteam/security/known.json` | `uninstall.sh` |
| Command log (opt-in: `--command-log`, part of `--full`) | Installs `auditd`; writes `/etc/audit/rules.d/shellteam.rules` (sudo/su) and `/etc/systemd/system/user@<uid>.service.d/shellteam-command-log.conf` (commands from logins other than ShellTeam's own); makes `/var/log/audit` readable by your group | `uninstall.sh` removes the rules and drop-in; leaves the `auditd` package |
| Browser firewall (with the Steel browser) | Root unit `/etc/systemd/system/shellteam-browser-firewall.service`: iptables chain `SHELLTEAM-BROWSER` so pages the agent opens reach only ports 80/443 of this host, plus a `DOCKER-USER` drop for the cloud metadata address | `uninstall.sh` |

## Tier 2 — the agent layer (additive; **never your dotfiles**)

ShellTeam's additions to coding agents — its skills, hooks, MCP servers, and
system-prompt persona — live entirely under `~/.shellteam/agent-layer/` and are
loaded **at agent-launch time**, not by editing your config. The prompt, skills,
and MCP set come from one canonical rendered harness, so every cockpit agent
gets the same agent-visible ShellTeam layer:

- **Claude Code** — spawned with `--plugin-dir ~/.shellteam/agent-layer/claude`
  (a session-only plugin bundling skills + hooks + MCP) and
  `--append-system-prompt-file …/system-prompt.md`.
- **Codex** — ShellTeam splices `-c key=value` overrides at spawn (MCP servers,
  doc-fallback, shared developer prompt, plus the OpenAI provider when you use
  your own key). A cockpit-only `~/.shellteam/agent-layer/codex-home` overlay
  exposes the canonical skills while `CODEX_HOME` stays on your real `~/.codex`
  auth/config; ShellTeam writes nothing there.
- **Antigravity** — ShellTeam passes `--add-dir` for its own
  `~/.shellteam/agent-layer/antigravity-workspace`, whose workspace plugin holds
  the same prompt, skills, and MCP servers. It writes nothing to `~/.gemini`.
- **Pi** — ShellTeam launches `pi -e ~/.shellteam/agent-layer/pi/shellteam.ts`,
  a static extension that registers the Fireworks relay provider and the MCP
  servers from `~/.shellteam/agent-layer/pi/layer.json` (owner-only `0600`; a
  per-project copy goes to `runtime/pi-<project>.json`). The canonical prompt and
  skills come in as `--append-system-prompt` / `--skill` flags. `pi/layer.json`
  is built even in core mode, with the provider only: it is credential plumbing,
  not an injection. Pi keeps its own state in `~/.pi/agent` exactly as a hand-run
  `pi` does (`sessions/`, `auth.json`, `models-store.json`, `mcp-auth.json`);
  ShellTeam writes nothing there except the session files Pi itself writes.

So for every agent, ShellTeam's additions are composed at launch and your config
dirs are never written. API keys you set in the cockpit are passed to agents **via
environment variables**, never written into shared config files.

## Tier 3 — genuinely global changes (can't be additive → disclosed)

These touch the box outside ShellTeam's namespace. `uninstall.sh` reverses the two
that are purely ours (the nginx mask and the user-manager drop-in); the rest are
standard packages left in place.

| Change | Why | Reversal |
|---|---|---|
| apt packages: `nginx`, `nodejs`, plus `curl ca-certificates git python3 python3-venv` | the stack needs them | `apt remove` (manual — you may want them) |
| Global npm CLIs: `claude`, `codex`, `pi`; plus the Antigravity CLI `agy` (official installer → `~/.local/bin/agy`) | the agents themselves | `npm -g uninstall` / `rm ~/.local/bin/agy` (manual — you may use them directly) |
| **Masks the system `nginx.service`** — only when no nginx was active or enabled before install; an nginx you already run is never touched | a freshly apt-installed distro unit would auto-start and grab `:80`; ShellTeam runs its own `--user` nginx | `uninstall.sh` unmasks it |
| `loginctl enable-linger` | keeps `--user` services running after logout / at boot | `uninstall.sh --purge` disables it |
| **Writes `/etc/systemd/system/user@<uid>.service.d/shellteam-restart.conf`** (`Restart=always`) | linger keeps your user manager alive but never restarts it if it *exits*, and a broadcast signal from any of your processes (`kill -1`, a broad `pkill`) makes it exit, taking every ShellTeam unit down until your next login | `uninstall.sh` removes it |
| **Public deploys only** (`--remote` / `--domain`): installs **Caddy**, writes `/etc/caddy/Caddyfile`, sets a strong `OWNER_TOKEN` | automatic TLS for your URL | `uninstall.sh` leaves Caddy (it's a shared proxy); remove manually if unused |

## Portable sessions — the one carve-out (session *state*, not config)

The purity guarantee covers agent **configuration and behavior** — not the
session *state* you deliberately move between agents. When you switch a slot's
model **across agent families mid-conversation** (Claude→Codex, etc.), ShellTeam
translates the conversation into the target CLI's native session format and
writes exactly one native session file so the target agent resumes it as its own:

| Target | File written |
|---|---|
| Claude | `~/.claude/projects/<cwd-encoded>/<new-uuid>.jsonl` |
| Codex | `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<new-uuid7>.jsonl` |
| Antigravity | none — `agy` keeps conversations in its own store (switching *into* Antigravity is not yet supported) |
| Pi | `~/.pi/agent/sessions/--<cwd-encoded>--/<stamp>_pi-<new-uuid>.jsonl` |

Stated precisely:
- It happens **only on an explicit user switch** — never during normal cockpit
  operation, which writes nothing into these dirs.
- The file contains **only your own conversation data**, and is exactly the kind
  of file each CLI creates itself on every normal run (no ShellTeam-specific
  markers in the agent store).
- The **source session is never mutated** — a switch produces a *new* session id
  in the target store; the original stays intact and usable.
- An audit/lineage record of each handoff is kept in ShellTeam's own directory,
  `~/.shellteam/sessions/<csfId>.json` — not in any agent store.

See [docs/decisions/20260702-portable-sessions.md](decisions/20260702-portable-sessions.md).

## What ShellTeam never touches

- Your coding-agent **config**: `~/.claude.json`, `~/.codex/config.toml` &
  `~/.codex/auth.json`, `~/.gemini/settings.json`, `~/.gitconfig`, `~/.bashrc`.
  (Session *state* is the one carve-out above — config and behavior are not.)
- Anything you create or change *through* ShellTeam — your repos, deploys, installed
  packages, prod changes. That's the product, and it's yours to manage (with git and
  VM snapshots, the same as any box). ShellTeam neither tracks nor reverts it.

## Network egress

ShellTeam only reaches the network when *you* drive it. The one piece that phones
home is **in-product feedback**: when you click "Send feedback" in the dashboard
and submit, the box POSTs your report (text, voice transcript, screenshots, and
basic environment metadata) to the maintainer relay at `feedback.shellteam.sh`,
which files it as a Linear issue. The box ships **no maintainer secret** — a
proof-of-work header gates the public relay instead. Nothing is sent unless you
submit the form. Point `FEEDBACK_RELAY_URL` at your own relay/webhook, or set it
empty in `.env`, to redirect or disable this entirely.

With the browser module, starting the agent browser asks `ipinfo.io` one
question: the timezone of this machine's address, so the browser's clock
matches where it browses from (a clock in UTC on a French address is one of
the things that gets a browser refused). The request carries nothing but the
address it comes from. If it fails, the machine's own timezone is used.

With a Browser Use key in Settings (the backup browser, SHE-232), the control
plane calls `api.browser-use.com` to start and stop a cloud browser when an
agent asks for one, and that browser loads the pages the agent opens there.
Nothing is sent without the key, and nothing of your box's browser (its
sign-ins) goes there.

The cockpit counts which of its controls you use, so that its layout can follow
real use. Those counts never leave the box: the page sends them to the cockpit
server on this machine, which adds them to one file (see Tier 1).

## Migrating off an older build

Early OSS builds *did* inject ShellTeam's template into `~/.claude` / `~/.claude.json`
(overwriting hooks/MCP/permissions and seeding a bogus `projects/-home-user` dir).
The current edition never does this. If you ran an older build, revert the leftovers
once — backed up, reversible, surgical:

```bash
uv run python scripts/cleanup-legacy-agent-config.py --dry-run   # preview
uv run python scripts/cleanup-legacy-agent-config.py             # apply (backs up first)
```

## Security boundary

The box itself is the security boundary, not a container inside it. The owner gets
full box access — that's the point (deploy to prod, read real logs, manage the
machine). Want a smaller blast radius? Run ShellTeam on a dedicated VM. The auth
boundary is `OWNER_TOKEN` (required on any public bind). See [SECURITY.md](../SECURITY.md).
