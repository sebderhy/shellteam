import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const __dirname = dirname(dirname(fileURLToPath(import.meta.url)));
// Honor PORT (set by some launchers) then AI_CHAT_PORT (the .env knob), else 3456.
export const PORT = parseInt(process.env.PORT || process.env.AI_CHAT_PORT || "3456", 10);
// Bind address for the cockpit. Loopback by default: it sits behind the
// FastAPI proxy, or is reached on a localhost/tailnet-only path. It checks a
// credential on its own socket (lib/owner-gate.mjs), so install.sh --lan-host
// can bind it on a private network; it speaks plain HTTP, so never put :3456
// on the open internet.
export const HOST = process.env.AI_CHAT_HOST || process.env.HOST || "127.0.0.1";
export const HOME = process.env.HOME || "/home/user";
// Workspace lock (guest cockpit — docs/decisions/20260707-scoped-guest-cockpit.md):
// when set, every session is pinned inside this directory and the workspace
// picker offers only it. Unset (the default) = zero behavior change; this is a
// UX/workspace pin for a trusted guest's dedicated cockpit instance, NOT an OS
// security boundary.
export const WORKSPACE_LOCK = process.env.SHELLTEAM_WORKSPACE_LOCK
  ? resolve(process.env.SHELLTEAM_WORKSPACE_LOCK)
  : null;
export const GUEST_NAME = process.env.SHELLTEAM_GUEST_NAME || null;
export const PUBLIC_DIR = join(__dirname, "public");
export const SESSION_FILE = join(HOME, ".claude-chat-session.json");
export const API_KEY_FILE = join(HOME, ".config", "shellteam", "api-key");
export const OPENAI_API_KEY_FILE = join(HOME, ".config", "shellteam", "openai-api-key");
// A company LLM gateway entered in Settings ({ baseUrl, token }); wins over the
// same gateway set in .env. See lib/session.mjs gatewayFor.
export const CLAUDE_GATEWAY_FILE = join(HOME, ".config", "shellteam", "claude-gateway.json");
export const OPENAI_GATEWAY_FILE = join(HOME, ".config", "shellteam", "openai-gateway.json");
export const SUBSCRIPTION_RECOVERY_FILE = join(HOME, ".config", "shellteam", "subscription-recovery.json");
export const CREDENTIALS_FILE = join(HOME, ".claude", ".credentials.json");
export const CODEX_AUTH_FILE = join(HOME, ".codex", "auth.json");
// Antigravity CLI (`agy`) writes its Google-OAuth token here after sign-in. The
// filename is `antigravity-oauth-token` (verified against agy 1.0.16 — NOT
// `oauth_tokens.json`, which the CLI never writes); its existence = signed-in.
export const ANTIGRAVITY_AUTH_FILE = join(HOME, ".gemini", "antigravity-cli", "antigravity-oauth-token");
export const CLAUDE_CONFIG_FILE = join(HOME, ".claude.json");
export const MODEL_FILE = join(HOME, ".claude-chat-model.txt");
export const TABS_FILE = join(HOME, ".claude-chat-tabs.json");
// The projects column's list: folders and the names the owner gave them (SHE-168).
export const PROJECTS_FILE = join(HOME, ".config", "shellteam", "projects.json");
// Chats moved into a project, one JSON line each. The Reports tab reads it so
// a moved chat's reports follow it (api/services/report_catalog.py).
export const SESSION_MOVES_FILE = join(HOME, ".config", "shellteam", "moved-sessions.jsonl");
// Where agents' browser tools connect: the gate in front of the browser
// (lib/browser-gate.mjs, SHE-170). Loopback only. The control plane writes the
// same port into the agents' launch layer (api/config.py BROWSER_GATE_PORT).
export const BROWSER_GATE_PORT = Number(process.env.BROWSER_GATE_PORT || 3878);
export const STEEL_PORT = Number(process.env.STEEL_PORT || 3877);
// A private count of which controls the owner uses (SHE-204, lib/ui-use.mjs). Never leaves the box.
export const UI_USE_FILE = join(HOME, ".config", "shellteam", "ui-use.json");
// The ids of messages the cockpit took, so a resend after a restart lands once (SHE-234).
export const SEND_RECEIPTS_FILE = join(HOME, ".config", "shellteam", "send-receipts.json");
// Reports a chat wrote, one JSON line each, recorded when the turn ends, so
// reports from every agent land in their project (lib/report-writes.mjs, SHE-177).
export const REPORT_WRITES_FILE = join(HOME, ".config", "shellteam", "report-writes.jsonl");
export const CODEX_HISTORY_DIR = join(HOME, ".config", "shellteam", "codex-history");
// Hard links to the Claude transcripts of open tabs, so a tab's conversation
// survives Claude Code's own 30-day transcript cleanup (SHE-173).
export const CLAUDE_TRANSCRIPT_KEEP_DIR = join(HOME, ".config", "shellteam", "claude-transcripts");
export const BROKER_STATE_FILE = join(HOME, ".config", "shellteam", "delegation-broker.json");
export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-6";
export const DEFAULT_CODEX_MODEL = "gpt-6.2-sol-max";
export const DEFAULT_ANTIGRAVITY_MODEL = "gemini-4-argon-high";
// Back-compat alias — the generic "default model" is the Claude default.
export const DEFAULT_MODEL = DEFAULT_CLAUDE_MODEL;

export const BROKER_SLOT_POOLS = {
  ma: [1000, 1001, 1002, 1003],
  guest: [1100, 1101],
};

export const MIME_TYPES = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
