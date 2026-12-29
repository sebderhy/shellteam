#!/usr/bin/env bash
#
# ShellTeam — native self-host installer (Ubuntu/Debian).
#
# Provisions dependencies, writes .env (auto-generating the HMAC secret), and
# installs + starts the systemd --user services for the cockpit. Idempotent:
# safe to re-run after pulling updates.
#
# Usage:
#   ./install.sh                 # PURE CORE (default): api + ai-chat + nginx on
#   ./install.sh --minimal       #   localhost. Cockpit agents get ZERO ShellTeam
#                                #   injection — bit-identical to hand-run CLIs.
#                                #   (--minimal is an explicit alias for the default.)
#                                # A FIRST run at a terminal asks two questions:
#                                #   how you'll access the box (localhost / Tailscale /
#                                #   free HTTPS URL / own domain) and which install
#                                #   (pure core / full harness). Non-interactive runs
#                                #   and re-runs never prompt (localhost + pure core
#                                #   unless --remote/--domain/--full say otherwise).
#   ./install.sh --full          # the full experience: persona + browser + dreaming
#   ./install.sh --no-start      # install units but don't start them
#   sudo ./install.sh --create-owner shellteam
#                                # ROOT bootstrap for fresh cloud boxes: create a
#                                #   non-root owner (passwordless sudo + linger),
#                                #   copy the repo to their home, and re-exec the
#                                #   installer as them. Any OTHER flags are
#                                #   forwarded to that run (e.g. … --remote).
#   ./install.sh --remote        # ALSO reach it from anywhere via an HTTPS URL,
#                                #   no domain needed — free wildcard DNS
#                                #   (<dashed-ip>.sslip.io) + Caddy TLS. The URL is
#                                #   gated by a strong auto-generated OWNER_TOKEN
#                                #   (a login wall, NOT open access).
#   ./install.sh --domain x.com  # same, but at your own domain (needs A + *.A
#                                #   records pointing at this box) + Caddy TLS.
#   ./install.sh --no-root       # A machine where you have NO sudo (a company
#                                #   VDI, a shared server). Calls no root command:
#                                #   uses the tools already there, lists whatever
#                                #   is missing before changing anything, always
#                                #   sets a strong OWNER_TOKEN. Listens on
#                                #   localhost (reach it over an SSH tunnel)
#                                #   unless --lan-host says otherwise. Remembered
#                                #   in .env, so re-runs and updates stay no-root.
#                                #   `--no-root --plan` only checks the machine.
#   ./install.sh --lan-host a,b  # Reach it directly on a PRIVATE network by these
#                                #   names (no wildcard DNS, no Caddy): plain HTTP,
#                                #   token-gated. Never on a public address.
#   ./install.sh --move-here     # A home folder shared between machines carries
#                                #   one ShellTeam: move it to this machine.
#   ./install.sh --plan [flags]  # DRY RUN: print every change that combination
#                                #   of flags would make to this box (packages,
#                                #   services, files, network fetches) and exit
#                                #   without touching anything. The executable
#                                #   version of docs/FOOTPRINT.md.
#
# Modules are recorded in .env (MODULES=…); re-runs preserve them and --full
# only ADDS. Granular control (e.g. composio/linear, or dropping one module):
# edit MODULES in .env and re-run — that is the one knob.
#
# Security: a public bind has no container isolation (see SECURITY.md). For
# private remote access with no public URL at all, prefer Tailscale — see
# INSTALL.md "Giving ShellTeam a URL". --remote/--domain always set a strong
# OWNER_TOKEN, so the URL is a token-gated login wall, not open access.
#
# Designed to be run by a human OR handed to a coding agent ("install yourself").
# Run as the non-root user that will own the box — NOT as root (it uses sudo only
# for the few steps that need it). On a fresh root-only cloud box with no such user
# yet, `sudo ./install.sh --create-owner <name>` makes one and re-runs as them.

set -euo pipefail

log()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!! \033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx \033[0m %s\n' "$*" >&2; exit 1; }

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RAW_ARGS=("$@")           # verbatim args, so --create-owner can re-exec the rest
CREATE_OWNER=""           # non-empty → root bootstrap: create this user, then re-exec
WITH_BROWSER=0          # v1 default: pure core — the browser container is opt-in
WITH_COMMAND_LOG=0        # --command-log (part of --full): auditd keeps a root-owned record of login-session commands and sudo
START_SERVICES=1
PUBLIC_MODE=none          # none | sslip | domain
PUBLIC_DOMAIN=""
REQUESTED_MODULES=""      # comma-separated modules from --full / the interactive chooser (additive)
KEEP_SUDO=0               # --keep-sudo: leave the --create-owner user with passwordless sudo after install
EXPLICIT_LOCAL=0          # --minimal / --no-start = a deliberate "just the core, no questions" choice
PLAN_ONLY=0               # --plan: print every mutation this flag combination would make, then exit
TAILSCALE_HINT=0          # print the Tailscale next-steps at the end
NO_ROOT=0                 # --no-root: a machine where you have no sudo (company VDI); nothing here asks for root
LAN_HOSTS=""              # --lan-host: names a private network reaches this box by (no wildcard DNS, no Caddy)
MOVE_HERE=0               # --move-here: take over a ShellTeam whose shared home was installed from another machine

add_module() {
    case ",$REQUESTED_MODULES," in
        *",$1,"*) ;;
        *) REQUESTED_MODULES="${REQUESTED_MODULES:+$REQUESTED_MODULES,}$1" ;;
    esac
}

while [ $# -gt 0 ]; do
    case "$1" in
        --minimal)       EXPLICIT_LOCAL=1 ;;   # pure core (no modules) — the default; explicit alias for clarity
        --create-owner)  shift; CREATE_OWNER="${1:-}"
                         [ -n "$CREATE_OWNER" ] || { echo "--create-owner requires a username, e.g. sudo ./install.sh --create-owner shellteam" >&2; exit 1; } ;;
        --create-owner=*) CREATE_OWNER="${1#*=}"
                         [ -n "$CREATE_OWNER" ] || { echo "--create-owner requires a username" >&2; exit 1; } ;;
        --full)          add_module persona; add_module browser; add_module dreaming; WITH_BROWSER=1; WITH_COMMAND_LOG=1 ;;
        --command-log)   WITH_COMMAND_LOG=1 ;;
        --keep-sudo)     KEEP_SUDO=1 ;;
        --no-root)       NO_ROOT=1; EXPLICIT_LOCAL=1 ;;
        --lan-host)      shift; LAN_HOSTS="${1:-}"
                         [ -n "$LAN_HOSTS" ] || { echo "--lan-host requires the name(s) this machine is reached by, e.g. --lan-host devbox,devbox.corp.example" >&2; exit 1; } ;;
        --lan-host=*)    LAN_HOSTS="${1#*=}" ;;
        --move-here)     MOVE_HERE=1 ;;
        --no-start)      START_SERVICES=0; EXPLICIT_LOCAL=1 ;;
        --plan)          PLAN_ONLY=1 ;;
        --remote)        PUBLIC_MODE=sslip ;;
        --public)        PUBLIC_MODE=sslip; PUBLIC_FLAG_DEPRECATED=1 ;;   # warn once helpers exist (below)
        --domain)       shift; PUBLIC_DOMAIN="${1:-}"; PUBLIC_MODE=domain
                        [ -n "$PUBLIC_DOMAIN" ] || { echo "--domain requires a value, e.g. --domain example.com" >&2; exit 1; } ;;
        --domain=*)     PUBLIC_DOMAIN="${1#*=}"; PUBLIC_MODE=domain ;;
        # Print only the contiguous header comment block (usage) — not every
        # full-line comment in the script; ORG- marker lines are noise, skip them.
        -h|--help)      awk 'NR>1 { if (!/^#/) exit; if (/^# ?ORG-/) next; sub(/^# ?/, ""); print }' "$0"; exit 0 ;;
        *) echo "Unknown option: $1" >&2; exit 1 ;;
    esac
    shift
done

# A box installed with --no-root stays that way on every re-run (the nightly
# self-update runs this script with no flags).
if [ -f "$REPO/.env" ] && grep -q '^INSTALL_NO_ROOT=1' "$REPO/.env"; then NO_ROOT=1; fi
if [ "$NO_ROOT" = 1 ]; then
    [ "$PUBLIC_MODE" = none ] || { echo "--remote/--domain set up Caddy and need root; they cannot be combined with --no-root. On a private network use --lan-host <name>; otherwise reach the box over an SSH tunnel (see INSTALL.md, 'A machine without root')." >&2; exit 1; }
    [ -z "$CREATE_OWNER" ] || { echo "--create-owner needs root; it cannot be combined with --no-root." >&2; exit 1; }
    WITH_COMMAND_LOG=0   # auditd is root's; the daily security check still runs
fi

# --public is the old name for --remote; accept it but nudge toward the new flag.
[ "${PUBLIC_FLAG_DEPRECATED:-0}" = 1 ] && warn "--public is deprecated — use --remote (identical behavior): a remote HTTPS URL gated by your OWNER_TOKEN, not open access."

# ── Pinned third-party installers ─────────────────────────────────────────────
# Every script ShellTeam executes from the network is downloaded to a file and
# verified against a pinned sha256 BEFORE it runs — a changed (or compromised)
# upstream fails loudly instead of executing; the NodeSource one runs as root.
# When an upstream legitimately ships a new script the mismatch message prints
# the new hash: review the script, update the constant here, or re-run with
# SHELLTEAM_ALLOW_UNPINNED_INSTALLERS=1 to accept it once, with a warning.
#
# Pin VERSIONED artifacts wherever upstream publishes them. A "latest" URL and a
# sha256 are contradictory: the hash goes stale the moment upstream releases, and
# every fresh install then dies on a mismatch that is not a compromise. uv shipped
# 0.12.1 on 2026-08-03 and broke every install this way. A versioned URL is
# immutable, so the pin stays true until we deliberately bump it.
#
# Defined here, above print_plan, so `--plan` quotes the URLs the install really
# fetches instead of a copy that can drift.
NODESOURCE_SETUP_URL="https://deb.nodesource.com/setup_22.x"
NODESOURCE_SETUP_SHA256=575583bbac2fccc0b5edd0dbc03e222d9f9dc8d724da996d22754d6411104fd1
# Node floor: 22.19, what Pi (the included-models agent) requires. Node 20 is
# past its end of life (April 2026), so an older Node is replaced by 22.x.
node_too_old() {
    command -v node >/dev/null 2>&1 || return 0
    node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 19) ? 1 : 0)'
}
# A re-run keeps the Node the services already run on: without root that is one
# unpacked under the home, and a login shell finds the system's old one first
# (SHE-256).
use_recorded_node() {
    local unit="$HOME/.config/systemd/user/shellteam-ai-chat.service" recorded old_path="$PATH"
    [ -f "$unit" ] && node_too_old || return 0
    recorded="$(sed -n 's/^ExecStart=\([^ ]*\) .*/\1/p' "$unit" | head -1)"
    [ -x "$recorded" ] || return 0
    PATH="$(dirname "$recorded"):$PATH"
    if node_too_old; then PATH="$old_path"; return 0; fi
    log "Using the Node this install already runs on: $recorded (the one in PATH is too old)."
}
use_recorded_node
UV_VERSION=0.12.1
UV_INSTALL_URL="https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-installer.sh"
UV_INSTALL_SHA256=d3f5412d38c99f9d024901843bf98206f0d2c6dbe64df40d0b740e2751ca62c1
ANTIGRAVITY_INSTALL_URL="https://antigravity.google/cli/install.sh"
ANTIGRAVITY_INSTALL_SHA256=588bcc376fb7c3ba60f3720bccb3c431644e1e19aebffb32db2be857dcbd15d5

# ── --plan: the executable version of docs/FOOTPRINT.md ───────────────────────
# Prints every change the given flag combination would make, evaluated against
# THIS box (read-only checks only), then exits before anything is touched.
print_plan() {
    local modules="${REQUESTED_MODULES:-none (pure core)}"
    echo "ShellTeam install plan — nothing has been changed. (Full manifest: docs/FOOTPRINT.md)"
    echo
    if [ -n "$CREATE_OWNER" ]; then
        echo "OWNER BOOTSTRAP (--create-owner $CREATE_OWNER, as root):"
        echo "  + create user '$CREATE_OWNER' (adduser --disabled-password)"
        if [ "$KEEP_SUDO" = 1 ]; then
            echo "  + write /etc/sudoers.d/$CREATE_OWNER — '$CREATE_OWNER ALL=(ALL) NOPASSWD:ALL' (kept: --keep-sudo)"
        else
            echo "  + write /etc/sudoers.d/$CREATE_OWNER for the install run only — removed when it finishes"
            echo "    (agents then hold only this user's files; pass --keep-sudo to keep root access)"
        fi
        echo "  + loginctl enable-linger $CREATE_OWNER"
        echo "    (docker group: only added by the browser module, which needs the Docker socket)"
        echo "  + copy this repo to /home/$CREATE_OWNER and re-run the installer as them"
        echo
    fi
    echo "SYSTEM PACKAGES (apt, as root):"
    echo "  + curl ca-certificates git nginx libcap2-bin python3 python3-venv build-essential sqlite3"
    if node_too_old; then
        echo "  + nodejs 22.x (NodeSource apt repo; setup script sha256-pinned, see below)"
    else
        echo "  = node $(node -v 2>/dev/null) already present — kept as is"
    fi
    echo "  + gh (GitHub CLI; distro repo, else GitHub's signed apt repo) — non-fatal if unavailable"
    if [ "$PUBLIC_MODE" != none ]; then
        echo "  + caddy (Caddy's signed apt repo) — TLS reverse proxy for the public URL"
    fi
    if systemctl is-active --quiet nginx.service 2>/dev/null \
       || systemctl is-enabled --quiet nginx.service 2>/dev/null; then
        echo "  = an nginx service is active/enabled on this box — it is left UNTOUCHED"
        echo "    (ShellTeam runs its own systemd --user nginx on a free port next to it)"
    else
        echo "  + mask the system nginx.service (no nginx runs here today; apt's post-install"
        echo "    hook would otherwise auto-start it on :80). uninstall.sh unmasks it."
    fi
    echo
    echo "NETWORK-FETCHED INSTALLERS (downloaded to a file, sha256-verified against a"
    echo "pinned hash BEFORE running — a changed upstream aborts the install):"
    echo "  + $NODESOURCE_SETUP_URL (root) — only if Node is older than 22.19"
    echo "  + $UV_INSTALL_URL (user) -> ~/.local/bin/uv"
    echo "  + $ANTIGRAVITY_INSTALL_URL (user) -> ~/.local/bin/agy"
    echo
    echo "GLOBAL npm CLIs (only those not already installed; existing ones are never touched):"
    echo "  + claude (@anthropic-ai/claude-code), codex (@openai/codex), pi (@earendil-works/pi-coding-agent),"
    echo "    context7-mcp (@upstash/context7-mcp)"
    echo
    echo "THIS USER'S SYSTEMD (--user units; removed by uninstall.sh):"
    echo "  + ~/.config/systemd/user/shellteam-{api,ai-chat,nginx}.service"
    echo "  + ~/.config/systemd/user/shellteam-update.{service,timer} (inert unless AUTO_UPDATE=1)"
    echo "  + ~/.config/systemd/user/shellteam-security.{service,timer} (daily security check; messages you only when something is unusual)"
    [ "$WITH_COMMAND_LOG" -eq 1 ] && echo "  + install auditd; write /etc/audit/rules.d/shellteam.rules and /etc/systemd/system/user@$(id -u).service.d/shellteam-command-log.conf (command log; reversed by uninstall.sh)"
    case ",$REQUESTED_MODULES," in *,dreaming,*)
        echo "  + ~/.config/systemd/user/shellteam-dream.{service,timer} (dreaming module)" ;;
    esac
    echo "  + loginctl enable-linger $(id -un) (services survive logout; reversed by uninstall.sh --purge)"
    echo "  + write /etc/systemd/system/user@$(id -u).service.d/shellteam-restart.conf (Restart=always; reversed by uninstall.sh)"
    case ",$REQUESTED_MODULES," in *,browser,*)
        echo "  + write /etc/systemd/system/shellteam-browser-firewall.service (agent browser reaches only ports 80/443 of this host; reversed by uninstall.sh)" ;;
    esac
    echo
    echo "FILES WRITTEN (ShellTeam's own namespace only):"
    echo "  + $REPO/.env (from .env.example; auto-generates OWNER_TOKEN + SHELLTEAM_AI_TOKEN)"
    echo "  + ~/.local/state/shellteam/ (rendered nginx config, runtime state)"
    echo "  + ~/.shellteam/ (agent launch-layer, knowledge, session lineage)"
    echo "  modules: $modules"
    if [ "$PUBLIC_MODE" != none ]; then
        echo "  + /etc/caddy/Caddyfile (root) — TLS for ${PUBLIC_DOMAIN:-<dashed-ip>.sslip.io}"
    fi
    echo
    echo "PORTS (localhost binds; auto-picks the next free port if a default is taken):"
    echo "  api :8000, cockpit :3456. The file server has no port: it listens on a unix"
    echo "  socket in your runtime dir (\$XDG_RUNTIME_DIR/shellteam/files.sock)."
    case ",$REQUESTED_MODULES," in *,browser,*)
        echo "  browser module: Steel container on 127.0.0.1:3877 (STEEL_PORT — off :3000"
        echo "    deliberately, so your own dev servers can use it)" ;;
    esac
    echo
    echo "NEVER TOUCHED — the additive guarantee (pinned by tests/test_purity_gate.py):"
    echo "  your dotfiles and coding-agent config: ~/.bashrc, ~/.gitconfig, ~/.claude*,"
    echo "  ~/.codex, ~/.gemini, ~/.pi. Third-party installers that try to"
    echo "  edit shell profiles are snapshotted and reverted, loudly."
    echo
    echo "Run the same flags without --plan to install. Removal: ./uninstall.sh (--purge for state)."
}

if [ "$PLAN_ONLY" = 1 ] && [ "$NO_ROOT" != 1 ]; then   # --no-root has its own plan, after its checks
    print_plan
    exit 0
fi

# --create-owner <user>: the fresh-root-VPS bootstrap. Cloud images (DigitalOcean,
# Hetzner, OVH…) log you in as root, but ShellTeam runs as `systemd --user` under
# one non-root owner. Rather than make the operator hand-run the adduser / sudoers
# / linger / chown dance from the root-guard message below, do it here — as root,
# deliberately — and re-exec the installer as that user. Refuse-root stays the
# default for every OTHER invocation.
bootstrap_owner() {
    local user="$1" home leaf dest user_uid dest_uid fwd="" i=0 a
    printf '%s' "$user" | grep -qE '^[a-z_][a-z0-9_-]{0,31}$' \
        || die "Invalid owner username '$user' — use lowercase letters, digits, '-' and '_' (max 32 chars)."
    command -v adduser >/dev/null 2>&1 || die "--create-owner needs the 'adduser' command (Debian/Ubuntu)."
    if id "$user" >/dev/null 2>&1; then
        log "Owner user '$user' already exists — reusing it."
    else
        log "Creating owner user '$user'…"
        adduser --disabled-password --gecos "" "$user" >/dev/null || die "adduser '$user' failed."
    fi
    home="$(getent passwd "$user" | cut -d: -f6)"; home="${home:-/home/$user}"
    # The install run needs root (apt, Caddy, the systemd drop-in). Grant it for
    # THIS run and take it back at the end (below): the owner is the user every
    # agent runs as, so leaving passwordless sudo behind makes any agent action
    # root. On a shared box that is the whole blast radius; on a dedicated box
    # it buys nothing. --keep-sudo keeps the old behaviour deliberately.
    if [ "${KEEP_SUDO:-0}" = 1 ]; then
        log "Granting '$user' passwordless sudo (/etc/sudoers.d/$user, kept: --keep-sudo)…"
    else
        log "Granting '$user' passwordless sudo for the install run (/etc/sudoers.d/$user, removed afterwards)…"
    fi
    printf '%s ALL=(ALL) NOPASSWD:ALL\n' "$user" > "/etc/sudoers.d/$user"
    chmod 0440 "/etc/sudoers.d/$user"
    # Taken back however this run ends: an install interrupted halfway (Ctrl-C,
    # a dropped SSH session) used to leave every agent on the box with root.
    if [ "${KEEP_SUDO:-0}" != 1 ]; then
        # shellcheck disable=SC2064  # expand $user now: it is local to this function
        trap "rm -f '/etc/sudoers.d/$user'" EXIT INT TERM HUP
    fi
    leaf="$(basename "$REPO")"; dest="$home/$leaf"
    if [ "$REPO" != "$dest" ]; then
        if [ -e "$dest" ]; then
            # NEVER delete or overwrite an existing destination: a repeat of this
            # bootstrap must not become a data-loss operation (it would wipe the
            # live install's .env, rotate its secrets, and destroy any owner work
            # inside the checkout). Reuse only a recognizable ShellTeam tree,
            # untouched — updates are `git pull` + re-run THERE, not a re-copy —
            # and fail closed on an unrelated collision or foreign ownership.
            [ -f "$dest/install.sh" ] && [ -f "$dest/pyproject.toml" ] \
                && [ -f "$dest/frontend/dashboard.html" ] \
                || die "$dest already exists and is not a recognizable ShellTeam checkout — move it aside, or bootstrap a different owner name."
            user_uid="$(id -u "$user")"
            dest_uid="$(stat -c '%u' "$dest")"
            [ "$dest_uid" = "$user_uid" ] \
                || die "$dest already exists but is not owned by '$user'. Refusing to chown a live checkout recursively; fix its ownership explicitly, then re-run."
            log "Existing ShellTeam checkout at $dest — reusing it untouched (nothing copied, deleted, or chown'd)."
        else
            log "Copying ShellTeam → $dest…"
            cp -a "$REPO" "$dest"
            chown -R "$user:$user" "$dest"
        fi
    else
        # Root cloned straight into the owner's home (rare). Transfer an
        # initial root-owned clone once; a re-run over the owner's live
        # checkout must be a no-op, just like the copied-checkout path.
        user_uid="$(id -u "$user")"
        dest_uid="$(stat -c '%u' "$dest")"
        if [ "$dest_uid" = "$user_uid" ]; then
            log "Existing owner checkout at $dest — leaving ownership untouched."
        elif [ "$dest_uid" = "0" ]; then
            log "Transferring the initial root-owned checkout to '$user'…"
            chown -R "$user:$user" "$dest"
        else
            die "$dest is owned by uid $dest_uid, not root or '$user'. Refusing to change a live checkout recursively."
        fi
    fi
    log "Enabling linger for '$user' (user services survive logout / start at boot)…"
    loginctl enable-linger "$user" >/dev/null 2>&1 \
        || warn "could not enable linger for '$user' — run: sudo loginctl enable-linger $user"
    # Forward every flag EXCEPT the --create-owner pair to the real (non-root) run.
    while [ $i -lt ${#RAW_ARGS[@]} ]; do
        a="${RAW_ARGS[$i]}"
        case "$a" in
            --create-owner)   i=$((i + 1)) ;;                 # skip the flag AND its value
            --create-owner=*) ;;                              # skip (value is inline)
            *) fwd+="$(printf '%q ' "$a")" ;;
        esac
        i=$((i + 1))
    done
    log "Re-running the installer as '$user'…"
    if [ "$REPO" != "$dest" ]; then
        warn "The live install is now $dest (owned by '$user'). Edit .env and pull updates THERE — the original $REPO checkout is a stale copy."
    fi
    # `su -` starts a login session so `systemctl --user` has a runtime dir + bus.
    # A login shell also WIPES the environment, so anything the operator set for
    # this run has to be forwarded explicitly or it silently vanishes here. The
    # unpinned-installer escape hatch is printed by our own error message, and it
    # was a no-op on this path (the only path that provisions a customer box)
    # until it was forwarded: the re-exec dropped it and the install failed again
    # with the identical mismatch. Keep this list in sync with any operator-facing
    # env var install.sh honours.
    local env_fwd=""
    if [ "${SHELLTEAM_ALLOW_UNPINNED_INSTALLERS:-0}" = 1 ]; then
        env_fwd+="SHELLTEAM_ALLOW_UNPINNED_INSTALLERS=1 "
    fi
    # The re-exec'd run learns it was bootstrapped, so its closing note can say
    # how to re-run later (as root again) once its sudo is gone.
    env_fwd+="SHELLTEAM_OWNER_BOOTSTRAP=$(printf '%q' "$user") "
    local rc=0
    # `exec env VAR=… ./install.sh`: a bare `exec VAR=… cmd` is a bash error
    # ("exec: VAR=…: not found"), which silently broke every forwarded variable
    # until fresh-box QA ran this path with one set.
    su - "$user" -c "cd $(printf '%q' "$dest") && exec env ${env_fwd}./install.sh $fwd" || rc=$?
    if [ "${KEEP_SUDO:-0}" != 1 ]; then
        rm -f "/etc/sudoers.d/$user"
        log "Removed the install-time sudo of '$user' (/etc/sudoers.d/$user). Agents on this box run as '$user' with no root access."
        log "  To re-run the installer later (add --full, switch to --remote…): sudo ./install.sh --create-owner $user <flags>"
    fi
    exit "$rc"
}
if [ -n "$CREATE_OWNER" ]; then
    [ "$(id -u)" -eq 0 ] || die "--create-owner must be run as root (it creates the owner account): sudo ./install.sh --create-owner $CREATE_OWNER"
    bootstrap_owner "$CREATE_OWNER"   # creates the user + re-execs the installer as them, then exits
fi

# Discover this box's public IP (for sslip.io DNS + the dashboard host check).
public_ip() {
    curl -fsS --max-time 8 https://api.ipify.org 2>/dev/null \
        || curl -fsS --max-time 8 https://ifconfig.me 2>/dev/null \
        || hostname -I | awk '{print $1}'
}
gen_token() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
# Idempotent in-place set of KEY=VALUE in .env (hex token / dotted domain safe).
set_env() {
    if grep -q "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"
    else printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"; fi
}

if [ "$(id -u)" -eq 0 ]; then
    # Many cloud VPS images (DigitalOcean, OVH, Hetzner…) log you in as root by
    # default. ShellTeam runs as `systemd --user` services owned by one non-root
    # user, so it refuses root — but don't leave you stranded: show how to make
    # the owner account and re-run in one line.
    printf '\033[1;31mxx \033[0m %s\n' "Run ShellTeam as a normal (non-root) user, not root." >&2
    cat >&2 <<EOF

   ShellTeam's services run as \`systemd --user\`, owned by one non-root user.
   On a fresh root-only cloud box, let the installer create that user for you —
   it makes the account (sudo for the install run only, then removed; linger on)
   and re-runs itself as them. Any other flags you pass are forwarded to that run:

     sudo ./install.sh --create-owner shellteam            # + --remote, --full, …

   (Pick any username in place of \`shellteam\`.)
EOF
    exit 1
fi
if [ "$NO_ROOT" != 1 ]; then
    command -v sudo >/dev/null 2>&1 || die "sudo is required (on a machine where you have none: ./install.sh --no-root)."
fi
command -v systemctl >/dev/null 2>&1 || die "systemd is required (no systemctl found)."

# Package installs must never prompt: on a pristine box, tzdata's "Geographic
# area" dialog would hang the install at a real TTY (and garbage /etc/timezone
# on a piped one) — TZ=Etc/UTC gives it a valid answer outright. Exported so the
# piped NodeSource/Caddy setup scripts (run via `sudo -E`) inherit them; apt_get
# re-asserts both via `sudo env` because plain sudo's env policy may drop them.
export DEBIAN_FRONTEND=noninteractive TZ=Etc/UTC
apt_get() { sudo env DEBIAN_FRONTEND=noninteractive TZ=Etc/UTC apt-get "$@"; }

# nginx is found, never assumed: Debian keeps it in /usr/sbin (off a normal
# user's PATH), and a machine without root may only have one unpacked under the
# home dir. NGINX_BIN / NGINX_MIME (environment, then .env) name it outright.
saved_env() { [ -f "$REPO/.env" ] && grep "^$1=" "$REPO/.env" | head -1 | cut -d= -f2- || true; }
find_nginx() {
    local cand
    for cand in "${NGINX_BIN:-}" "$(saved_env NGINX_BIN)" "$(command -v nginx || true)" \
                /usr/sbin/nginx /usr/local/sbin/nginx /sbin/nginx "$HOME/.local/sbin/nginx" "$HOME/.local/bin/nginx"; do
        [ -n "$cand" ] && [ -x "$cand" ] && { printf '%s' "$cand"; return 0; }
    done
    return 1
}
find_mime() {  # find_mime <nginx binary>
    local cand prefix
    prefix="$(dirname "$(dirname "$(readlink -f "$1")")")"
    # The file that came with this binary first; the system's one last.
    local parent; parent="$(dirname "$prefix")"
    for cand in "${NGINX_MIME:-}" "$(saved_env NGINX_MIME)" "$prefix/etc/nginx/mime.types" \
                "${parent%/}/etc/nginx/mime.types" "$prefix/conf/mime.types" /etc/nginx/mime.types; do
        [ -n "$cand" ] && [ -f "$cand" ] && { printf '%s' "$cand"; return 0; }
    done
    return 1
}

# Is this home folder mounted from a file server (NFS and the like)? Then
# other machines see the same units and the same state (SHE-227/SHE-228).
home_is_shared() {
    case "${SHELLTEAM_SHARED_HOME:-}" in 1) return 0 ;; 0) return 1 ;; esac
    case "$(stat -f -c %T "$HOME" 2>/dev/null)" in
        nfs*|cifs|smb*|lustre|gpfs|afs|ceph|9p|fuse.sshfs|beegfs|panfs) return 0 ;;
    esac
    return 1
}

# Other people who can log in to this machine (a shared server, a VDI pool).
other_login_accounts() {
    getent passwd 2>/dev/null | awk -F: -v me="$(id -un)" \
        '$3 >= 1000 && $3 < 65000 && $1 != me && $7 !~ /(nologin|false)$/ { n++ } END { print n + 0 }'
}

# The browser refuses to run on a Docker network other containers can reach.
# Some machines cannot make a closed one, and fixing that takes root: say it
# first, with the exact request, instead of at the end (SHE-256). Only a
# warning: everything else installs without the browser.
warn_if_browser_cannot_start() {
    local err net=shellteam-browser-check
    [ "$(docker network inspect -f '{{index .Options "com.docker.network.bridge.enable_icc"}}' shellteam-browser-net 2>/dev/null)" = false ] && return 0
    if err="$(docker network create --driver bridge --opt com.docker.network.bridge.enable_icc=false "$net" 2>&1 >/dev/null)"; then
        docker network rm "$net" >/dev/null || warn "Could not remove the Docker network $net (a test network): docker network rm $net"
        return 0
    fi
    warn "The browser will not start on this machine: Docker cannot make a network closed to other containers."
    warn "  Docker says: $err"
    case "$err" in *br_netfilter*)
        warn "  Ask your IT team, as root:  modprobe br_netfilter && echo br_netfilter > /etc/modules-load.d/br_netfilter.conf"
        warn "  Then re-run the installer. Everything else installs without it." ;;
    esac
}

# ── --no-root: say everything that is missing BEFORE touching anything ────────
# A machine without root cannot have its gaps filled by apt, so the installer
# checks every requirement up front and lists them together, instead of dying
# on the first one halfway through.
preflight_no_root() {
    local problems=() c nginx_bin
    for c in curl git python3 make ss; do
        command -v "$c" >/dev/null 2>&1 || problems+=("'$c' is not installed.")
    done
    command -v g++ >/dev/null 2>&1 || command -v c++ >/dev/null 2>&1 \
        || problems+=("No C++ compiler (g++): the cockpit's terminal is compiled at install time.")
    if node_too_old; then
        problems+=("Node.js 22.19 or newer is needed; found: $(command -v node >/dev/null 2>&1 && node -v || echo none). Without root: download the Linux binaries from https://nodejs.org/en/download, unpack them under ~/.local/opt/ and put their bin/ first in PATH for this run (the installer records the path).")
    fi
    if nginx_bin="$(find_nginx)"; then
        find_mime "$nginx_bin" >/dev/null || problems+=("nginx was found at $nginx_bin but not its mime.types file. Set NGINX_MIME=/path/to/mime.types.")
    else
        problems+=("nginx is not installed. Without root: unpack a build under your home and set NGINX_BIN=/path/to/nginx (and NGINX_MIME=/path/to/mime.types).")
    fi
    export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
    systemctl --user show-environment >/dev/null 2>&1 \
        || problems+=("No systemd user session for $(id -un) (systemctl --user does not answer). Log in to this machine directly (ssh, not su) and re-run.")
    case ",$REQUESTED_MODULES,$(saved_env MODULES)," in *,browser,*)
        command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 \
            || problems+=("The browser module needs a Docker you can use without root (rootless Docker, or membership of the docker group): 'docker info' does not answer.") ;;
    esac
    if [ "${#problems[@]}" -gt 0 ]; then
        warn "This machine is not ready for ShellTeam $(git -C "$REPO" describe --tags 2>/dev/null || true) yet. Nothing was changed. Missing:"
        for c in "${problems[@]}"; do printf '     - %s\n' "$c" >&2; done
        die "Fix the ${#problems[@]} point(s) above (your IT team can install the system ones), then re-run ./install.sh --no-root."
    fi
    log "No-root install: every requirement is present; nothing below asks for root."
    case ",$REQUESTED_MODULES,$(saved_env MODULES)," in *,browser,*)
        [ "$PLAN_ONLY" = 1 ] || warn_if_browser_cannot_start ;;
    esac
}
if [ "$NO_ROOT" = 1 ]; then
    preflight_no_root
    if [ "$PLAN_ONLY" = 1 ]; then
        cat <<EOF
ShellTeam no-root install plan — nothing has been changed. (Full manifest: docs/FOOTPRINT.md)

This machine has everything the install needs. It will, as $(id -un) only:
  + install Python and Node dependencies inside $REPO
  + install missing agent CLIs under ~/.local (npm --prefix ~/.local)
  + write $REPO/.env with a strong OWNER_TOKEN (a machine without root is treated as shared)
  + write ~/.config/systemd/user/shellteam-*.{service,timer} and start them
  + keep runtime state under ~/.local/state/shellteam/
It will NOT: call sudo, install system packages, touch the system's nginx,
write under /etc, or set up Caddy.
Reach it over an SSH tunnel (the default: everything listens on localhost),
or add --lan-host <name> on a private network.
EOF
        exit 0
    fi
fi

# One home, one ShellTeam machine (SHE-227): the cockpit's state lives in the
# home folder. If the units there are pinned to another machine, this is a
# second machine on a shared home; stop here unless the owner is moving it.
PINNED_TO=""
[ -f "$HOME/.config/systemd/user/shellteam-ai-chat.service" ] \
    && PINNED_TO="$(sed -n 's/^ConditionHost=//p' "$HOME/.config/systemd/user/shellteam-ai-chat.service" | head -1)"
if [ -n "$PINNED_TO" ] && [ "$PINNED_TO" != "$(hostname)" ] && [ "$MOVE_HERE" != 1 ] && [ "$PLAN_ONLY" != 1 ]; then
    die "The ShellTeam in this home folder belongs to machine '$PINNED_TO', and this is '$(hostname)'. The home is shared; ShellTeam runs on one machine per home.
   To move it to this machine: stop it on '$PINNED_TO' (systemctl --user stop 'shellteam-*'), then run ./install.sh --move-here here.
   To run a second one: give it its own home folder (HOME=/local/path ./install.sh ...)."
fi

# ── 0. First-run questions (interactive human installs only) ──────────────────
# A first run at a terminal (TTY, no --minimal/--no-start, no .env yet) gets
# asked the two things that shape the install — how the box will be reached,
# and pure core vs the full harness — instead of silently defaulting and
# burying the options in the docs. Each answer maps to an existing flag
# (--remote/--domain, --full), so non-interactive runs — CI, coding agents
# piping stdin, and every re-run (.env exists) — behave exactly as before.
# A question is skipped when its flag already answered it.
choose_access_mode() {
    printf '\n'
    log "How will you access this ShellTeam box?  (Enter = 1; details: INSTALL.md §4)"
    cat <<'EOF'
     1) Private — this machine, plus my own devices via Tailscale  (default)
     2) From anywhere via a free HTTPS URL — no domain needed  (sslip.io + Caddy)
     3) At my own domain — needs A + *.A DNS records pointing at this box
EOF
    local choice
    read -r -p "   Choice [1-3]: " choice
    case "${choice:-1}" in
        1) TAILSCALE_HINT=1
           log "Private install — reachable on this box now; the two-step Tailscale bridge for your other devices is printed at the end." ;;
        2) PUBLIC_MODE=sslip
           log "Remote mode: free wildcard HTTPS URL (sslip.io + Caddy), gated by a strong auto-generated OWNER_TOKEN." ;;
        3) read -r -p "   Your domain (A + *.A records must already point at this box), e.g. example.com: " PUBLIC_DOMAIN
           [ -n "$PUBLIC_DOMAIN" ] || die "No domain entered — re-run and enter one, or use: ./install.sh --domain example.com"
           PUBLIC_MODE=domain ;;
        *) die "Invalid choice '$choice' — re-run and pick 1-3 (or pass --remote / --domain x.com / nothing for localhost)." ;;
    esac
}
choose_install_depth() {
    printf '\n'
    log "Which install?  (Enter = 1)"
    cat <<'EOF'
     1) Pure core — cockpit + terminal + file server. Agents spawn bit-identical
        to hand-run CLIs, zero injection. (Add the harness later: ./install.sh --full)
     2) Full harness — agents that know the box: system prompt + skills (live
        URLs, HTML reports, self-verification), a shared browser they can drive
        (needs Docker), and nightly knowledge consolidation.

     Both are additive: ShellTeam never modifies your existing agent setup
     (~/.claude, ~/.codex, …). The harness is composed at launch and applies
     only to agents run THROUGH ShellTeam — a CLI you run by hand in your own
     shell behaves exactly as before, whichever you pick.
EOF
    local choice
    read -r -p "   Choice [1-2]: " choice
    case "${choice:-1}" in
        1) ;;
        2) add_module persona; add_module browser; add_module dreaming; WITH_BROWSER=1; WITH_COMMAND_LOG=1 ;;
        *) die "Invalid choice '$choice' — re-run and pick 1-2 (or pass --full / --minimal)." ;;
    esac
}
if [ -t 0 ] && [ "$EXPLICIT_LOCAL" -eq 0 ] && [ ! -f "$REPO/.env" ]; then
    [ "$PUBLIC_MODE" = none ] && choose_access_mode
    [ -z "$REQUESTED_MODULES" ] && choose_install_depth
fi

# `systemctl --user` needs THIS user's systemd instance + its D-Bus session bus.
# In a normal login session both are already up. But the standard fresh-cloud-VPS
# path — create the owner account, then `su - owner` to install (exactly what our
# root-guard message tells you to do) — has NO active session: XDG_RUNTIME_DIR is
# unset and user@UID.service isn't running, so every `systemctl --user` call dies
# with "Failed to connect to bus: No medium found". Bootstrap it once, up front:
# enable lingering (which starts user@UID.service), point the env at the runtime
# dir, and wait for the bus socket to actually appear before we rely on it.
# The whole stack lives under this user's systemd manager (user@UID.service).
# Linger keeps that manager alive with no login session, but if the manager
# EXITS on its own nothing restarts it: only a fresh login brings it back.
# And exiting is exactly what a broadcast signal makes it do: a stray `kill -1`
# or a broad `pkill` from ANY process of this user (an agent cleaning up after
# itself, say) reaches the manager, which treats SIGINT/SIGTERM as exit.target,
# so every ShellTeam unit stops and the box stays dark until a human logs in
# (a 3.5h outage on 2026-09-07). A system-level drop-in makes systemd restart
# the manager unconditionally instead — the one root-owned file we write.
# See docs/decisions/20260907-user-manager-restart-always.md.
harden_user_manager() {
    local dropin
    dropin="/etc/systemd/system/user@$(id -u).service.d/shellteam-restart.conf"
    if sudo mkdir -p "$(dirname "$dropin")" 2>/dev/null \
        && printf '%s\n' \
            '# Written by ShellTeam install.sh; removed by uninstall.sh.' \
            '# ShellTeam runs under this user manager. If a broadcast signal (kill -1,' \
            '# a broad pkill) makes the manager exit, linger does NOT restart it and' \
            '# every service stays down until the next login. Restart it, always.' \
            '[Unit]' \
            'StartLimitIntervalSec=0' \
            '[Service]' \
            'Restart=always' \
            'RestartSec=2' \
            | sudo tee "$dropin" >/dev/null 2>&1 \
        && sudo systemctl daemon-reload 2>/dev/null; then
        return 0
    fi
    warn "Could not write $dropin — if your user manager ever exits, services stay down until you log in."
}

ensure_user_bus() {
    export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
    # Always enable lingering: it keeps user services running after logout / starts
    # them at boot, AND on a session-less install (`su - owner`) it's what brings
    # user@UID.service — and thus the bus — up in the first place.
    if [ "$NO_ROOT" = 1 ]; then
        # No root: many systems let a user turn linger on for their own account.
        # The root-owned user-manager drop-in is skipped.
        if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]; then
            loginctl enable-linger "$(id -un)" >/dev/null 2>&1 || true
            [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" = yes ] || NO_LINGER=1
        fi
    else
        sudo loginctl enable-linger "$(id -un)" >/dev/null 2>&1 \
            || warn "Could not enable linger — services will stop when you log out."
        harden_user_manager
    fi
    systemctl --user show-environment >/dev/null 2>&1 && return 0
    log "Waiting for your user systemd instance to come up…"
    for _ in $(seq 1 40); do
        systemctl --user show-environment >/dev/null 2>&1 && return 0
        sleep 0.25
    done
    die "Your user systemd instance never came up (no bus at $XDG_RUNTIME_DIR/bus).
   If you installed via 'su', either log in as this user directly
   (ssh $(id -un)@<host>) and re-run, or run:
       sudo loginctl enable-linger $(id -un)
   then re-run ./install.sh."
}

# ── 1. System packages ────────────────────────────────────────────────────────
# We run nginx as our own systemd --user instance (custom config, a unix socket).
# On a box with no nginx yet, apt's post-install hook would auto-start the
# system nginx.service and grab :80 — mask it BEFORE apt so the only nginx
# running is ours. But an nginx the operator already runs (or has enabled) is
# THEIR web server — the additive guarantee says never touch it; our file
# server simply auto-picks a free port next to it.
if [ "$NO_ROOT" = 1 ]; then
    :   # the system's nginx service, if any, is not ours to mask
elif systemctl is-active --quiet nginx.service 2>/dev/null \
   || systemctl is-enabled --quiet nginx.service 2>/dev/null; then
    log "Existing system nginx detected — leaving it untouched (ShellTeam runs its own --user nginx on a unix socket)."
else
    log "Masking system nginx.service (we run nginx as a --user instance)…"
    sudo systemctl mask nginx.service >/dev/null 2>&1 || true
fi

# build-essential: node-pty (the cockpit's terminal) ships no linux prebuilds and
# compiles from source at npm-install time — a fresh box without make/g++ dies there.
# sqlite3 is here because the agent persona describes it as available — a
# claim must be provisioned true, not aspirational (and it's the zero-config
# database an agent reaches for when a user's app needs one).
PKGS=(curl ca-certificates git nginx libcap2-bin python3 python3-venv build-essential sqlite3)
# Re-runs must not need root: --create-owner removes the owner's sudo after the
# first install (docs/decisions/20260907-*), and the daily self-updater re-runs
# this script as that owner. When every package is already present there is
# nothing for apt to do, so don't ask sudo for it. When something IS missing
# and sudo would prompt with no terminal, say so instead of hanging or dying
# mid-install with "a password is required".
ensure_system_packages() {
    local pkg missing=()
    for pkg in "${PKGS[@]}"; do
        dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q "install ok installed" || missing+=("$pkg")
    done
    if [ "${#missing[@]}" -eq 0 ]; then
        log "System packages already installed — skipping apt."
        return 0
    fi
    if ! sudo -n true 2>/dev/null && [ ! -t 0 ]; then
        die "Missing system packages (${missing[*]}) and sudo needs a password with no terminal to ask on.
   Re-run as root:  sudo ./install.sh --create-owner $(id -un) <your flags>"
    fi
    log "Installing system packages (apt): ${missing[*]}…"
    apt_get update -qq
    apt_get install -y -qq "${missing[@]}"
}
if [ "$NO_ROOT" = 1 ]; then
    log "No-root install: using the tools already on this machine (checked above), no apt."
else
    ensure_system_packages
fi

fetch_pinned_installer() {  # <url> <pinned-sha256> — prints the downloaded path
    local url="$1" pinned="$2" f actual
    f="$(mktemp /tmp/shellteam-installer.XXXXXX)"
    curl -fsSL "$url" -o "$f" || { rm -f "$f"; die "Download failed: $url"; }
    actual="$(sha256sum "$f" | cut -d' ' -f1)"
    if [ "$actual" != "$pinned" ]; then
        if [ "${SHELLTEAM_ALLOW_UNPINNED_INSTALLERS:-0}" = 1 ]; then
            warn "UNPINNED installer accepted (SHELLTEAM_ALLOW_UNPINNED_INSTALLERS=1): $url sha256 $actual (pinned: $pinned)"
        else
            rm -f "$f"
            die "Installer script changed upstream: $url
   pinned sha256: $pinned
   actual sha256: $actual
 Upstream may have shipped a legitimate update — or something worse. Review the
 script at that URL; if it looks right, update the pinned hash in install.sh
 (or re-run with SHELLTEAM_ALLOW_UNPINNED_INSTALLERS=1 to accept it once)."
        fi
    fi
    printf '%s' "$f"
}

# ── 2. Node.js (22.19+) ───────────────────────────────────────────────────────
if [ "$NO_ROOT" != 1 ] && node_too_old; then
    log "Installing Node.js 22.x…"
    NODESOURCE_SCRIPT="$(fetch_pinned_installer "$NODESOURCE_SETUP_URL" "$NODESOURCE_SETUP_SHA256")"
    sudo -E bash "$NODESOURCE_SCRIPT"
    rm -f "$NODESOURCE_SCRIPT"
    apt_get install -y -qq nodejs
fi
NODE="$(command -v node)"
log "node: $NODE ($(node -v))"

# Third-party installers (uv, Antigravity) like to append PATH lines to shell
# profiles — but the additive guarantee (docs/FOOTPRINT.md) says ShellTeam never
# edits the owner's dotfiles. Their binaries land in ~/.local/bin, which the
# cockpit's rendered PATH already includes, so those edits are unnecessary here.
# Snapshot the common profile files around such an installer and restore any it
# touched — loudly, never silently.
PROFILE_FILES=("$HOME/.bashrc" "$HOME/.profile" "$HOME/.bash_profile"
               "$HOME/.zshrc" "$HOME/.zprofile" "$HOME/.config/fish/conf.d")
run_preserving_dotfiles() {
    local desc="$1"; shift
    local snap rc=0 i f
    snap="$(mktemp -d)"
    for i in "${!PROFILE_FILES[@]}"; do
        f="${PROFILE_FILES[$i]}"
        [ -e "$f" ] && cp -a "$f" "$snap/$i"
    done
    "$@" || rc=$?
    for i in "${!PROFILE_FILES[@]}"; do
        f="${PROFILE_FILES[$i]}"
        if [ -e "$snap/$i" ]; then
            if ! diff -rq "$snap/$i" "$f" >/dev/null 2>&1; then
                warn "$desc modified $f — restoring it (ShellTeam never edits shell dotfiles; see docs/FOOTPRINT.md)."
                rm -rf "$f" && cp -a "$snap/$i" "$f"
            fi
        elif [ -e "$f" ]; then
            warn "$desc created $f — removing it (ShellTeam never edits shell dotfiles; see docs/FOOTPRINT.md)."
            rm -rf "$f"
        fi
    done
    rm -rf "$snap"
    return $rc
}

# ── 3. uv (Python package manager) ────────────────────────────────────────────
if ! command -v uv >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/uv" ]; then
    log "Installing uv…"
    # UV_NO_MODIFY_PATH: uv's installer otherwise appends to ~/.profile &
    # friends and drops a fish conf.d file. The wrapper is belt-and-suspenders.
    UV_SCRIPT="$(fetch_pinned_installer "$UV_INSTALL_URL" "$UV_INSTALL_SHA256")"
    run_preserving_dotfiles "The uv installer" \
        env UV_NO_MODIFY_PATH=1 sh "$UV_SCRIPT"
    rm -f "$UV_SCRIPT"
fi
UV="$(command -v uv || echo "$HOME/.local/bin/uv")"
[ -x "$UV" ] || die "uv install failed."
log "uv: $UV"

# ── 4. Python deps ────────────────────────────────────────────────────────────
# --frozen: install exactly the committed uv.lock — a release must be
# reproducible from its commit, so there is no live re-resolution and no
# fallback to a different dependency set. Failure is a hard stop.
log "Syncing Python dependencies (locked)…"
if ! ( cd "$REPO" && "$UV" sync --frozen 2>&1 | tee /tmp/shellteam-uv-sync.log >/dev/null ); then
    warn "uv sync --frozen failed — last lines:"
    tail -20 /tmp/shellteam-uv-sync.log >&2 || true
    die "Python dependency sync failed (full log: /tmp/shellteam-uv-sync.log). The lockfile pins the exact release set — fix the error rather than installing something else."
fi

# ── 5. ai-chat Node deps ──────────────────────────────────────────────────────
# Installed beside the current ones, then swapped in: the running cockpit keeps
# its files until it restarts, and a failed npm leaves it whole. `npm ci` in
# place deletes them first, which on NFS fails halfway on the ones it has open
# (SHE-256). Renaming works there.
remove_old_cockpit_deps() {
    local dir
    for dir in "$REPO"/computer/ai-chat/.npm-old.* "$REPO"/computer/ai-chat/.npm-new.*; do
        [ -e "$dir" ] || continue
        rm -rf "$dir" 2>/dev/null || log "  $dir is still in use; the next run removes it."
    done
}
install_cockpit_deps() {
    local chat="$REPO/computer/ai-chat" new old
    remove_old_cockpit_deps
    new="$(mktemp -d "$chat/.npm-new.XXXXXX")"
    cp "$chat/package.json" "$chat/package-lock.json" "$new/"
    if ! ( cd "$new" && npm ci --omit=dev --no-audit --no-fund ); then
        rm -rf "$new"
        die "npm could not install the cockpit's dependencies (its output is above). The ones in use were not touched."
    fi
    if [ -e "$chat/node_modules" ]; then
        old="$(mktemp -d "$chat/.npm-old.XXXXXX")"
        mv "$chat/node_modules" "$old/node_modules"
    fi
    mv "$new/node_modules" "$chat/node_modules"
    rm -rf "$new"
    [ -z "${old:-}" ] || rm -rf "$old" 2>/dev/null || log "  The previous dependencies are still in use; they are removed once the cockpit has restarted."
}
if [ -f "$REPO/computer/ai-chat/package.json" ]; then
    log "Installing ai-chat dependencies…"
    install_cockpit_deps
fi

# ── 6. Coding-agent CLIs and shared-harness tools ─────────────────────────────
log "Installing coding-agent CLIs and shared-harness tools (npm -g)…"
FAILED_TOOLS=()
# Best-effort version string for a CLI, for the install log — support questions
# almost always start with "which version of the agent CLI is this box running?".
#
# The probe runs against a DISPOSABLE home: even `--version` is side-effectful
# on some of these CLIs (codex populates CODEX_HOME, others initialize their
# home or XDG directories), and letting that hit the owner's real dotfiles would
# break the footprint guarantee that ShellTeam never writes ~/.codex, ~/.pi,
# etc. Redirecting HOME plus each specific override the CLIs honor keeps the
# probe read-only from the owner's point of view.
cli_version() {
    local v tmp
    tmp="$(mktemp -d /tmp/shellteam-cliver.XXXXXX)" || { printf 'unknown'; return; }
    v="$(HOME="$tmp" CODEX_HOME="$tmp/codex" \
         XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" \
         XDG_DATA_HOME="$tmp/data" XDG_STATE_HOME="$tmp/state" \
         "$1" --version 2>/dev/null | head -1 | tr -d '\r' \
         | grep -oE '[0-9]+(\.[0-9]+)+' | head -1)" || v=""
    rm -rf "$tmp"
    printf '%s' "${v:-unknown}"
}

npm_global_command() {
    # Without root a CLI goes under ~/.local (its bin is on the cockpit's PATH).
    if [ "$NO_ROOT" = 1 ]; then printf 'npm install -g --prefix ~/.local'; else printf 'sudo npm install -g'; fi
}

install_cli() {
    local bin="$1" pkg="$2"
    if command -v "$bin" >/dev/null 2>&1; then
        # Existing user-managed CLIs win: ShellTeam is additive and never
        # replaces them. Coding-agent CLIs are deliberately installed at
        # latest, not pinned — new models need new CLIs
        # (docs/decisions/20260719-release-qa-hardening.md).
        #
        # But "install latest" only helps a FRESH box: here the CLI predates
        # ShellTeam and may be old enough that new models 4xx. We must not
        # upgrade it (that would be mutating the user's tooling), so say how
        # — an unexplained model error is a much worse first run.
        log "  $bin already installed at $(command -v "$bin") — version $(cli_version "$bin"), leaving it untouched"
        log "    (if a model is rejected as unknown, this CLI is likely too old: $(npm_global_command) $pkg@latest)"
    else
        local npm_global=(sudo npm install -g)
        [ "$NO_ROOT" = 1 ] && npm_global=(npm install -g --prefix "$HOME/.local")
        if "${npm_global[@]}" "$pkg" 2>&1 | tee "/tmp/shellteam-npm-$bin.log" >/dev/null; then
            log "  installed $pkg"
        else
            warn "  failed to install $pkg — last lines:"
            tail -3 "/tmp/shellteam-npm-$bin.log" >&2 || true
            FAILED_TOOLS+=("$bin: $(npm_global_command) $pkg")
        fi
    fi
}

# Antigravity is a native binary, not an npm package. Its official installer
# places `agy` in ~/.local/bin, which is already part of the cockpit service's
# rendered PATH (AGENT_PATH below). Keep this separate from install_cli so a
# fresh native box gets the CLI the registry actually launches.
install_agy() {
    rm -f /tmp/shellteam-agy-install.log
    if command -v agy >/dev/null 2>&1 || [ -x "$HOME/.local/bin/agy" ]; then
        log "  agy already installed"
    elif AGY_SCRIPT="$(fetch_pinned_installer "$ANTIGRAVITY_INSTALL_URL" "$ANTIGRAVITY_INSTALL_SHA256")" \
        && run_preserving_dotfiles "The Antigravity installer" \
            bash -c "bash '$AGY_SCRIPT' >/tmp/shellteam-agy-install.log 2>&1; rc=\$?; rm -f '$AGY_SCRIPT'; exit \$rc"; then
        if [ -x "$HOME/.local/bin/agy" ]; then
            log "  installed Antigravity CLI (agy)"
        else
            warn "  Antigravity installer completed but $HOME/.local/bin/agy is missing"
            FAILED_TOOLS+=("agy (Antigravity): see https://antigravity.google/cli")
        fi
    else
        warn "  failed to install the Antigravity CLI."
        # No log: its installer was refused or not downloaded (said just above).
        [ ! -f /tmp/shellteam-agy-install.log ] || tail -3 /tmp/shellteam-agy-install.log >&2
        FAILED_TOOLS+=("agy (Antigravity): see https://antigravity.google/cli")
    fi
}

# GitHub CLI — powers the 1-click GitHub connect (device flow) in onboarding /
# Settings so every coding agent pushes, pulls, and opens PRs as the owner. Not an
# npm package: try the distro repo first (recent Ubuntu universe has it), then
# GitHub's official apt repo (Debian / older Ubuntu). Non-fatal — the core stack
# runs without it; only the GitHub connect card needs it. Without this, a fresh
# box's connect flow failed with "bash: gh: command not found" (SHE-78).
install_gh() {
    if command -v gh >/dev/null 2>&1; then
        log "  gh already installed ($(command -v gh))"
        return
    fi
    if [ "$NO_ROOT" = 1 ]; then
        warn "  gh (GitHub CLI) is not installed and installing it needs root: the GitHub connect card stays off until it is on PATH (https://github.com/cli/cli#installation has a no-root tarball)."
        return
    fi
    log "Installing GitHub CLI (gh)…"
    if apt_get install -y -qq gh >/tmp/shellteam-gh.log 2>&1 && command -v gh >/dev/null 2>&1; then
        log "  installed gh from the distro repo"
        return
    fi
    sudo mkdir -p -m 755 /etc/apt/keyrings
    if curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null \
        && sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
        && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null \
        && apt_get update -qq \
        && apt_get install -y -qq gh; then
        log "  installed gh from cli.github.com"
    else
        warn "  could not install gh — the GitHub connect card won't work until you install it (https://github.com/cli/cli#installation)."
        FAILED_TOOLS+=("gh: https://github.com/cli/cli#installation")
    fi
}

install_cli claude   "@anthropic-ai/claude-code"
install_cli codex    "@openai/codex"
install_agy
install_cli pi "@earendil-works/pi-coding-agent"
install_gh
# The shared Context7 MCP is part of the harness every cockpit agent receives.
# Keeping the executable installed on native boxes makes the same MCP entry
# functional for Claude, Codex, Antigravity, and Pi.
install_cli context7-mcp "@upstash/context7-mcp"

# ── 7. .env (generate + auto-fill secret) ─────────────────────────────────────
ENV_FILE="$REPO/.env"
if [ ! -f "$ENV_FILE" ]; then
    log "Creating .env from .env.example…"
    cp "$REPO/.env.example" "$ENV_FILE"
fi
chmod 600 "$ENV_FILE"

# Read one KEY= value from .env. The `|| true` is load-bearing under
# `set -euo pipefail`: grep exits 1 when the key is absent, which pipefail would
# turn into a script-killing failure of the whole command substitution — before
# any `${x:-default}` on the same line could run. So a hand-written .env missing
# a key must not abort the install; it falls through to the caller's default.
env_val() { grep "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- || true; }

# systemd EnvironmentFile= does NOT strip inline comments — `KEY=   # note`
# gives the service a garbage non-empty value (silent auth failures). Strip the
# pattern from existing .env files that copied the old template.
if grep -qE '^[A-Z_]+=[[:space:]]*#' "$ENV_FILE"; then
    warn "Stripping inline comments from .env assignments (systemd would read them as values):"
    grep -E '^[A-Z_]+=[[:space:]]*#' "$ENV_FILE" | cut -d= -f1 | sed 's/^/    /' >&2
    sed -i -E 's/^([A-Z_]+=)[[:space:]]*#.*$/\1/' "$ENV_FILE"
fi

# Merge the requested modules (--full / the interactive chooser) into .env
# MODULES (additive; re-runs preserve what is already enabled — granular
# control, e.g. composio/linear or dropping a module, is editing MODULES in
# .env and re-running). The final value also drives the Steel container: a box
# whose .env says "browser" keeps getting its container re-provisioned on
# plain re-runs.
CUR_MODULES="$(env_val MODULES)"
for m in $(printf '%s' "$REQUESTED_MODULES" | tr ',' ' '); do
    case ",$CUR_MODULES," in
        *",$m,"*) ;;
        *) CUR_MODULES="${CUR_MODULES:+$CUR_MODULES,}$m" ;;
    esac
done
if [ -n "$REQUESTED_MODULES" ] || ! grep -q '^MODULES=' "$ENV_FILE"; then
    set_env MODULES "$CUR_MODULES"
fi
if [ -n "$CUR_MODULES" ]; then
    log "Modules enabled: $CUR_MODULES"
else
    log "Pure core (no modules): cockpit agents get zero ShellTeam injection."
    log "  Add the full harness anytime: ./install.sh --full"
fi
case ",$CUR_MODULES," in
    *,browser,*)
        if [ "$WITH_BROWSER" -eq 0 ]; then
            WITH_BROWSER=1; log "browser module in .env — provisioning the Steel container."
        fi ;;
esac

# Control-plane state (report/port visibility, profile) lives under
# ~/.local/state/shellteam/data by default. Migrate the owner's state if an
# older install left it at the Cloud-era default /data/users/<OWNER_ID>.
OWNER_ID_EARLY="$(env_val OWNER_ID)"; OWNER_ID_EARLY="${OWNER_ID_EARLY:-owner}"
NEW_STATE_DATA="$HOME/.local/state/shellteam/data"
if ! grep -q '^DATA_DIR=' "$ENV_FILE" \
    && [ -d "/data/users/$OWNER_ID_EARLY" ] \
    && [ ! -d "$NEW_STATE_DATA/$OWNER_ID_EARLY" ]; then
    log "Migrating control-plane state /data/users/$OWNER_ID_EARLY → $NEW_STATE_DATA (old DATA_DIR default)…"
    mkdir -p "$NEW_STATE_DATA"
    cp -a "/data/users/$OWNER_ID_EARLY" "$NEW_STATE_DATA/" \
        || warn "state migration copy failed — check /data/users/$OWNER_ID_EARLY manually"
fi
mkdir -p "$NEW_STATE_DATA"

# Auto-generate SHELLTEAM_AI_TOKEN if blank OR absent. A .env written by hand or
# by a provisioner (OWNER_TOKEN/OWNER_EMAIL only) has no such line; a sed-only
# replace matched nothing and left the box with an empty secret, so no in-box
# agent could share a port, publish a report or name an app.
ensure_ai_token() {
    if grep -q '^SHELLTEAM_AI_TOKEN=.\+' "$ENV_FILE"; then return 0; fi
    set_env SHELLTEAM_AI_TOKEN "$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    log "Generated SHELLTEAM_AI_TOKEN."
}
ensure_ai_token

# ── 7b. Public bind: domain + IP + strong token (optional) ────────────────────
# --public  → free wildcard DNS at <dashed-ip>.sslip.io (no domain needed).
# --domain  → your own domain (needs A + *.A records at this box).
# Either way: set APP_DOMAIN/VPS_IP, force a strong OWNER_TOKEN (the whole auth
# boundary on a public bind), and free :80/:443 for Caddy by moving the file
# server off :80. The actual Caddy install happens after services start (§12).
PUBLIC_TOKEN=""   # non-empty only when we generated one to show the human
if [ "$PUBLIC_MODE" != none ]; then
    IP="$(public_ip)"
    [ -n "$IP" ] || die "Could not determine this box's public IP (needed for a public URL)."
    if [ "$PUBLIC_MODE" = sslip ]; then
        PUBLIC_DOMAIN="${IP//./-}.sslip.io"   # dashed form = one clean DNS label
        log "No domain given — using free wildcard DNS: $PUBLIC_DOMAIN"
    else
        log "Public domain: $PUBLIC_DOMAIN (IP $IP)"
        if command -v dig >/dev/null 2>&1; then
            for h in "$PUBLIC_DOMAIN" "dnsprobe.$PUBLIC_DOMAIN"; do
                got="$(dig +short "$h" 2>/dev/null | tail -1)"
                if [ "$got" != "$IP" ]; then
                    if [ "${SKIP_DNS_CHECK:-0}" = "1" ]; then
                        warn "DNS: $h → '${got:-nothing}', expected $IP (continuing: SKIP_DNS_CHECK=1)."
                    else
                        die "DNS: $h resolves to '${got:-nothing}', expected $IP.
    Point  A $PUBLIC_DOMAIN  and  A *.$PUBLIC_DOMAIN  at $IP, wait for propagation, then re-run.
    (Caddy cannot issue a cert until DNS is right. Override with SKIP_DNS_CHECK=1 if your DNS is genuinely correct but weird.)"
                    fi
                fi
            done
        else
            warn "dig not found — skipping DNS pre-check. Ensure  A $PUBLIC_DOMAIN  and  A *.$PUBLIC_DOMAIN  point at $IP."
        fi
    fi
    set_env APP_DOMAIN "$PUBLIC_DOMAIN"
    set_env VPS_IP "$IP"
    # OWNER_TOKEN is the whole auth boundary on a public bind, so it MUST be
    # strong. Keep an existing token only if it clears a length floor (the
    # 64-hex token gen_token produces always does, so re-running --public is
    # idempotent); otherwise — including a short/memorable one set while
    # experimenting locally — regenerate so we never expose the box with a weak
    # secret. Override with KEEP_WEAK_TOKEN=1 if you really mean to.
    CUR_TOKEN="$(env_val OWNER_TOKEN)"
    if [ "${#CUR_TOKEN}" -ge 32 ]; then
        log "Keeping existing strong OWNER_TOKEN (${#CUR_TOKEN} chars)."
    elif [ -n "$CUR_TOKEN" ] && [ "${KEEP_WEAK_TOKEN:-0}" = "1" ]; then
        warn "Keeping a weak OWNER_TOKEN (${#CUR_TOKEN} chars) because KEEP_WEAK_TOKEN=1 — this box is only as safe as that token."
    else
        [ -n "$CUR_TOKEN" ] && warn "Existing OWNER_TOKEN is weak (${#CUR_TOKEN} chars) — regenerating a strong one for the public bind (set KEEP_WEAK_TOKEN=1 to keep it)."
        PUBLIC_TOKEN="$(gen_token)"
        set_env OWNER_TOKEN "$PUBLIC_TOKEN"
        log "Generated a strong OWNER_TOKEN for the public bind."
    fi
fi

# ── 7b'. No root / private network ────────────────────────────────────────────
# A machine without root is a work machine: assume other people can log in to
# it. An empty OWNER_TOKEN means "this machine is mine alone" (localhost-trust),
# so a no-root install always has a strong one.
ensure_strong_token() {
    local cur; cur="$(env_val OWNER_TOKEN)"
    if [ "${#cur}" -ge 32 ]; then return 0; fi
    PUBLIC_TOKEN="$(gen_token)"
    set_env OWNER_TOKEN "$PUBLIC_TOKEN"
    log "Generated a strong OWNER_TOKEN ($1)."
}
if [ "$NO_ROOT" = 1 ]; then
    set_env INSTALL_NO_ROOT 1
    ensure_strong_token "a machine without root is treated as shared"
fi
# --lan-host: the box is reached directly over a private network, by name, with
# no wildcard DNS and no Caddy. The control plane and the cockpit listen on the
# network interface; both check the sign-in themselves. This is plain HTTP:
# right for a company VPN, never for the open internet.
merge_host_names() {  # merge_host_names <new> <saved>: both lists, each name once
    printf '%s,%s' "$1" "$2" | tr ',' '\n' | awk 'NF && !seen[$0]++' | paste -sd, - | tr -d '\n'
}
if [ -n "$LAN_HOSTS" ]; then
    LAN_HOSTS="$(printf '%s' "$LAN_HOSTS" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
    printf '%s' "$LAN_HOSTS" | grep -Eq '^[a-z0-9.-]+(,[a-z0-9.-]+)*$' \
        || die "--lan-host takes host names separated by commas (got '$LAN_HOSTS')."
    # Names from an earlier run stay: naming one here must not lock out another.
    LAN_HOSTS="$(merge_host_names "$LAN_HOSTS" "$(env_val SIBLING_PORT_HOSTS)")"
    set_env SIBLING_PORT_HOSTS "$LAN_HOSTS"
    # Agents learn the box's address from APP_DOMAIN: left at localhost, every
    # link they write is dead from the laptop that opens the box (SHE-248).
    case "$(env_val APP_DOMAIN)" in ""|localhost) set_env APP_DOMAIN "${LAN_HOSTS%%,*}" ;; esac
    set_env API_HOST 0.0.0.0
    set_env AI_CHAT_HOST 0.0.0.0
    ensure_strong_token "the box is reached from other machines"
    warn "--lan-host: ShellTeam will answer on this machine's network interfaces over plain HTTP, as: $LAN_HOSTS"
    warn "  Right for a private network (a company VPN). Do NOT use it on a machine with a public address: use --remote or --domain there."
fi
# A plain local install keeps no token (your own machine, localhost only). Say
# so when the machine is visibly shared.
if [ -z "$(env_val OWNER_TOKEN)" ] && [ "$(other_login_accounts)" -gt 0 ]; then
    warn "Other accounts can log in to this machine, and this install has no OWNER_TOKEN: any of them can use your ShellTeam."
    warn "  Re-run with --no-root (generates a token, asks for no root), or set a strong OWNER_TOKEN in $ENV_FILE."
fi

# ── 7c. Fit alongside whatever else the box already runs ──────────────────────
# ShellTeam is an additive layer, not a landgrab. If a default loopback port is
# already taken (a production app on :8000, …), move OUR service
# to the next free port and record it in .env — never fight for a port or make
# the operator hand-edit config to install. A port that's free, or already served
# by our own unit (an idempotent re-run), is left untouched. The re-run check
# needs the user bus, so bring it up first (idempotent; the systemd step re-uses
# it). Caddy's :80/:443 are handled separately in §12, not here.
ensure_user_bus
port_in_use() { ss -ltn "( sport = :$1 )" 2>/dev/null | grep -q LISTEN; }
autopick_port() {  # autopick_port ENV_KEY DEFAULT OUR_UNIT
    local key="$1" def="$2" unit="$3" cur next
    cur="$(env_val "$key")"; cur="${cur:-$def}"
    if ! port_in_use "$cur" || systemctl --user is-active --quiet "$unit" 2>/dev/null; then
        return
    fi
    next=$((cur + 1))
    while port_in_use "$next"; do next=$((next + 1)); done
    set_env "$key" "$next"
    warn "Port :$cur is already in use — moving $key to :$next (override in $ENV_FILE)."
}
autopick_port API_PORT     8000 shellteam-api
autopick_port AI_CHAT_PORT 3456 shellteam-ai-chat

# ── 8. nginx: the file server ─────────────────────────────────────────────────
# It listens on a unix socket in the owner's runtime dir, not on a port: it has
# no auth of its own, and a loopback port is open to every account on the
# machine (SHE-226). So there is no port to pick and no capability to grant.
# On Debian, nginx lands in /usr/sbin which is NOT in a normal user's PATH
# (Ubuntu puts sbin on PATH) — a bare `command -v nginx` comes back empty and,
# under `set -e`, killed the install here with no message at all.
NGINX="$(find_nginx)" || die "nginx binary not found (looked in PATH, /usr/sbin and ~/.local) — check the apt step above, or set NGINX_BIN=/path/to/nginx."
MIME="$(find_mime "$NGINX")" || die "nginx's mime.types not found next to $NGINX or in /etc/nginx — set NGINX_MIME=/path/to/mime.types."
# A hand-placed nginx is remembered, so re-runs (the nightly update) find it.
[ -z "${NGINX_BIN:-}" ]  || set_env NGINX_BIN "$NGINX"
[ -z "${NGINX_MIME:-}" ] || set_env NGINX_MIME "$MIME"
[ -n "${XDG_RUNTIME_DIR:-}" ] || XDG_RUNTIME_DIR="/run/user/$(id -u)"
export XDG_RUNTIME_DIR
FILES_SOCKET="$XDG_RUNTIME_DIR/shellteam/files.sock"

# ── 9. State dirs ─────────────────────────────────────────────────────────────
STATE="$HOME/.local/state/shellteam"
mkdir -p "$STATE"/{body,proxy,fastcgi,uwsgi,scgi} "$HOME/public"

# ── 10. Render configs + systemd units ────────────────────────────────────────
# systemd Environment= does not expand ${}, so values that the ai-chat unit
# injects are read from .env here (via the env_val helper defined above) and
# substituted literally.
OWNER_USERNAME_V="$(env_val OWNER_USERNAME)"; OWNER_USERNAME_V="${OWNER_USERNAME_V:-owner}"
OWNER_ID_V="$(env_val OWNER_ID)"; OWNER_ID_V="${OWNER_ID_V:-owner}"
AI_CHAT_PORT_V="$(env_val AI_CHAT_PORT)"; AI_CHAT_PORT_V="${AI_CHAT_PORT_V:-3456}"
# PATH for the cockpit unit. systemd --user gives services a bare PATH that omits
# ~/.local/bin (claude, codex, …), so spawning agents fails with ENOENT. Bake in
# ~/.local/bin, the resolved node dir, and the installer's own PATH (where the
# user actually has their tools). Dedup is unnecessary — PATH tolerates repeats.
AGENT_PATH="$HOME/.local/bin:$(dirname "$NODE"):$PATH"

render() { # render <src> <dst>
    sed -e "s|@REPO@|$REPO|g" \
        -e "s|@UV@|$UV|g" \
        -e "s|@NODE@|$NODE|g" \
        -e "s|@NGINX@|$NGINX|g" \
        -e "s|@HOME@|$HOME|g" \
        -e "s|@STATE@|$STATE|g" \
        -e "s|@MIME@|$MIME|g" \
        -e "s|@FILES_SOCKET@|$FILES_SOCKET|g" \
        -e "s|@OWNER_USERNAME@|$OWNER_USERNAME_V|g" \
        -e "s|@OWNER_ID@|$OWNER_ID_V|g" \
        -e "s|@AGENT_PATH@|$AGENT_PATH|g" \
        "$1" > "$2"
}

log "Rendering nginx config…"
render "$REPO/deploy/nginx/shellteam.conf" "$STATE/nginx.conf"

# Stage the Monaco file-editor SPA where nginx serves it (the /_editor/ location
# aliases $STATE/file-editor/). Native equivalent of the Docker COPY to
# /opt/file-editor; refreshed on every install so editor updates ship.
log "Staging file editor…"
install -D -m 0644 "$REPO/computer/file-editor.html" "$STATE/file-editor/index.html"
# The theme script every ShellTeam screen loads first (SHE-217).
install -m 0644 "$REPO/frontend/static/theme.js" "$STATE/file-editor/theme.js"
# Brand fonts the editor links as `fonts/fonts.css` — self-hosted, so the page
# loads nothing from a third party (and works with no outbound network).
install -d -m 0755 "$STATE/file-editor/fonts"
install -m 0644 "$REPO/frontend/static/vendor/fonts/"* "$STATE/file-editor/fonts/"
# Monaco itself, from the pinned npm package (integrity-checked by the lock
# file) instead of a CDN: the editor runs on the dashboard origin, so whoever
# controls that script controls the box (SHE-165).
MONACO_SRC="$REPO/computer/ai-chat/node_modules/monaco-editor/min/vs"
[ -f "$MONACO_SRC/loader.js" ] || die "monaco-editor is missing from computer/ai-chat/node_modules (npm ci failed?)"
rm -rf "$STATE/file-editor/vs"
cp -r "$MONACO_SRC" "$STATE/file-editor/vs"

UNIT_DIR="$HOME/.config/systemd/user"
mkdir -p "$UNIT_DIR"
UNITS=(shellteam-api shellteam-ai-chat shellteam-nginx)

# nginx unit must point at the *rendered* config in $STATE, not the template.
# Make sure `systemctl --user` can reach this user's bus before we use it —
# critical when installing on a freshly-created user via `su` (no login session).
ensure_user_bus

log "Installing systemd --user units…"
for u in "${UNITS[@]}"; do
    render "$REPO/deploy/systemd/$u.service" "$UNIT_DIR/$u.service"
done
# Repoint the nginx unit at the rendered config.
sed -i "s|$REPO/deploy/nginx/shellteam.conf|$STATE/nginx.conf|g" "$UNIT_DIR/shellteam-nginx.service"

# What this run applies. Recorded at the very end; "Restart ShellTeam" in
# Settings compares it to the checkout and re-runs this installer when a pull
# changed the deployment (api/services/processes.py computes the same value).
deploy_fingerprint() { ( cd "$REPO" && LC_ALL=C; export LC_ALL; cat install.sh deploy/nginx/shellteam.conf deploy/systemd/* | sha256sum | cut -d' ' -f1 ); }

# Self-update timer: always installed (unlike the module-gated dreaming timer)
# because AUTO_UPDATE is core config, not a module — the service reads
# AUTO_UPDATE from .env on every tick and exits instantly when it's off, so the
# Settings toggle works without any systemctl choreography.
render "$REPO/deploy/systemd/shellteam-update.service" "$UNIT_DIR/shellteam-update.service"
render "$REPO/deploy/systemd/shellteam-update.timer"   "$UNIT_DIR/shellteam-update.timer"
# Daily security check (SHE-149): core, like the update timer. Silent unless
# something is unusual and a NOTIFY_* channel is set.
render "$REPO/deploy/systemd/shellteam-security.service" "$UNIT_DIR/shellteam-security.service"
render "$REPO/deploy/systemd/shellteam-security.timer"   "$UNIT_DIR/shellteam-security.timer"

# Dreaming module: the nightly sweep is a oneshot service + timer, installed and
# enabled ONLY when the module is on — and torn down when it isn't, so dropping
# the module from .env fully retires the schedule on the next install run.
case ",$CUR_MODULES," in
    *,dreaming,*)
        log "Installing dreaming timer (nightly knowledge sweep at 03:30)…"
        render "$REPO/deploy/systemd/shellteam-dream.service" "$UNIT_DIR/shellteam-dream.service"
        render "$REPO/deploy/systemd/shellteam-dream.timer"   "$UNIT_DIR/shellteam-dream.timer"
        ;;
    *)
        if [ -f "$UNIT_DIR/shellteam-dream.timer" ]; then
            log "dreaming module not enabled — removing its timer."
            systemctl --user disable --now shellteam-dream.timer >/dev/null 2>&1 || true
            rm -f "$UNIT_DIR/shellteam-dream.timer" "$UNIT_DIR/shellteam-dream.service"
        fi
        ;;
esac

# Linger is already enabled by ensure_user_bus above (so user services keep
# running after logout / start at boot), and the bus is confirmed reachable.

# A home folder mounted on several machines carries these unit files to all of
# them, and each machine's systemd would start them: a second copy fighting
# over the same state, with this machine's paths. Pin every unit to this
# machine. Only on a shared home: a renamed VPS must not silently stop starting.
if home_is_shared; then
    log "This home folder is shared between machines: pinning ShellTeam's units to this one ($(hostname))."
    for f in "$UNIT_DIR"/shellteam-*.service "$UNIT_DIR"/shellteam-*.timer; do
        [ -f "$f" ] || continue
        grep -q '^ConditionHost=' "$f" || sed -i "0,/^\[Unit\]$/s//[Unit]\nConditionHost=$(hostname)/" "$f"
    done
fi
# A unit whose program is missing fails at systemd's exec stage, before any of
# our code can say why (a timer was once left pointing at a Python that did
# not exist on that machine). Check every rendered unit now.
for f in "$UNIT_DIR"/shellteam-*.service; do
    [ -f "$f" ] || continue
    exe="$(sed -n 's/^ExecStart=//p' "$f" | head -1 | awk '{print $1}')"
    [ -x "$exe" ] || die "$(basename "$f") would start '$exe', which is not an executable on this machine. Fix PATH (or NGINX_BIN) and re-run."
done
systemctl --user daemon-reload
for u in "${UNITS[@]}"; do
    systemctl --user enable "$u" >/dev/null 2>&1 || true
done
# --no-start must hold for the timers too: enable always, start only with the rest.
UPDATE_NOW=""; [ "$START_SERVICES" -eq 1 ] && UPDATE_NOW="--now"
systemctl --user enable $UPDATE_NOW shellteam-update.timer >/dev/null 2>&1 || \
    warn "could not enable shellteam-update.timer"
systemctl --user enable $UPDATE_NOW shellteam-security.timer >/dev/null 2>&1 || \
    warn "could not enable shellteam-security.timer"
case ",$CUR_MODULES," in
    *,dreaming,*)
        DREAM_NOW=""; [ "$START_SERVICES" -eq 1 ] && DREAM_NOW="--now"
        systemctl --user enable $DREAM_NOW shellteam-dream.timer >/dev/null 2>&1 || \
            warn "could not enable shellteam-dream.timer"
        ;;
esac

# Build ShellTeam's additive agent layer (skills/hooks/MCP/persona under
# ~/.shellteam) so the cockpit has it before the first chat. This NEVER touches
# the user's coding-agent dotfiles — see docs/design/vps-footprint.md.
log "Building agent layer…"
# shellcheck source=/dev/null
( cd "$REPO" && set -a && . "$ENV_FILE" && set +a && \
  "$UV" run python -c "from api.config import OWNER_USERNAME, OWNER_EMAIL; from api.services import processes; processes._materialize_config(OWNER_USERNAME, OWNER_EMAIL)" ) \
  || warn "agent-layer build failed — it will be built on first dashboard load."

# sed, not grep: grep exits 1 when .env carries no API_PORT line (a hand-written
# minimal .env — the Cloud cloud-init path), and under set -e that killed the
# whole install silently, right here, before any service existed.
API_PORT="$(sed -n 's/^API_PORT=//p' "$ENV_FILE" | tail -1 | tr -d '[:space:]')"; API_PORT="${API_PORT:-8000}"

# A port already bound by something that is NOT our own unit means the service
# will crash on boot — and systemd Type=simple would still report "started".
# Catch it before starting instead of shipping a dead stack.
preflight_ports() {
    local label port unit clash=0
    for spec in "api:$API_PORT:shellteam-api" "cockpit:$AI_CHAT_PORT_V:shellteam-ai-chat"; do
        label="${spec%%:*}"; port="$(echo "$spec" | cut -d: -f2)"; unit="${spec##*:}"
        if ss -ltn "( sport = :$port )" 2>/dev/null | grep -q LISTEN; then
            # Bound by our own unit (re-run) is fine — restart handles it.
            if systemctl --user is-active --quiet "$unit" 2>/dev/null; then
                continue
            fi
            warn "Port :$port ($label) is already in use by something that isn't $unit:"
            ss -ltnp "( sport = :$port )" 2>/dev/null | sed 's/^/    /' >&2 || true
            clash=1
        fi
    done
    [ "$clash" -eq 0 ] || die "Free the port(s) above or change API_PORT/AI_CHAT_PORT in $ENV_FILE, then re-run."
}

# The real "did it work": services are Type=simple, so systemctl restart
# succeeds even when the process crashes on boot. Probe each service and fail
# loudly with its journal tail instead of printing a success banner over a
# dead stack.
verify_stack() {
    local ok=1
    log "Verifying services…"
    if ! curl -fsS --retry 10 --retry-delay 1 --retry-all-errors --max-time 3 \
            "http://127.0.0.1:${API_PORT}/health" >/dev/null 2>&1; then
        warn "API did not answer on :${API_PORT}/health. Last log lines:"
        journalctl --user -u shellteam-api -n 15 --no-pager >&2 || true
        ok=0
    fi
    # /healthz is the cockpit's one unauthenticated answer (it says "ok").
    if ! curl -fsS --retry 10 --retry-delay 1 --retry-connrefused --max-time 3 \
            -o /dev/null "http://127.0.0.1:${AI_CHAT_PORT_V}/healthz" 2>/dev/null; then
        warn "Cockpit (ai-chat) did not answer on :${AI_CHAT_PORT_V}. Last log lines:"
        journalctl --user -u shellteam-ai-chat -n 15 --no-pager >&2 || true
        ok=0
    fi
    # Any HTTP response proves nginx is up; only a failed connection is dead.
    if ! curl -sS --retry 5 --retry-delay 1 --retry-all-errors --max-time 3 \
            --unix-socket "$FILES_SOCKET" -o /dev/null "http://file-server/" 2>/dev/null; then
        warn "File server (nginx) did not answer on $FILES_SOCKET. Last log lines:"
        journalctl --user -u shellteam-nginx -n 15 --no-pager >&2 || true
        ok=0
    fi
    [ "$ok" -eq 1 ] || die "One or more services failed to come up — see the log excerpts above. Fix and re-run."
    log "All services verified (api :${API_PORT}, cockpit :${AI_CHAT_PORT_V}, file server on its socket)."
}

if [ "$START_SERVICES" -eq 1 ]; then
    preflight_ports
    log "Starting services…"
    for u in "${UNITS[@]}"; do
        systemctl --user restart "$u" || warn "failed to start $u"
    done
    verify_stack
    remove_old_cockpit_deps
fi

# ── 11b. Browser (Steel + Chromium) — provisioned when the browser module is on ─
# The browser MCP and the dashboard's Browser tab talk to Steel's CDP/screencast
# on 127.0.0.1:$STEEL_PORT (the subdomain proxy forwards <user>-$STEEL_PORT there).
# The host port deliberately defaults OFF :3000 — that is the default dev port of
# Next.js/CRA/Rails, and the user's own `npm run dev` must be able to claim it
# (Steel hardcoded to :3000 made every such app die with EADDRINUSE on a --full
# box). The core stack is Docker-free, but Steel ships as a turnkey image bundling
# its own pinned Chromium — building it natively is impractical — so the optional
# browser runs as a loopback-only container. Idempotent: re-creates the container
# each run (an upgraded box migrates off :3000 on its next install run).
# Pinned by digest: `:latest` is mutable, and a release must provision the same
# (tested) browser runtime every time. Bump deliberately: pull the new digest,
# run the session-launch QA below against it, then update this pin. (The
# 2026-07 upstream index sha256:1c988dc8… passes /v1/health but cannot launch
# Chromium — exactly why bumps must be QA'd, not taken from `:latest`.)
# The pinned image and every launch setting live in ONE place:
# deploy/browser/run-steel.sh (it says why each is there).
STEEL_RUN="$REPO/deploy/browser/run-steel.sh"
STEEL_IMAGE="$("$STEEL_RUN" --image)"
# Sign-ins live in the browser's profile: on a volume they survive restarts
# and updates (SHE-207). Removed only by `uninstall.sh --purge`.
STEEL_PROFILE_VOLUME="shellteam-browser-profile"
STEEL_CONTAINER="shellteam-steel"
# Steel's OWN Docker network, inter-container communication off (SHE-136). On the
# default bridge every other container on the host could reach Steel's
# unauthenticated CDP (:9223) and API (:3000) ports and read the browser's
# cookie jar; that is how a box was taken over on 2026-11-03. On this network
# no container (not even another one attached to it) reaches Steel; only the
# host does, through the loopback publish below.
STEEL_NETWORK="shellteam-browser-net"
# Docker-socket access is root-equivalent, so nobody is put in the docker group
# just for existing — only the browser module needs it, and it asks for it here,
# where enabling the module IS the consent. For this run `sudo docker` covers the
# gap (the group lands on the next login).
# Rootless Docker (the daemon runs as you; common where you have no root) needs
# neither the group nor sudo, and is not root-equivalent.
docker_is_rootless() { docker info --format '{{.SecurityOptions}}' 2>/dev/null | grep -q rootless; }
docker_needs_sudo() { ! docker_is_rootless && ! id -nG | grep -qw docker && [ "$NO_ROOT" != 1 ]; }
dk() {
    if docker_needs_sudo; then sudo docker "$@"; else docker "$@"; fi
}
# Before SHE-207 the browser's profile lived inside the container, so every
# update signed the owner out of every site. Once, when the volume is first
# created, the running container's profile is copied into it: the update that
# brings the volume does not cost the sign-ins either.
keep_browser_profile() {
    dk volume inspect "$STEEL_PROFILE_VOLUME" >/dev/null 2>&1 && return 0
    dk volume create "$STEEL_PROFILE_VOLUME" >/dev/null || { warn "Could not create the browser profile volume."; return 0; }
    dk inspect "$STEEL_CONTAINER" >/dev/null 2>&1 || return 0
    local tmp
    tmp="$(mktemp -d)"
    if dk cp "$STEEL_CONTAINER:/tmp/steel-chrome/." "$tmp" >/dev/null 2>&1 \
        && dk run --rm -v "$STEEL_PROFILE_VOLUME:/profile" -v "$tmp:/from:ro" --entrypoint sh "$STEEL_IMAGE" \
            -c 'cp -a /from/. /profile/ && rm -f /profile/Singleton*' >/dev/null 2>&1; then
        log "  Kept the browser's sign-ins: its profile now lives on the volume $STEEL_PROFILE_VOLUME"
    else
        warn "Could not copy the old browser profile: sites will ask you to sign in again, once."
    fi
    { docker_needs_sudo && sudo rm -rf "$tmp" 2>/dev/null; } || rm -rf "$tmp"
}
ensure_docker_group() {
    id -nG | grep -qw docker && return
    docker_is_rootless && return
    [ "$NO_ROOT" = 1 ] && return
    warn "Adding $(id -un) to the docker group for the browser module — note that Docker-socket access is root-equivalent (see SECURITY.md)."
    sudo usermod -aG docker "$(id -un)" \
        || warn "could not add $(id -un) to the docker group — 'docker' commands need: sudo usermod -aG docker $(id -un)"
}
# Idempotent: reuse the network when it is already isolated, recreate it when
# someone flipped ICC back on (Steel was removed just before, so nothing of ours
# is attached). Never starts Steel on a network that is not isolated.
# Docker 28+ drops traffic to a published container address from anywhere but
# its own bridge (a raw-table rule). Older daemons let other containers and LAN
# neighbours reach Steel's CDP directly, the 2026-11-03 attack path (SHE-148).
check_docker_isolation_version() {
    local v major
    v="$(dk version -f '{{.Server.Version}}' 2>/dev/null)" || return 0
    major="${v%%.*}"
    if [[ "$major" =~ ^[0-9]+$ ]] && [ "$major" -lt 28 ]; then
        warn "Docker $v is older than 28: other containers on this host may reach the agent browser directly. Upgrade Docker (https://docs.docker.com/engine/install/) before trusting the browser module."
    fi
}
ensure_browser_network() {
    local icc
    check_docker_isolation_version
    icc="$(dk network inspect -f '{{index .Options "com.docker.network.bridge.enable_icc"}}' "$STEEL_NETWORK" 2>/dev/null)" \
        || icc="missing"
    if [ "$icc" = "false" ]; then
        log "  Reusing the isolated Docker network $STEEL_NETWORK (inter-container traffic off)"
        return 0
    fi
    if [ "$icc" != "missing" ]; then
        warn "Docker network $STEEL_NETWORK exists but is not isolated (enable_icc=$icc): recreating it."
        dk network rm "$STEEL_NETWORK" >/dev/null || {
            warn "Could not remove $STEEL_NETWORK (other containers attached?). Detach them and re-run."
            return 1
        }
    fi
    dk network create --driver bridge \
        --opt com.docker.network.bridge.enable_icc=false "$STEEL_NETWORK" >/dev/null || {
        warn "Could not create the Docker network $STEEL_NETWORK."
        return 1
    }
    log "  Created the isolated Docker network $STEEL_NETWORK (inter-container traffic off)"
}
# The browser's own firewall (SHE-148). enable_icc=false keeps other
# CONTAINERS away from Steel, but a page the agent opens can still reach the
# HOST: any service listening on 0.0.0.0 (a dev server, a database, sshd) and,
# on cloud boxes, the metadata service (169.254.169.254, which holds the box's
# cloud-init user-data). Allow only the box's own web ports (agents open their
# apps through the public URL) and replies. Rules inline in a root-owned unit:
# root never runs a script from this user-writable checkout.
BROWSER_FW_UNIT="/etc/systemd/system/shellteam-browser-firewall.service"
ensure_browser_firewall() {
    if docker_is_rootless || [ "$NO_ROOT" = 1 ]; then
        # The firewall is an iptables chain installed by a root unit.
        if docker_is_rootless; then
            warn "No browser firewall without root. With rootless Docker, pages the agent opens cannot reach this machine's own local ports, but they can reach your network like any program you run."
        else
            warn "No browser firewall without root: pages the agent opens can reach services on this machine and your network."
        fi
        return 0
    fi
    local subnet
    subnet="$(dk network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}' "$STEEL_NETWORK" 2>/dev/null)"
    if ! [[ "$subnet" =~ ^[0-9.]+/[0-9]+$ ]] || ! command -v iptables >/dev/null 2>&1; then
        warn "Could not set the browser firewall (subnet '$subnet', iptables missing?): pages the agent opens can reach services on this host."
        return 0
    fi
    local ipt; ipt="$(command -v iptables)"
    if printf '%s\n' \
        '# Written by ShellTeam install.sh; removed by uninstall.sh (SHE-148).' \
        '[Unit]' \
        'Description=ShellTeam: keep the agent browser away from host services' \
        'After=docker.service' \
        '[Service]' \
        'Type=oneshot' \
        'RemainAfterExit=yes' \
        "ExecStart=-$ipt -N SHELLTEAM-BROWSER" \
        "ExecStart=$ipt -F SHELLTEAM-BROWSER" \
        "ExecStart=$ipt -A SHELLTEAM-BROWSER -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN" \
        "ExecStart=$ipt -A SHELLTEAM-BROWSER -p tcp -m multiport --dports 80,443 -j RETURN" \
        "ExecStart=$ipt -A SHELLTEAM-BROWSER -j DROP" \
        "ExecStart=/bin/sh -c '$ipt -C INPUT -s $subnet -j SHELLTEAM-BROWSER 2>/dev/null || $ipt -I INPUT 1 -s $subnet -j SHELLTEAM-BROWSER'" \
        "ExecStart=-/bin/sh -c '$ipt -C DOCKER-USER -s $subnet -d 169.254.169.254 -j DROP 2>/dev/null || $ipt -I DOCKER-USER 1 -s $subnet -d 169.254.169.254 -j DROP'" \
        "ExecStop=-/bin/sh -c '$ipt -D INPUT -s $subnet -j SHELLTEAM-BROWSER; $ipt -D DOCKER-USER -s $subnet -d 169.254.169.254 -j DROP; $ipt -F SHELLTEAM-BROWSER; $ipt -X SHELLTEAM-BROWSER'" \
        '[Install]' \
        'WantedBy=multi-user.target' \
        | sudo tee "$BROWSER_FW_UNIT" >/dev/null 2>&1 \
        && sudo systemctl daemon-reload \
        && sudo systemctl enable shellteam-browser-firewall.service >/dev/null 2>&1 \
        && sudo systemctl restart shellteam-browser-firewall.service; then
        log "  Browser firewall on: pages the agent opens reach only this box's web ports ($subnet)"
    else
        warn "Could not install $BROWSER_FW_UNIT: pages the agent opens can reach services on this host."
    fi
}
provision_browser() {
    if ! command -v docker >/dev/null 2>&1; then
        warn "Browser tab needs Docker (Steel ships as a container) — Docker not found, skipping."
        warn "  Install Docker and re-run, or remove 'browser' from MODULES in .env to silence this. Rest of the stack is unaffected."
        return
    fi
    ensure_docker_group
    log "Pulling the pinned Steel browser image (first run downloads ~2 GB; allow ~6 GB free disk)…"
    # The browser is an optional module — a Docker hiccup (daemon down, no
    # socket access) must never abort an install whose core stack is already
    # up. warn + skip, never die.
    if ! dk pull -q "$STEEL_IMAGE" >/dev/null; then
        warn "Failed to pull $STEEL_IMAGE (is the Docker daemon running?)."
        warn "  Browser tab skipped — rest of the stack is unaffected. Fix Docker and re-run, or remove 'browser' from MODULES in .env."
        return
    fi
    # Remove the old container FIRST so an autopick never flees our own port
    # (an idempotent re-run must land on the same STEEL_PORT, not walk away).
    keep_browser_profile
    dk rm -f "$STEEL_CONTAINER" >/dev/null 2>&1 || true
    local prev_steel_port
    prev_steel_port="$(env_val STEEL_PORT)"; prev_steel_port="${prev_steel_port:-3877}"
    STEEL_PORT="$prev_steel_port"
    while port_in_use "$STEEL_PORT"; do
        warn "Port :$STEEL_PORT is already in use — trying :$((STEEL_PORT + 1)) for the Steel browser."
        STEEL_PORT=$((STEEL_PORT + 1))
    done
    set_env STEEL_PORT "$STEEL_PORT"
    # The API booted (§11) reading the PREVIOUS value — converge it if autopick moved us.
    if [ "$STEEL_PORT" != "$prev_steel_port" ]; then
        systemctl --user restart shellteam-api || warn "failed to restart shellteam-api for STEEL_PORT=$STEEL_PORT"
    fi
    if ! ensure_browser_network; then
        warn "Browser tab skipped: Steel is never started on a shared Docker network (SHE-136)."
        return
    fi
    ensure_browser_firewall
    log "Starting Steel browser container (loopback 127.0.0.1:$STEEL_PORT, network $STEEL_NETWORK)…"
    local docker_cmd="docker" steel_extra=()
    docker_needs_sudo && docker_cmd="sudo docker"
    docker_is_rootless && steel_extra+=(--no-internal-nginx)
    if [ "$(other_login_accounts)" -gt 0 ]; then
        warn "Other accounts can log in to this machine. The browser listens on a local port with no sign-in: any of them can drive the agents' browser, sites you signed in to included (SECURITY.md). Remove 'browser' from MODULES in $ENV_FILE unless you accept that."
    fi
    if ! DOCKER="$docker_cmd" "$STEEL_RUN" --name "$STEEL_CONTAINER" --network "$STEEL_NETWORK" \
        --publish "127.0.0.1:$STEEL_PORT" --profile-volume "$STEEL_PROFILE_VOLUME" "${steel_extra[@]}" >/dev/null; then
        warn "Failed to start $STEEL_CONTAINER — browser tab skipped. Check 'docker logs $STEEL_CONTAINER'."
        return
    fi
    # /v1/health can return 200 while Chromium itself cannot launch (verified on
    # a real upstream image) — certify readiness with a real browser session,
    # retried inside the warm-up window, then release it.
    local response session_id
    for _ in $(seq 1 45); do
        if curl -fsS --max-time 3 "http://127.0.0.1:$STEEL_PORT/v1/health" >/dev/null 2>&1; then
            response="$(curl -fsS --max-time 30 -X POST \
                -H 'Content-Type: application/json' -d '{}' \
                "http://127.0.0.1:$STEEL_PORT/v1/sessions" 2>/dev/null || true)"
            session_id="$(printf '%s' "$response" | python3 -c \
                'import json,sys; print(json.load(sys.stdin).get("id", ""))' 2>/dev/null || true)"
            if [ -n "$session_id" ]; then
                curl -fsS --max-time 10 -X POST "http://127.0.0.1:$STEEL_PORT/v1/sessions/release" \
                    -H 'Content-Type: application/json' -d '{}' >/dev/null 2>&1 || true
                log "  Steel is up on :$STEEL_PORT (Chromium session launch verified)"
                return
            fi
        fi
        sleep 1
    done
    warn "Steel started but could not launch a Chromium session — the Browser tab will not work. Container logs:"
    dk logs --tail 30 "$STEEL_CONTAINER" >&2 || true
    warn "Removing the broken container. Fix the cause (see logs above) and re-run the installer, or remove 'browser' from MODULES in .env."
    dk rm -f "$STEEL_CONTAINER" >/dev/null 2>&1 || true
}
# Command log (SHE-149). Everything ShellTeam runs is the owner's user, so an
# intruder with a shell can erase anything that user owns (bash history, agent
# transcripts). auditd writes a root-owned log the owner can READ but not
# change. It records every sudo/su, and every command the owner runs from a
# login session OTHER than the one ShellTeam's services run in: SSH logins,
# cron jobs, anything that got in some other way. ShellTeam's agents and web
# terminal share the user manager's audit session, which is excluded, so the
# log stays small and means something. That session id changes whenever the
# user manager restarts, so a root drop-in on user@UID re-applies the rule on
# every start. The daily security check (api/services/security_watch.py)
# reads the log.
AUDIT_RULES="/etc/audit/rules.d/shellteam.rules"
AUDIT_DROPIN_DIR="/etc/systemd/system/user@$(id -u).service.d"
AUDIT_DROPIN="$AUDIT_DROPIN_DIR/shellteam-command-log.conf"
provision_command_log() {
    local uid group apply manager_pid
    uid="$(id -u)"; group="$(id -gn)"
    if ! command -v auditctl >/dev/null 2>&1; then
        log "Installing auditd for the command log…"
        sudo DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y -qq auditd >/dev/null \
            || { warn "Could not install auditd: the command log is off (the daily security check still runs)."; return 0; }
    fi
    # One shell line, used both now and in the drop-in: replace the login rule
    # with one that skips session $S (the user manager's).
    apply="auditctl -D -k shellteam-login >/dev/null 2>&1; for a in b64 b32; do auditctl -a always,exit -F arch=\$a -S execve -F auid=$uid -F uid=$uid -F sessionid!=\$S -k shellteam-login; done"
    if printf '%s\n' \
        '# Written by ShellTeam install.sh; removed by uninstall.sh (SHE-149).' \
        '# The login-session rule is applied by the user@ drop-in (it needs the session id).' \
        '-w /usr/bin/sudo -p x -k shellteam-root' \
        '-w /usr/bin/su -p x -k shellteam-root' \
        | sudo tee "$AUDIT_RULES" >/dev/null \
        && sudo mkdir -p "$AUDIT_DROPIN_DIR" \
        && printf '%s\n' \
            '# Written by ShellTeam install.sh; removed by uninstall.sh (SHE-149).' \
            '# Re-applies the command-log rule with this manager'"'"'s audit session excluded.' \
            '[Service]' \
            "ExecStartPost=+/bin/sh -c 'S=\$\$(cat /proc/\$\$MAINPID/sessionid); ${apply//\$/\$\$}'" \
            | sudo tee "$AUDIT_DROPIN" >/dev/null \
        && sudo sed -i -e "s/^log_group *=.*/log_group = $group/" \
                       -e "s/^max_log_file *=.*/max_log_file = 25/" \
                       -e "s/^num_logs *=.*/num_logs = 8/" /etc/audit/auditd.conf \
        && sudo chgrp "$group" /var/log/audit && sudo chmod 0750 /var/log/audit \
        && sudo systemctl daemon-reload \
        && sudo systemctl enable auditd >/dev/null 2>&1 \
        && sudo systemctl restart auditd \
        && sudo augenrules --load >/dev/null 2>&1 \
        && manager_pid="$(systemctl show "user@$uid.service" -p MainPID --value)" \
        && [ -n "$manager_pid" ] && [ "$manager_pid" != 0 ] \
        && sudo sh -c "S=\$(cat /proc/$manager_pid/sessionid); $apply"; then
        set_env COMMAND_LOG 1
        log "  Command log on: sudo, and commands from logins other than ShellTeam's own, go to /var/log/audit (root-owned, readable by $group)"
    else
        warn "Could not set up the command log: the daily security check runs without it."
    fi
}
[ "$(env_val COMMAND_LOG)" = "1" ] && WITH_COMMAND_LOG=1
if [ "$WITH_COMMAND_LOG" -eq 1 ] && [ "$START_SERVICES" -eq 1 ]; then
    provision_command_log
fi

if [ "$WITH_BROWSER" -eq 1 ]; then
    if [ "$START_SERVICES" -eq 1 ]; then
        provision_browser
    else
        # --no-start means NOTHING starts — including the Steel container.
        log "--no-start: skipping Steel browser provisioning (re-run without --no-start to start it)."
    fi
fi

# ── 12. Caddy (public bind only) ──────────────────────────────────────────────
# Caddy terminates TLS on :80/:443 and reverse-proxies to the control plane on
# :API_PORT (which serves the dashboard, cockpit, and subdomain proxy). on-demand
# TLS mints a per-host Let's Encrypt cert on first request — no DNS-API token and
# no wildcard cert needed. Idempotent: re-renders + reloads on every run.
install_caddy() {
    if command -v caddy >/dev/null 2>&1; then log "caddy already installed"; return; fi
    log "Installing Caddy (official apt repo)…"
    apt_get install -y -qq debian-keyring debian-archive-keyring apt-transport-https
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
        | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
        | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
    apt_get update -qq && apt_get install -y -qq caddy
}
# Refuse to bind :80/:443 out from under an existing web server / reverse proxy.
# ShellTeam won't fight a production stack for those ports — the operator should
# put ShellTeam behind their own proxy instead (it stays on 127.0.0.1:API_PORT).
preflight_tls_ports() {
    local p held=0
    for p in 80 443; do
        if port_in_use "$p" && ! systemctl is-active --quiet caddy 2>/dev/null; then
            warn "Port :$p (needed for TLS) is already in use by:"
            ss -ltnp "( sport = :$p )" 2>/dev/null | sed 's/^/    /' >&2 || true
            held=1
        fi
    done
    [ "$held" -eq 0 ] || die "Something other than Caddy already serves :80/:443 (your own
   web server or reverse proxy?). ShellTeam won't take those ports from it.
   Install WITHOUT --remote/--domain — ShellTeam stays on 127.0.0.1:${API_PORT} —
   then put it behind your existing proxy: INSTALL.md §4.5 has the exact vhost
   config and the OWNER_TOKEN step (required — do not skip it)."
}
# The caddy .deb ships /etc/caddy/Caddyfile as a dpkg conffile and records the
# original's md5 — so "still the packaged default, never edited" is provable.
# Without this, ShellTeam's own `apt install caddy` plants a default Caddyfile
# that the operator-config guard below then refuses to touch: a fresh cloud box
# could never complete a --domain/--remote install.
caddyfile_is_pristine_default() {
    local cf="$1" recorded actual
    recorded="$(dpkg-query -W -f='${Conffiles}\n' caddy 2>/dev/null \
        | awk -v f="$cf" '$1 == f {print $2}')"
    [ -n "$recorded" ] || return 1
    actual="$(md5sum "$cf" 2>/dev/null | awk '{print $1}')"
    [ "$actual" = "$recorded" ]
}
configure_caddy() {
    local domain="$1" cf="/etc/caddy/Caddyfile"
    # NEVER clobber an operator's own Caddyfile — overwriting it could take their
    # site down. Only a file we wrote (carrying the ShellTeam-managed marker) or
    # the never-edited package default is safe to regenerate; anything else is
    # backed up and we stop with guidance.
    if [ -f "$cf" ] && ! grep -q "ShellTeam-managed" "$cf" 2>/dev/null \
        && ! caddyfile_is_pristine_default "$cf"; then
        local backup
        backup="$cf.pre-shellteam.$(date +%Y%m%d%H%M%S)"
        sudo cp -a "$cf" "$backup"
        die "Refusing to overwrite the existing /etc/caddy/Caddyfile — it isn't
   ShellTeam-managed, so it's almost certainly your own site config, and
   replacing it would take that site down. (Backed it up to $backup.)
   Put ShellTeam behind your Caddy instead: add a site block that reverse-proxies
   your hostname to 127.0.0.1:${API_PORT}, and install without --remote.
   Or move the file aside and re-run to let ShellTeam manage Caddy."
    fi
    log "Rendering /etc/caddy/Caddyfile for $domain → 127.0.0.1:${API_PORT}…"
    sed -e "s/example\.com/${domain}/g" \
        -e "s|127.0.0.1:8000|127.0.0.1:${API_PORT}|g" \
        "$REPO/Caddyfile.example" | sudo tee /etc/caddy/Caddyfile >/dev/null
    sudo caddy validate --config /etc/caddy/Caddyfile || die "Caddyfile failed validation."
    sudo systemctl enable --now caddy >/dev/null 2>&1 || true
    sudo systemctl restart caddy
    log "Caddy reloaded (TLS on :80/:443)."
}
PUBLIC_URL_VERIFIED=0
verify_public_url() {
    local domain="$1"
    log "Verifying https://$domain (cert issuance can take up to ~60s on first run)…"
    for i in $(seq 1 12); do
        if curl -fsS --max-time 5 "https://$domain/health" >/dev/null 2>&1; then
            PUBLIC_URL_VERIFIED=1
            log "  https://$domain answers."
            return
        fi
        sleep 5
    done
    warn "https://$domain did not answer within 60s. Common causes:"
    warn "  - ports 80/443 blocked by the cloud provider's firewall / security group"
    warn "  - DNS not propagated yet (re-run in a few minutes)"
    warn "  Check:  sudo journalctl -u caddy -n 30 --no-pager"
}

if [ "$PUBLIC_MODE" != none ] && [ "$START_SERVICES" -eq 1 ]; then
    preflight_tls_ports
    install_caddy
    configure_caddy "$PUBLIC_DOMAIN"
    verify_public_url "$PUBLIC_DOMAIN"
fi

deploy_fingerprint > "$STATE/deploy-applied"

cat <<EOF

$(log "ShellTeam installed.")
  Dashboard (local):    http://127.0.0.1:${API_PORT}   (tabbed shell; the Agents tab is the ai-chat cockpit on :${AI_CHAT_PORT_V})
  Web terminal:         http://127.0.0.1:${API_PORT}/terminal
  Edit settings:        $ENV_FILE   (add your LLM keys, then: systemctl --user restart shellteam-api shellteam-ai-chat)
  Logs:                 journalctl --user -u shellteam-ai-chat -f
EOF

if [ -n "${SHELLTEAM_OWNER_BOOTSTRAP:-}" ] && [ "$KEEP_SUDO" != 1 ]; then
cat <<EOF
  No root for agents:   '${SHELLTEAM_OWNER_BOOTSTRAP}' loses its install-time sudo when this run ends.
                        Re-run the installer later (e.g. --full, --remote) from a root shell:
                          sudo ./install.sh --create-owner ${SHELLTEAM_OWNER_BOOTSTRAP} <flags>
EOF
fi

# The most common first run is "SSH'd into a fresh VPS, picked localhost":
# a 127.0.0.1 URL is unreachable from the laptop, so say how to bridge it.
if [ -n "$LAN_HOSTS" ]; then
cat <<EOF
  On your network:      http://${LAN_HOSTS%%,*}:${API_PORT}   (plain HTTP: a private network only)
  Sign in with the OWNER_TOKEN in $ENV_FILE${PUBLIC_TOKEN:+ (newly generated)}.
EOF
elif [ "$PUBLIC_MODE" = none ] && [ "$TAILSCALE_HINT" -eq 0 ]; then
# Both ports: on localhost the Agents tab is the cockpit on its own port.
cat <<EOF
  Remote box?           These URLs work only on this machine. From your laptop:
                          ssh -N -L ${API_PORT}:127.0.0.1:${API_PORT} -L ${AI_CHAT_PORT_V}:127.0.0.1:${AI_CHAT_PORT_V} $(id -un)@<this-box>
                        then open http://127.0.0.1:${API_PORT}$([ "$NO_ROOT" = 1 ] || echo " — or re-run
                        ./install.sh --remote for a real HTTPS URL.")
EOF
[ "$NO_ROOT" != 1 ] || echo "  Sign in with the OWNER_TOKEN in $ENV_FILE${PUBLIC_TOKEN:+ (newly generated)}."
fi
if [ "${NO_LINGER:-0}" = 1 ]; then
    warn "Your services will stop when you log out of this machine: 'linger' is off for $(id -un) and turning it on needs an administrator (loginctl enable-linger $(id -un))."
fi

if [ "$PUBLIC_MODE" != none ] && [ "$START_SERVICES" -eq 1 ] && [ "$PUBLIC_URL_VERIFIED" -eq 1 ]; then
cat <<EOF

$(log "Remote URL is live (HTTPS via Caddy — verified). It's a token-gated login wall, not open access.")
  URL:                  https://${PUBLIC_DOMAIN}
  Owner subdomains:     https://${OWNER_USERNAME_V}.${PUBLIC_DOMAIN}  (files)  ·  https://${OWNER_USERNAME_V}-<port>.${PUBLIC_DOMAIN}  (apps)
EOF
    if [ -n "$PUBLIC_TOKEN" ]; then
        # Only echo the raw token to an interactive terminal. When stdout isn't a
        # TTY (piped, a coding-agent runner, CI), printing it would persist the
        # sole public-auth credential in transcripts/logs/scrollback — point at
        # the 0600 .env instead (M6).
        if [ -t 1 ]; then
            echo "  OWNER_TOKEN:          ${PUBLIC_TOKEN}"
            echo "                        ^ SAVE THIS — it's required to log in (also in $ENV_FILE)."
        else
            echo "  OWNER_TOKEN:          (newly generated — see $ENV_FILE; not printed to a non-interactive stdout)"
        fi
    else
        echo "  OWNER_TOKEN:          (kept your existing value in $ENV_FILE)"
    fi
    if [ "$PUBLIC_MODE" = sslip ]; then
        echo "  Note: <ip>.sslip.io is free public DNS. If a cert is rate-limited, swap"
        echo "        sslip.io→nip.io in .env APP_DOMAIN + the Caddyfile, then re-run."
    fi
    echo "  Safer option: for private access without exposing the box, use Tailscale —"
    echo "        see INSTALL.md \"Giving ShellTeam a URL\"."
elif [ "$PUBLIC_MODE" != none ] && [ "$START_SERVICES" -eq 1 ]; then
cat <<EOF

$(warn "Remote URL is configured but NOT yet reachable (see the verification warnings above).")
  Once DNS/firewall are fixed:  curl https://${PUBLIC_DOMAIN}/health   should return {"status":"ok"}
  Your OWNER_TOKEN is in $ENV_FILE${PUBLIC_TOKEN:+ (newly generated — save it)}.
EOF
elif [ "$PUBLIC_MODE" != none ]; then
cat <<EOF

$(log "Remote config written to .env, but NOT started (--no-start).")
  APP_DOMAIN=${PUBLIC_DOMAIN} and a strong OWNER_TOKEN are set, but Caddy was not
  installed/configured and services are not running, so HTTPS is NOT live yet.
  Re-run without --no-start to bring it up:  ./install.sh $([ "$PUBLIC_MODE" = sslip ] && echo --remote || echo "--domain ${PUBLIC_DOMAIN}")
EOF
fi

if [ "$TAILSCALE_HINT" -eq 1 ]; then
cat <<EOF

$(log "Reaching it from your other devices — recommended: Tailscale (stays private). Two steps:")
  1. Put the box on your tailnet:
       curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up
  2. Bridge the dashboard + cockpit ports onto the tailnet and register the IP —
     copy-paste block in INSTALL.md §4.1 ("Tailscale — private, recommended").
  Then open  http://<tailnet-ip>:${API_PORT}  from any of your devices.
  (Quick one-off from a laptop instead:  ssh -N -L ${API_PORT}:127.0.0.1:${API_PORT} $(id -un)@<this-box>)
EOF
fi

# Passwordless sudo makes every agent and every terminal session root (SHE-136:
# the 2026-11-03 takeover went cookie -> web terminal -> root in one step). The
# installer never grants it to an existing account and never edits a sudoers
# file it did not write; it only says so, loudly. The dashboard repeats it
# (api/services/security_checks.py) until the rule is gone.
warn_passwordless_sudo() {
    # A --create-owner run: the root wrapper deletes the install-time grant as
    # soon as this run ends (unless --keep-sudo), so there is nothing to report.
    if [ -n "${SHELLTEAM_OWNER_BOOTSTRAP:-}" ] && [ "${KEEP_SUDO:-0}" != 1 ]; then
        return 0
    fi
    [ "$NO_ROOT" = 1 ] && return 0   # nothing here goes near sudo
    local listing
    listing="$(sudo -n -l 2>/dev/null || true)"
    if printf '%s\n' "$listing" | grep -qE 'NOPASSWD:[[:space:]]*ALL([^A-Za-z]|$)'; then
        warn "SECURITY: '$(id -un)' has passwordless sudo, so every agent and every terminal session on this box runs as root."
        warn "  ShellTeam does not need it after the install. Remove the NOPASSWD rule (cloud images often put it in"
        warn "  /etc/sudoers.d/90-cloud-init-users; edit with: sudo visudo -f <file>), or keep it knowingly."
        warn "  The dashboard shows this warning until the rule is gone."
    fi
}
warn_passwordless_sudo

if [ "${#FAILED_TOOLS[@]}" -gt 0 ]; then
    warn "These coding-agent CLIs or harness tools FAILED to install. The cockpit can't use them until you install them by hand:"
    for t in "${FAILED_TOOLS[@]}"; do warn "  $t"; done
fi

# Signing in to the agents is the LAST step, and the recommended path is a
# subscription login from the dashboard — NOT an API key. So we never frame the
# box as broken for lacking a key: if a subscription/key is already present we
# confirm it, otherwise we point at the dashboard sign-in (keys stay optional).
has_llm_auth() {
    for k in ANTHROPIC_API_KEY OPENAI_API_KEY FIREWORKS_API_KEY; do
        [ -n "$(env_val "$k")" ] && return 0
    done
    # Subscription (OAuth) logins count too — the preferred mode.
    [ -f "$HOME/.claude/.credentials.json" ] && return 0
    [ -f "$HOME/.codex/auth.json" ] && return 0
    return 1
}
if has_llm_auth; then
    echo
    echo "LLM credentials detected — open the dashboard and start chatting."
else
    echo
    echo "Next: open the dashboard → Settings and sign in with your Claude or Codex"
    echo "subscription (the recommended way to run the agents — no API key needed)."
    echo "  Prefer API keys? They're optional — handy for headless/CI. Add"
    echo "  ANTHROPIC_API_KEY / OPENAI_API_KEY / FIREWORKS_API_KEY to $ENV_FILE, then:"
    echo "    systemctl --user restart shellteam-api shellteam-ai-chat"
fi
