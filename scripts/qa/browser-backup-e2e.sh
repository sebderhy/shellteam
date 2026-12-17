#!/usr/bin/env bash
# Release check (SHE-232): the backup browser end to end, on an isolated
# control plane. Needs the Browser Use key in the environment, never printed:
#
#   bin/shellteam-secrets run BROWSER_USE_API_KEY -- scripts/qa/browser-backup-e2e.sh
#
# Uses Playwright's Chromium as a stand-in for the box's browser and the
# agents' real browser tool (@playwright/mcp). Touches nothing of the live box.
set -u
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
[ -n "${BROWSER_USE_API_KEY:-}" ] || { echo "BROWSER_USE_API_KEY is not set (see the usage line at the top)." >&2; exit 2; }
CHROME="$(ls -d "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux64/chrome 2>/dev/null | tail -1)"
[ -x "$CHROME" ] || { echo "Playwright's Chromium is missing: npx playwright install chromium" >&2; exit 2; }
W=$(mktemp -d); H=$W/home; mkdir -p "$H"
free() { python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])'; }
API=$(free); BOXP=$(free)
S="qa-internal-$(head -c 8 /dev/urandom | od -An -tx1 | tr -d ' \n')"
BLANK=()
[ -f "$REPO/.env" ] && for k in $(grep -vE '^[A-Z_]+=[0-9]+$' "$REPO/.env" | cut -d= -f1 | grep -E '^[A-Z_]+$'); do BLANK+=("$k="); done
PIDS=()
cleanup() { for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; done; wait 2>/dev/null; rm -rf "$W"; }
trap cleanup EXIT
( cd "$REPO" && exec env -i "${BLANK[@]}" HOME="$H" SHELLTEAM_HOME="$H" DATA_DIR="$W/data" SHELLTEAM_ENV_FILE="$W/env" \
   SHELLTEAM_SECRETS_FILE="$W/s.json" OWNER_TOKEN="qa-owner-token-0123456789abcdef0123456789" SHELLTEAM_AI_TOKEN="$S" \
   OWNER_ID=owner APP_DOMAIN=localhost API_PORT="$API" STEEL_PORT="$(free)" BROWSER_GATE_PORT="$(free)" \
   BROWSER_USE_API_KEY="$BROWSER_USE_API_KEY" PATH="$PATH" uv run --no-sync uvicorn api.main:app --host 127.0.0.1 --port "$API" >"$W/api.log" 2>&1 ) & PIDS+=($!)
"$CHROME" --headless=new --remote-debugging-port="$BOXP" --no-sandbox --user-data-dir="$W/box" about:blank >/dev/null 2>&1 & PIDS+=($!)
for _ in $(seq 60); do curl -fs -o /dev/null "http://127.0.0.1:$API/health" && curl -fs -o /dev/null "http://127.0.0.1:$BOXP/json/version" && break; sleep 0.5; done
BOX_WS=$(curl -s "http://127.0.0.1:$BOXP/json/version" | python3 -c 'import json,sys;print(json.load(sys.stdin)["webSocketDebuggerUrl"])')
PW_MCP="$(command -v playwright-mcp || ls "$HOME"/.npm/_npx/*/node_modules/.bin/playwright-mcp 2>/dev/null | head -1)"
[ -x "$PW_MCP" ] || { echo "@playwright/mcp is missing: npx @playwright/mcp@latest --help once" >&2; exit 2; }
env -u BROWSER_USE_API_KEY INTERNAL_API_BASE="http://127.0.0.1:$API" SHELLTEAM_AI_TOKEN="$S" SHELLTEAM_USER_ID=owner \
  BOX_WS="$BOX_WS" PW_MCP="$PW_MCP" node "$REPO/scripts/qa/browser-backup-e2e.mjs"
