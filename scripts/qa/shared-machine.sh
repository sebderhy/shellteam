#!/usr/bin/env bash
# Release gate (SHE-226): on a machine other people can log in to, nothing of
# ShellTeam answers a local account that holds no credential.
#
# Starts a REAL isolated stack (nginx on its unix socket, the control plane,
# the cockpit) on free ports with its own home, sign-in list and secrets, then
# knocks on every door the way another local account would. Touches nothing of
# the installed ShellTeam. Exit 0 when every line says ok.
#
#   scripts/qa/shared-machine.sh
set -u
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
NGINX="${NGINX_BIN:-$(command -v nginx || echo /usr/sbin/nginx)}"
MIME="${NGINX_MIME:-/etc/nginx/mime.types}"   # both: as install.sh, for a machine without root
UV="$(command -v uv)"
W="$(mktemp -d)"; H="$W/home"
mkdir -p "$H/tmp" "$W/state"/{body,proxy,fastcgi,uwsgi,scgi} "$W/rt"
echo "hello file" > "$H/tmp/x.txt"
free() { python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])'; }
API=$(free); CP=$(free); SOCK="$W/rt/files.sock"
T="qa-owner-token-0123456789abcdef0123456789"; S="qa-internal-secret-0123456789abcdef"

sed -e "s|@HOME@|$H|g" -e "s|@STATE@|$W/state|g" -e "s|@MIME@|$MIME|g" \
    -e "s|@FILES_SOCKET@|$SOCK|g" -e 's/^daemon .*/daemon off;/' "$REPO/deploy/nginx/shellteam.conf" > "$W/nginx.conf"
PIDS=()
cleanup() { for p in "${PIDS[@]}"; do pkill -P "$p" 2>/dev/null; kill "$p" 2>/dev/null; done; rm -rf "$W"; }
trap cleanup EXIT
"$NGINX" -c "$W/nginx.conf" 2>"$W/nginx.err" & PIDS+=($!)

# The control plane loads the repo's .env for anything unset: give every key
# of it an explicit empty value so the isolated copy never borrows a real one
# (numeric settings keep their defaults).
BLANK=()
if [ -f "$REPO/.env" ]; then
    for k in $(grep -vE '^[A-Z_]+=[0-9]+$' "$REPO/.env" | cut -d= -f1 | grep -E '^[A-Z_]+$'); do BLANK+=("$k="); done
fi
ENVV=("${BLANK[@]}" HOME="$H" SHELLTEAM_HOME="$H" DATA_DIR="$W/data" SHELLTEAM_ENV_FILE="$W/env"
      SHELLTEAM_SECRETS_FILE="$W/secrets.json" SHELLTEAM_STATE_DIR="$W/state" OWNER_TOKEN="$T"
      SHELLTEAM_AI_TOKEN="$S" APP_DOMAIN=localhost OWNER_ID=owner OWNER_USERNAME=owner API_PORT="$API"
      AI_CHAT_PORT="$CP" BROWSER_GATE_PORT="$(free)" STEEL_PORT="$(free)" SHELLTEAM_FILES_SOCKET="$SOCK"
      MODULES= PATH="$PATH")
touch "$W/env"
( cd "$REPO" && exec env -i "${ENVV[@]}" "$UV" run --no-sync uvicorn api.main:app --host 127.0.0.1 --port "$API" >"$W/api.log" 2>&1 ) & PIDS+=($!)
( cd "$REPO/computer/ai-chat" && exec env -i "${ENVV[@]}" PORT="$CP" node server.mjs >"$W/cockpit.log" 2>&1 ) & PIDS+=($!)
for _ in $(seq 80); do
    curl -fs -o /dev/null "http://127.0.0.1:$API/health" && curl -fs -o /dev/null "http://127.0.0.1:$CP/healthz" && break
    sleep 0.5
done

FAIL=0
code() { curl -s -o /dev/null -w "%{http_code}" --max-time 10 "$@"; }
expect() {  # expect WANT LABEL GOT
    if [ "$3" = "$1" ]; then printf "ok    %s\n" "$2"; else printf "FAIL  %s (got %s, want %s)\n" "$2" "$3" "$1"; FAIL=1; fi
}
JSON='Content-Type: application/json'
J="$W/jar"
curl -s -o /dev/null -c "$J" -H "$JSON" -H "Origin: http://localhost:$API" -d "{\"token\":\"$T\"}" "http://localhost:$API/api/auth/login"
SESSION="shellteam_token=$(awk '$6=="shellteam_token"{print $7}' "$J")"

echo "── The cockpit, reached directly on its port"
expect 200 "liveness answers without a credential"            "$(code "http://127.0.0.1:$CP/healthz")"
expect 401 "a page, no credential"                             "$(code "http://127.0.0.1:$CP/app.js")"
expect 401 "a wrong secret header"                             "$(code -H 'x-shellteam-internal: nope' "http://127.0.0.1:$CP/app.js")"
expect 401 "a wrong Bearer token"                              "$(code -H 'Authorization: Bearer wrong' "http://127.0.0.1:$CP/app.js")"
expect 200 "the control plane's secret"                        "$(code -H "x-shellteam-internal: $S" "http://127.0.0.1:$CP/app.js")"
expect 200 "the owner token as Bearer"                         "$(code -H "Authorization: Bearer $T" "http://127.0.0.1:$CP/app.js")"
expect 200 "a browser signed in on the dashboard (no second sign-in)" "$(code -H "Cookie: $SESSION" "http://localhost:$CP/app.js")"
echo "── The control plane, from the machine's own address"
expect 401 "the cockpit's subdomain, no credential"            "$(code -H "Host: owner-$CP.localhost" "http://127.0.0.1:$API/app.js")"
expect 401 "the file subdomain, no credential"                 "$(code -H "Host: owner.localhost" "http://127.0.0.1:$API/tmp/x.txt")"
expect 401 "a file on the main host, no credential"            "$(code "http://127.0.0.1:$API/tmp/x.txt")"
expect 200 "the cockpit's subdomain, signed in (the proxy presents the secret)" "$(code -H "Cookie: $SESSION" -H "Host: owner-$CP.localhost" "http://127.0.0.1:$API/app.js")"
expect 200 "a file, signed in (served over the unix socket)"   "$(code -H "Authorization: Bearer $T" "http://127.0.0.1:$API/tmp/x.txt")"
echo "── The file server and the editor's file API"
expect 0   "the file server listens on no port"                "$(ss -ltnp 2>/dev/null | grep -c "pid=${PIDS[0]},")"
expect 200 "an editor save, signed in on the dashboard"        "$(code -H "Cookie: $SESSION" -H "Origin: http://localhost:$API" -H "$JSON" -d '{"path":"tmp/saved.txt","content":"saved"}' "http://localhost:$API/_api/write")"
expect saved "  and the file is written"                       "$(cat "$H/tmp/saved.txt" 2>/dev/null)"
expect 403 "the file API on the cockpit's port with a mere sign-in" "$(code -H "Cookie: $SESSION" -H "Origin: http://localhost:$CP" -H "$JSON" -d '{"path":"tmp/evil.txt","content":"x"}' "http://localhost:$CP/_api/write")"
expect 401 "the file API with the old marker and no credential" "$(code -H 'X-Forwarded-By: nginx' -H "$JSON" -d '{"path":"tmp/evil.txt","content":"x"}' "http://127.0.0.1:$CP/_api/write")"
expect no  "  and nothing was written"                         "$([ -e "$H/tmp/evil.txt" ] && echo yes || echo no)"
echo "── The shell socket"
SECRET="$S" SESSION="$SESSION" CP="$CP" node "$REPO/scripts/qa/shared-machine-ws.mjs" || FAIL=1

if [ "$FAIL" = 0 ]; then echo "All doors hold."; else echo "FAILED. Logs:"; tail -5 "$W/api.log" "$W/cockpit.log"; fi
exit "$FAIL"
