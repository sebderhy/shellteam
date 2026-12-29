import "./lib/node-version.mjs"; // first: refuses to start on a Node that is too old
import { withPhoneNote } from "./lib/phone-note.mjs";
import { createServer } from "node:http";
import {
  readFileSync,
  existsSync,
  writeFileSync,
  mkdirSync,
  unlinkSync,
  rmSync,
  renameSync,
  statSync,
  readdirSync,
} from "node:fs";
import { join, extname, dirname, resolve } from "node:path";
import { spawn } from "node:child_process";
import { WebSocketServer } from "ws";

import { PORT, HOST, HOME, PUBLIC_DIR, MIME_TYPES, WORKSPACE_LOCK, GUEST_NAME } from "./lib/constants.mjs";
import { listWorkspaces } from "./lib/workspaces.mjs";
import {
  listProjects, ensureProject, projectFor, renameProject, removeProject, reorderProjects,
  createProject, openProject, cloneProject,
} from "./lib/projects.mjs";
import { recordUse } from "./lib/ui-use.mjs";
import { createBrowserGate } from "./lib/browser-gate.mjs";
import { createBrowserBackups } from "./lib/browser-backup.mjs";
import { chatOfLocalPort } from "./lib/peer-chat.mjs";
import { BROWSER_GATE_PORT, STEEL_PORT } from "./lib/constants.mjs";
import { moveInPrompt, recordSessionMove } from "./lib/project-move.mjs";
import { installedAgents } from "./lib/agents/registry.mjs";
import { enabledModules, codexProviderOverrides } from "./lib/agent-layer.mjs";
import { proxyBrowserHttp, proxyBrowserUpgrade, browserProxyEnabled } from "./lib/browser-proxy.mjs";
import {
  listSessions,
  searchSessions,
  listFiles,
  expandFileReferences,
  safeFileApiPath,
} from "./lib/history.mjs";
import { forPage } from "./lib/page-view.mjs";
import {
  loadModel,
  saveModel,
  loadApiKey,
  loadOpenAIApiKey,
  saveProviderKey,
  saveProviderGateway,
  clearProviderGateway,
  gatewaySummary,
  getCliEnv,
  authModeFor,
  modelPermitted,
  subscriptionStatusFor,
  recordSubscriptionAuthFailure,
  startClaudeAuth,
  completeClaudeAuth,
  signOutClaude,
  hasOAuthCredentials,
  hasCodexOAuthCredentials,
  startCodexDeviceAuth,
  cancelCodexAuth,
  getPendingCodexAuth,
  hasAntigravityOAuthCredentials,
  startAntigravityAuth,
  completeAntigravityAuth,
  cancelAntigravityAuth,
  getPendingAntigravityAuth,
  getPendingOAuth,
} from "./lib/session.mjs";
import {
  setBroadcast,
  moveSlot,
  restoreSlots,
  startTranscriptKeeper,
  resumeLostBackgroundTasks,
  beginShutdown,
  listSlots,
  createSlot,
  clientCreateSlot,
  allocateSlotId,
  hasSlot,
  flushTabs,
  deleteSlot,
  destroyPrivateSlot,
  idlePrivateSlots,
  renameSlot,
  reorderSlots,
  startAgent,
  stopAgent,
  stopAllAgents,
  interruptAgent,
  sendMessage,
  answerQuestion,
  resetSlot,
  resumeSession,
  rewindSlot,
  compactSlot,
  compactThenSend,
  replayStateToSocket,
  addUserMessage,
  isQueryActive,
  getIsGenerating,
  getSessionId,
  setSessionId,
  getCwd,
  setCwd,
  setSlotModel,
  switchSlotModel,
  forkSlot,
  mergeSlot,
  getSlotModel,
  getTotalCost,
  getApiKeySource,
  setApiKeySource,
  getHistory,
  refreshSlotFromDisk,
  pruneStaleSlots,
  setNeedsOwner,
  markSlotUsed,
  isSlotUnread,
  setSlotUnread,
  clampToWorkspaceLock,
} from "./lib/session-manager.mjs";
import * as TerminalBridge from "./lib/terminal-bridge.mjs";
import { attachShellSocket } from "./lib/shell-terminal.mjs";
import { startDeviceFlow as startGitHubFlow, getStatus as getGitHubStatus, disconnect as disconnectGitHub, listRepos as listGitHubRepos, startClones as startGitHubClones, cloneStatus as gitHubCloneStatus } from "./lib/github-auth.mjs";
import { includedModelsByFamily, loadCatalog } from "./lib/model-catalog.mjs";
import {
  handleUpload as sharedHandleUpload,
  handleTranscribe as sharedHandleTranscribe,
  handleSpeak as sharedHandleSpeak,
  readBody as sharedReadBody,
  jsonResponse as sharedJsonResponse,
} from "../shared/media-handlers.mjs";
import { internalCallerAuthorized } from "./lib/internal-auth.mjs";
import { maskSocket, scrubMasterToken } from "./lib/secret-mask.mjs";

import { ownerGateFromEnv } from "./lib/owner-gate.mjs";
import { claimState, keepState, releaseState, EXIT_STATE_HELD, HOST as STATE_HOST } from "./lib/state-owner.mjs";
import { TABS_FILE } from "./lib/constants.mjs";

// SHE-226: the cockpit checks who is asking, on its own socket. Built while
// OWNER_TOKEN is still in the environment (only whether it is set is kept).
const ownerGate = ownerGateFromEnv();
// SHE-147: no agent, shell or tool this cockpit starts inherits the master token.
scrubMasterToken();
import { createLiveDelegationBroker } from "./lib/delegation-broker.mjs";
import { collectUsageCached } from "./lib/usage.mjs";
import { aiAvailability, startAiAvailabilityPolling } from "./lib/ai-availability.mjs";
import { refuseCrossSite, frameAncestors, appDomainIsDirect } from "./lib/request-gate.mjs";
import { sendId, alreadyTaken, markTaken } from "./lib/send-receipts.mjs";

// --- State ---
const browserSockets = new Set();
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEARTBEAT_TIMEOUT_MS = 90_000;

const delegationBroker = createLiveDelegationBroker({
  createSlot,
  setSlotModel,
  setCwd,
  resetSlot,
  resumeSession,
  addUserMessage,
  isQueryActive,
  startAgent,
  sendMessage,
  interruptAgent,
  log(level, message) {
    const prefix = `[delegation-broker] ${message}`;
    if (level === "warn") console.warn(prefix);
    else console.log(prefix);
  },
});

function isBrokerPayload(obj) {
  return obj?.slot !== undefined && delegationBroker.isBrokerSlot(obj.slot);
}

// Wire up broadcast
function broadcast(obj) {
  delegationBroker.handleWorkerEvent(obj).catch((err) => {
    console.error("[delegation-broker] Failed to handle worker event:", err.message);
  });
  const page = JSON.stringify(forPage(obj)); // the broker reads results: it gets them whole
  let whole = null;
  for (const ws of browserSockets) {
    const wantsBroker = ws._clientType === "broker";
    if (isBrokerPayload(obj) && !wantsBroker) continue;
    if (isBrokerPayload(obj) && wantsBroker && !ws._brokerSlots?.has(obj.slot)) continue;
    if (ws.readyState === 1) ws.send(wantsBroker ? (whole ??= JSON.stringify(obj)) : page);
  }
}
// --- The browser gate (SHE-170, lib/browser-gate.mjs) ---------------------
// Agents' browser tools connect to it instead of the browser, so the owner can
// take the browser (agents are refused until it is handed back), one chat
// browses at a time, and the cockpit knows which chat that is.
let browserGate = null;
// The backup browser (SHE-232): per chat, a Browser Use browser the gate sends
// that chat to. The control plane holds the key; with none, `on` says so.
const browserBackups = createBrowserBackups();
const BROWSER_HANDED_BACK = `<cockpit-notice>
The owner has handed the browser back to you. The page may have changed while they had it: look at it again (take a snapshot) before you act, then continue what you were doing.
</cockpit-notice>`;

/** The owner hands the browser back: every chat that was waiting for it (it
 *  asked for the owner's turn, or was refused meanwhile) is told, and resumes. */
async function handBrowserBack() {
  const chats = new Set(browserGate.handBack().map(Number));
  for (const s of listSlots()) if (s.needsOwner) chats.add(s.id);
  for (const slot of chats) {
    const row = listSlots().find((s) => s.id === slot);
    if (!row) continue;
    setNeedsOwner(slot, null);
    // Mid-turn, its next browser command simply works again: nothing to say.
    if (row.isGenerating) continue;
    addUserMessage(slot, BROWSER_HANDED_BACK);
    broadcast({ type: "history", messages: getHistory(slot), slot });
    try {
      if (!isQueryActive(slot)) await startAgent(slot);
      await sendMessage(slot, BROWSER_HANDED_BACK);
      console.log(`[ai-chat] Browser handed back: chat ${slot} told to continue`);
    } catch (e) {
      console.error(`[ai-chat] Browser handed back, but chat ${slot} could not be told: ${e.message}`);
    }
  }
  broadcast(buildStatus());
}

/** The gate's state, plus the owner's live view when the chat browsing is on
 *  the backup browser (SHE-232). Sent to the owner's pages only. */
function browserState() {
  const s = browserGate.state();
  const chat = s.holder != null ? String(s.holder) : null;
  return { ...s, backup: chat ? browserBackups.liveUrlFor(chat) : null };
}

function startBrowserGate() {
  // An employee's cockpit reaches its own browser sidecar: no gate there.
  if (!enabledModules().includes("browser") || browserProxyEnabled()) return;
  const slotOf = (chat) => listSlots().find((s) => String(s.id) === chat);
  browserGate = createBrowserGate({
    upstream: (chat) => browserBackups.wsFor(chat) || `ws://127.0.0.1:${STEEL_PORT}`,
    backup: (chat, on) => (on ? browserBackups.on(chat) : browserBackups.off(chat)),
    identify: chatOfLocalPort,
    chatName: (chat) => slotOf(chat)?.label || (chat === "terminal" ? "an agent in the terminal" : `chat ${chat}`),
    isWorking: (chat) => { const s = slotOf(chat); return s ? s.isGenerating : null; },
    onChange: (e) => {
      if (e.type === "ask" && !setNeedsOwner(Number(e.chat), e.what)) {
        console.warn(`[ai-chat] Browser: chat ${e.chat} asked for the owner's turn but is not an open chat`);
      }
      // `chat`, not `slot`: this is about the browser, it is not a chat message.
      broadcast({ type: "browser_event", event: e.type, chat: e.chat != null && e.chat !== "terminal" ? Number(e.chat) : null });
      broadcast(buildStatus());
    },
  });
  browserGate.listen(BROWSER_GATE_PORT)
    .then((port) => console.log(`[ai-chat] Browser gate listening on 127.0.0.1:${port} -> the browser on :${STEEL_PORT}`))
    .catch((err) => {
      // Loud: without the gate, agents on this box cannot browse.
      console.error(`[ai-chat] BROWSER GATE FAILED to listen on 127.0.0.1:${BROWSER_GATE_PORT} (${err.message}). Agents cannot use the browser until this is fixed: free the port or set BROWSER_GATE_PORT in .env and restart ShellTeam.`);
      browserGate = null;
    });
}

setBroadcast(broadcast);
// One machine holds the cockpit's state at a time (SHE-227): on a home folder
// shared by several machines, a second cockpit must not touch the first one's
// tabs or resume its tasks.
{
  const claim = claimState(TABS_FILE);
  if (claim.held) {
    console.error(`[ai-chat] NOT STARTING: the cockpit state in ${HOME} is in use by machine "${claim.by}" (seen ${claim.seenSecondsAgo}s ago), and this is "${STATE_HOST}". This home folder is shared between machines; ShellTeam runs on one of them at a time. Stop it there first (systemctl --user stop shellteam-ai-chat), or give this machine its own home.`);
    process.exit(EXIT_STATE_HELD);
  }
  keepState(TABS_FILE);
}
restoreSlots();
startBrowserGate();
startTranscriptKeeper();
// Every folder an open chat works in is a project in the projects column.
for (const s of listSlots()) ensureProject(s.cwd);
// A slot whose CLI died with background tasks running (this very restart, or
// a crash the previous process never got to report) is resumed with a notice
// naming them, once clients can receive the reply (SHE-93).
setTimeout(resumeLostBackgroundTasks, 3000).unref();

// Keep key-gated capability flags (Pi's included models, voice input) live: poll the
// control plane and push a fresh status to every connected client the moment
// a feature key is added/removed in the dashboard — no cockpit restart.
startAiAvailabilityPolling({ onChange: () => broadcast(buildStatus()) });

// --- Status builder ---

// The credential/provider flags every status payload carries. Single source of
// truth so the WS `buildStatus` and the HTTP `/api/status` can never drift (a
// missing `hasAntigravityOAuth` on one side once made the Settings dot flip).
function authFlags() {
  // Key-gated capabilities (Pi/Fireworks, voice input/ElevenLabs) come
  // from the control plane's LIVE /internal/ai/status — the dashboard's
  // Feature-keys settings change them at runtime, so this process's spawn-time
  // env would go stale. aiAvailability() falls back to process env only while
  // the control plane is unreachable.
  const ai = aiAvailability();
  return {
    hasApiKey: !!loadApiKey(),
    hasOpenAIKey: !!loadOpenAIApiKey(),
    hasOAuth: hasOAuthCredentials(),
    hasCodexOAuth: hasCodexOAuthCredentials(),
    hasAntigravityOAuth: hasAntigravityOAuthCredentials(),
    // Pi runs the included models on the managed Fireworks relay; it only works when the box
    // actually holds a Fireworks key. Surface that so the UI never treats
    // Pi as a universal fallback on a box that hasn't configured it.
    hasPi: ai.pi,
    // Voice input needs an ElevenLabs key on the control plane — the client
    // hides the mic button when this is false.
    sttAvailable: ai.stt,
    // Same key, the other direction: spoken replies. A guest cockpit holding
    // only a scoped STT token reads false here, which is the truth — voice
    // output is not lent with voice input.
    ttsAvailable: ai.tts,
    // Which agent CLIs exist on this box's PATH ({ claude: true, … }). The UI
    // hides setup tabs and model-picker groups for absent families — the
    // employee container only ships claude + codex.
    installedAgents: installedAgents(),
    apiKeySource: getApiKeySource(),
    // How each family will BILL: "subscription" (OAuth, on the user's plan),
    // "apikey" (pay-per-token — expensive), "included" (managed proxy), or "none".
    // Derived from the SAME authModeFor() that decides what getCliEnv() launches
    // with, so the UI badge can never disagree with what actually runs.
    authMode: {
      claude: authModeFor("claude"),
      codex: authModeFor("codex"),
      antigravity: authModeFor("antigravity"),
      pi: authModeFor("pi"),
    },
    // A company LLM gateway per family ({ host, source: "settings"|"env" }),
    // never its token. Set when authMode is "gateway".
    gateways: { claude: gatewaySummary("claude"), codex: gatewaySummary("codex") },
    // Models offered on this box's own key ({ codex: ["gpt-6-luna-max"] },
    // from INCLUDED_MODELS). A family listed here bills "included": the UI asks
    // for the user's own plan first and offers exactly these models "on us".
    includedModels: includedModelsByFamily(),
    // INCLUDED_MODELS_SKIP_SIGNIN=1: open straight into the chat on those
    // models instead of asking for the user's own plan first (SHE-130).
    includedSkipSignin: process.env.INCLUDED_MODELS_SKIP_SIGNIN === "1",
    // Health is independent from billing mode. An expired subscription can
    // coexist with "apikey" when ShellTeam has fallen back to a metered key.
    subscriptionStatus: {
      claude: subscriptionStatusFor("claude"),
      codex: subscriptionStatusFor("codex"),
      antigravity: subscriptionStatusFor("antigravity"),
    },
  };
}

function buildStatus(overrides = {}) {
  // The top-level cwd/sessionId/… are legacy slot-0 fields (the client derives
  // real per-slot state from `slots`). Read them from the lowest EXISTING slot,
  // never a hardcoded `getCwd(0)` — those getters call ensureSlot(0), which
  // RE-CREATES slot 0 as a read side effect. After the user closes slot 0
  // (SHE-50) the very next status broadcast would otherwise resurrect it (and
  // persist it back to TABS_FILE), reopening the exact bug. listSlots() never
  // creates, so the primary id is a real, present slot.
  const userSlots = listSlots().filter((s) => !delegationBroker.isBrokerSlot(s.id));
  const primaryId = userSlots[0]?.id ?? 0;
  return {
    type: "status",
    ...authFlags(),
    // Workspace lock (guest cockpit): both null on a normal box. When locked,
    // the client hides the workspace switcher and shows a lock badge —
    // enforcement itself is server-side (set_cwd guard + session-manager clamp).
    workspaceLock: WORKSPACE_LOCK,
    // This cockpit answers every `send` that carries an id with `send_ack`
    // (SHE-233). The page resends only to a cockpit that says so (SHE-234).
    confirmsSends: true,
    guestName: GUEST_NAME,
    home: HOME,
    projects: listProjects(),
    // Who has the browser: the owner or the agents, and which chat (SHE-170).
    browser: browserGate ? browserState() : null,
    model: loadModel(),
    cwd: getCwd(primaryId),
    sessionId: getSessionId(primaryId),
    totalCost: getTotalCost(primaryId),
    isGenerating: getIsGenerating(primaryId),
    slots: userSlots.map(s => ({
      ...s,
      totalCost: getTotalCost(s.id),
    })),
    ...overrides,
  };
}

// Provider CLIs can refresh or invalidate OAuth files while running, outside
// any ShellTeam endpoint. Watch the compact credential state and push changes
// to every cockpit without requiring a service restart or page reload.
let lastCredentialSnapshot = JSON.stringify(authFlags());
const credentialPoll = setInterval(() => {
  const flags = authFlags();
  const snapshot = JSON.stringify(flags);
  if (snapshot === lastCredentialSnapshot) return;
  lastCredentialSnapshot = snapshot;
  console.warn(`[ai-chat] Credential state changed: modes=${JSON.stringify(flags.authMode)} subscriptions=${JSON.stringify(flags.subscriptionStatus)}`);
  broadcast(buildStatus());
}, 3_000);
credentialPoll.unref();

// The wire shape the cockpit expects for one past session (list + search share it).
const sessionListRecord = (s) => ({
  sessionId: s.sessionId,
  firstMessage: s.firstMessage,
  mtime: s.mtime,
  project: s.project,
  cwd: s.cwd,
  model: s.model,
  turnCount: s.turnCount,
  provider: s.provider,
});

// --- File API helpers (readBody/jsonResponse from shared/media-handlers.mjs) ---

const readBody = sharedReadBody;
const jsonResponse = sharedJsonResponse;

// A header value must be Latin-1: a folder named in Hebrew threw here and
// took the process down. ASCII fallback plus the RFC 5987 UTF-8 form.
function attachmentHeader(filename) {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

// Only the dashboard may frame the cockpit (SHE-162).
const FRAME_HEADERS = (req) => ({
  "Content-Security-Policy": `frame-ancestors ${frameAncestors(req.headers.host, Number(process.env.API_PORT || 8000)).join(" ")}`,
});

function handleFileAPI(req, res) {
  // The editor's backend: writes, deletes, whole-folder zips. Only the control
  // plane may call it (its secret, which no browser holds), and only for a
  // request that came through the owner-only editor path (its marker). The
  // cockpit's own origin renders untrusted model output and gets neither.
  if (req.headers["x-forwarded-by"] !== "control-plane" || !ownerGate.isControlPlane(req)) {
    jsonResponse(res, 403, { error: "Direct access forbidden" });
    return;
  }

  const url = new URL(req.url, "http://localhost");
  const route = url.pathname;

  if (route === "/_api/zip" && req.method === "GET") {
    const zipPath = url.searchParams.get("path") || "";
    const abs = safeFileApiPath(zipPath);
    if (!abs) return jsonResponse(res, 400, { error: "Invalid path" });
    if (!existsSync(abs)) return jsonResponse(res, 404, { error: "Not found" });
    const stat = statSync(abs);
    const name = abs.split("/").pop();

    if (stat.isDirectory()) {
      res.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Disposition": attachmentHeader(`${name}.zip`),
      });
      const proc = spawn("zip", ["-r", "-", "."], { cwd: abs, stdio: ["ignore", "pipe", "ignore"] });
      proc.stdout.pipe(res);
      proc.on("error", () => { res.end(); });
    } else {
      const parent = dirname(abs);
      res.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Disposition": attachmentHeader(`${name}.zip`),
      });
      const proc = spawn("zip", ["-", name], { cwd: parent, stdio: ["ignore", "pipe", "ignore"] });
      proc.stdout.pipe(res);
      proc.on("error", () => { res.end(); });
    }
    return;
  }

  if (req.method !== "POST") {
    jsonResponse(res, 405, { error: "Method not allowed" });
    return;
  }

  if (route === "/_api/write") {
    readBody(req).then((body) => {
      const { path: filePath, content } = JSON.parse(body.toString());
      const abs = safeFileApiPath(filePath);
      if (!abs) return jsonResponse(res, 400, { error: "Invalid path" });
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content);
      jsonResponse(res, 200, { ok: true });
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  if (route === "/_api/upload") {
    const filePath = req.headers["x-file-path"];
    const abs = safeFileApiPath(filePath);
    if (!abs) return jsonResponse(res, 400, { error: "Invalid path" });
    readBody(req).then((body) => {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, body);
      jsonResponse(res, 200, { ok: true });
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  if (route === "/_api/mkdir") {
    readBody(req).then((body) => {
      const { path: dirPath } = JSON.parse(body.toString());
      const abs = safeFileApiPath(dirPath);
      if (!abs) return jsonResponse(res, 400, { error: "Invalid path" });
      mkdirSync(abs, { recursive: true });
      jsonResponse(res, 200, { ok: true });
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  if (route === "/_api/delete") {
    readBody(req).then((body) => {
      const { path: delPath } = JSON.parse(body.toString());
      const abs = safeFileApiPath(delPath);
      if (!abs) return jsonResponse(res, 400, { error: "Invalid path" });
      if (!existsSync(abs)) return jsonResponse(res, 404, { error: "Not found" });
      const stat = statSync(abs);
      if (stat.isDirectory()) {
        rmSync(abs, { recursive: true });
      } else {
        unlinkSync(abs);
      }
      jsonResponse(res, 200, { ok: true });
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  if (route === "/_api/rename") {
    readBody(req).then((body) => {
      const { oldPath, newPath } = JSON.parse(body.toString());
      const absOld = safeFileApiPath(oldPath);
      const absNew = safeFileApiPath(newPath);
      if (!absOld || !absNew) return jsonResponse(res, 400, { error: "Invalid path" });
      if (!existsSync(absOld)) return jsonResponse(res, 404, { error: "Not found" });
      mkdirSync(dirname(absNew), { recursive: true });
      renameSync(absOld, absNew);
      jsonResponse(res, 200, { ok: true });
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  jsonResponse(res, 404, { error: "Unknown API route" });
}

// --- Voice/Upload handlers from shared module ---

const handleTranscribe = sharedHandleTranscribe;
const handleSpeak = sharedHandleSpeak;
const handleUpload = sharedHandleUpload;

// --- HTTP Server ---

// What someone with no sign-in gets (SHE-226). A person who opened the cockpit
// address directly is pointed at the dashboard, where the sign-in lives.
function refuseUnsigned(req, res, status) {
  console.warn(`[ai-chat] refused ${req.method} ${req.url.split("?")[0]}: ${status === 503 ? "the control plane did not answer" : "no valid sign-in"}`);
  if (status === 401 && req.method === "GET" && (req.headers.accept || "").includes("text/html")) {
    const host = (req.headers.host || "").replace(/:\d+$/, "");
    const dashboard = `//${host}:${Number(process.env.API_PORT || 8000)}/`;
    res.writeHead(401, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(`<!doctype html><meta charset="utf-8"><title>Sign in</title><body style="font-family:sans-serif;background:#0a0a0a;color:#aaa;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><p>Sign in on the <a style="color:#f59e0b" href="${dashboard}" target="_top">ShellTeam dashboard</a> first.</p>`);
    return;
  }
  jsonResponse(res, status, { error: status === 503 ? "The control plane did not answer" : "Sign in required" });
}

async function handleRequest(req, res) {
  const refused = refuseCrossSite(req, PORT);
  if (refused) {
    console.warn(`[ai-chat] refused ${req.method} ${req.url}: ${refused}`);
    jsonResponse(res, 403, { error: "Cross-site request refused" });
    return;
  }
  // Liveness for the installer and the control plane: says nothing but "up".
  if (req.url === "/healthz" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
    return;
  }
  const signed = await ownerGate.check(req);
  if (!signed.ok) {
    refuseUnsigned(req, res, signed.status);
    return;
  }
  // Employee "Browser" tab: forward /ui/* + /v1/* to this employee's OWN Steel
  // sidecar (inert unless STEEL_BROWSER_URL is set — owner cockpit unaffected).
  if (proxyBrowserHttp(req, res)) return;

  if (req.url === "/upload" && req.method === "POST") {
    handleUpload(req, res).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  if (req.url === "/transcribe" && req.method === "POST") {
    handleTranscribe(req, res);
    return;
  }

  if (req.url === "/speak" && req.method === "POST") {
    handleSpeak(req, res);
    return;
  }

  if (req.url === "/internal/dream/prune-stale-tabs" && req.method === "POST") {
    if (!internalCallerAuthorized(req, { label: "dream prune" })) {
      jsonResponse(res, 403, { error: "internal endpoint" });
      return;
    }
    readBody(req).then((body) => {
      const { maxAgeDays } = JSON.parse(body.toString());
      jsonResponse(res, 200, pruneStaleSlots(maxAgeDays));
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  // Environment Mirror: the control plane just received a laptop tarball and
  // wants a migration running before the user even opens the cockpit. This
  // STARTS AN AGENT from a caller-supplied prompt, so it is gated on the shared
  // internal secret + an Origin refusal (internalCallerAuthorized) — loopback
  // alone is not a boundary when the attacker is a page in the owner's browser.
  if (req.url === "/internal/mirror/kickoff" && req.method === "POST") {
    if (!internalCallerAuthorized(req, { label: "mirror kickoff" })) {
      jsonResponse(res, 403, { error: "internal endpoint" });
      return;
    }
    readBody(req).then(async (body) => {
      const { prompt, title } = JSON.parse(body.toString());
      if (!prompt) {
        jsonResponse(res, 400, { error: "prompt required" });
        return;
      }
      const slot = allocateSlotId(undefined, (id) => delegationBroker.isBrokerSlot(id));
      createSlot(slot, {});
      if (title) renameSlot(slot, title);
      addUserMessage(slot, prompt);
      await startAgent(slot);
      await sendMessage(slot, prompt);
      broadcast(buildStatus());
      console.log(`[ai-chat] Mirror kickoff: started migration in tab ${slot}`);
      jsonResponse(res, 200, { slot });
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  // --- HTTP API for OAuth + key management ---
  if (req.url === "/api/test-key" && req.method === "POST") {
    readBody(req).then(async (body) => {
      const { provider } = JSON.parse(body.toString());
      const start = Date.now();
      const username = process.env.SHELLTEAM_USERNAME || "user";

      if (provider === "claude") {
        if (authModeFor("claude") === "none") {
          return jsonResponse(res, 200, { success: false, error: "No Claude key or OAuth credentials" });
        }
        // The "haiku" alias, not a pinned ID: a company gateway may serve a
        // different Haiku, which it maps via ANTHROPIC_DEFAULT_HAIKU_MODEL.
        const proc = spawn("claude", [
          "-p", `Hi, I'm ShellTeam user ${username}, testing that my Claude configuration works. Reply with just: ok`,
          "--model", "haiku", "--max-turns", "1",
        ], { cwd: HOME, timeout: 20000, env: getCliEnv(), stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "", stderr = "";
        proc.stdout.on("data", (d) => { stdout += d; });
        proc.stderr.on("data", (d) => { stderr += d; });
        proc.on("close", (code) => {
          const latency = Date.now() - start;
          if (code === 0 && stdout.trim()) {
            jsonResponse(res, 200, { success: true, latency_ms: latency });
          } else {
            const errMsg = stderr.trim().split("\n").pop() || stdout.trim() || `Exit code ${code}`;
            if (recordSubscriptionAuthFailure("claude", errMsg)) broadcast(buildStatus());
            jsonResponse(res, 200, { success: false, error: errMsg });
          }
        });
        proc.on("error", (err) => {
          jsonResponse(res, 200, { success: false, error: err.message });
        });
      } else if (provider === "openai") {
        if (authModeFor("codex") === "none") {
          return jsonResponse(res, 200, { success: false, error: "No OpenAI key or OAuth credentials" });
        }
        const env = getCliEnv();
        const proc = spawn("codex", [
          "exec", "--skip-git-repo-check",
          ...codexProviderOverrides(env).flatMap((o) => ["-c", o]),
          `Hi, I'm ShellTeam user ${username}, testing that my OpenAI configuration works. Reply with just: ok`,
        ], { cwd: HOME, timeout: 30000, env, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "", stderr = "";
        proc.stdout.on("data", (d) => { stdout += d; });
        proc.stderr.on("data", (d) => { stderr += d; });
        proc.on("close", (code) => {
          const latency = Date.now() - start;
          if (code === 0) {
            jsonResponse(res, 200, { success: true, latency_ms: latency });
          } else {
            const errMsg = stderr.trim().split("\n").pop() || stdout.trim() || `Exit code ${code}`;
            if (recordSubscriptionAuthFailure("codex", errMsg)) broadcast(buildStatus());
            jsonResponse(res, 200, { success: false, error: errMsg });
          }
        });
        proc.on("error", (err) => {
          jsonResponse(res, 200, { success: false, error: err.message });
        });
      } else if (provider === "antigravity") {
        if (!hasAntigravityOAuthCredentials()) {
          return jsonResponse(res, 200, { success: false, error: "No Antigravity credentials — sign in with Google first" });
        }
        // agy's one-shot print mode. --print-timeout bounds agy's own wait; the
        // spawn timeout is the hard ceiling — both kept under the FastAPI proxy's
        // 30s so a hang comes back as a clean failure, not a proxy 500.
        const proc = spawn("agy", [
          "-p", `Hi, I'm ShellTeam user ${username}, testing that my Antigravity configuration works. Reply with just: ok`,
          "--print-timeout", "22s",
        ], { cwd: HOME, timeout: 28000, env: getCliEnv(), stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "", stderr = "";
        proc.stdout.on("data", (d) => { stdout += d; });
        proc.stderr.on("data", (d) => { stderr += d; });
        proc.on("close", (code) => {
          const latency = Date.now() - start;
          if (code === 0 && stdout.trim()) {
            jsonResponse(res, 200, { success: true, latency_ms: latency });
          } else {
            const errMsg = stderr.trim().split("\n").pop() || stdout.trim().slice(0, 200) || `Exit code ${code}`;
            if (recordSubscriptionAuthFailure("antigravity", errMsg)) broadcast(buildStatus());
            jsonResponse(res, 200, { success: false, error: errMsg });
          }
        });
        proc.on("error", (err) => {
          jsonResponse(res, 200, { success: false, error: err.message });
        });
      } else {
        jsonResponse(res, 400, { error: "Unknown provider. Use 'claude', 'openai', or 'antigravity'." });
      }
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  if (req.url === "/api/status") {
    jsonResponse(res, 200, authFlags());
    return;
  }

  const requestUrl = new URL(req.url, "http://localhost");
  if (requestUrl.pathname === "/api/usage") {
    const force = requestUrl.searchParams.get("refresh") === "1"
      || req.headers["x-shellteam-refresh"] === "1";
    collectUsageCached({ force })
      .then((usage) => jsonResponse(res, 200, usage))
      .catch((err) => {
        console.error("[ai-chat] Usage collection failed:", err);
        jsonResponse(res, 200, { error: "Usage information is temporarily unavailable" });
      });
    return;
  }

  // Box identity for the frontend: the real $HOME (path→URL linkification must
  // recognize /home/<user>/… — the old hardcoded /home/user was a Cloud-ism)
  // and where files get URLs (the dashboard origin serves ~/<path> directly).
  if (req.url === "/api/box") {
    jsonResponse(res, 200, {
      home: HOME,
      appDomain: process.env.APP_DOMAIN || "localhost",
      apiPort: Number(process.env.API_PORT || 8000),
      // Enabled modules (layer.json) — the frontend keeps first-run copy
      // honest: never promise a browser/apps the install doesn't have.
      modules: enabledModules(),
      // Reached at <name>:<API_PORT> over plain HTTP, not behind a TLS proxy (SHE-248).
      direct: appDomainIsDirect(process.env),
    });
    return;
  }

  // The model catalog (config/models.json) — the browser builds the model
  // dropdown + does model->agent routing from this. Single source of truth
  // shared with the Python control plane. Add a model there, restart, done.
  if (req.url === "/api/models") {
    jsonResponse(res, 200, loadCatalog());
    return;
  }

  if (req.url === "/api/activity") {
    const slots = listSlots();
    const activeQueries = slots.filter(s => s.isGenerating);
    jsonResponse(res, 200, {
      browserConnections: browserSockets.size,
      activeQueries: activeQueries.length,
      slots: slots.map(s => ({ id: s.id, model: s.model, isGenerating: s.isGenerating })),
    });
    return;
  }

  if (req.url === "/api/oauth/start" && req.method === "POST") {
    const pending = getPendingOAuth();
    if (pending) { jsonResponse(res, 200, { url: pending.url }); return; }
    let done = false;
    const reply = (status, payload) => { if (!done) { done = true; jsonResponse(res, status, payload); } };
    startClaudeAuth(
      (url) => reply(200, { url }),
      (error) => reply(504, { error }),
    );
    return;
  }

  if (req.url === "/api/oauth/complete" && req.method === "POST") {
    readBody(req).then(async (body) => {
      const { code } = JSON.parse(body.toString());
      await completeClaudeAuth(code);
      stopAllAgents();
      broadcast(buildStatus());
      jsonResponse(res, 200, { success: true });
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  if (req.url === "/api/oauth/logout" && req.method === "POST") {
    try {
      signOutClaude();
      stopAllAgents();
      broadcast(buildStatus());
      jsonResponse(res, 200, { success: true });
    } catch (err) {
      jsonResponse(res, 500, { error: err.message });
    }
    return;
  }

  if (req.url === "/api/codex-oauth/start" && req.method === "POST") {
    const pending = getPendingCodexAuth();
    if (pending) {
      jsonResponse(res, 200, { userCode: pending.userCode, verificationUri: pending.verificationUri });
      return;
    }
    let done = false;
    const reply = (status, payload) => { if (!done) { done = true; jsonResponse(res, status, payload); } };
    startCodexDeviceAuth(
      () => { stopAllAgents(); broadcast(buildStatus()); },
      // Relay a definitive failure (missing codex binary, instant crash)
      // immediately — waiting out the poll for a generic 504 hides the reason.
      (error) => reply(502, { error }),
    );
    let attempts = 0;
    const poll = () => {
      if (done) return;
      const code = getPendingCodexAuth();
      if (code) {
        reply(200, { userCode: code.userCode, verificationUri: code.verificationUri });
      } else if (++attempts < 30) {
        setTimeout(poll, 200);
      } else {
        reply(504, { error: "Timed out waiting for device code" });
      }
    };
    setTimeout(poll, 200);
    return;
  }

  if (req.url === "/api/antigravity-oauth/start" && req.method === "POST") {
    const pending = getPendingAntigravityAuth();
    if (pending) { jsonResponse(res, 200, { url: pending.url }); return; }
    let done = false;
    const reply = (status, payload) => { if (!done) { done = true; jsonResponse(res, status, payload); } };
    // startAntigravityAuth owns the URL-phase timeout now: on a hang it kills the
    // PTY, clears the pending slot, restores the stashed token, and fires onError —
    // so this handler just relays the outcome (no separate, non-unwinding timer).
    startAntigravityAuth(
      (url) => reply(200, { url }),
      (error) => reply(504, { error }),
    );
    return;
  }

  if (req.url === "/api/antigravity-oauth/complete" && req.method === "POST") {
    readBody(req).then(async (body) => {
      const { code } = JSON.parse(body.toString());
      await completeAntigravityAuth(code);
      stopAllAgents();
      broadcast(buildStatus());
      jsonResponse(res, 200, { success: true });
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  // GitHub connect (gh device-flow) — one code path for the owner cockpit
  // (host) and employee cockpits (container); creds land in this HOME only.
  if (req.url === "/api/github/connect" && req.method === "POST") {
    startGitHubFlow()
      .then((flow) => jsonResponse(res, 200, flow))
      .catch((err) => { console.log(`[github-auth] connect failed: ${err.message}`); jsonResponse(res, 502, { error: err.message }); });
    return;
  }

  if (req.url === "/api/github/status" && req.method === "GET") {
    getGitHubStatus().then((status) => jsonResponse(res, 200, status));
    return;
  }

  if (req.url === "/api/github/disconnect" && req.method === "POST") {
    disconnectGitHub().then(() => jsonResponse(res, 200, { status: "disconnected" }));
    return;
  }

  // Repo picker: list the signed-in user's repos, clone the selected ones
  // into ~/projects (used by the GitHub card in onboarding and Settings).
  if (req.url === "/api/github/repos" && req.method === "GET") {
    listGitHubRepos()
      .then((repos) => jsonResponse(res, 200, { repos }))
      .catch((err) => { console.log(`[github-repos] list failed: ${err.message}`); jsonResponse(res, 502, { error: err.stderr?.trim() || err.message }); });
    return;
  }

  if (req.url === "/api/github/clone" && req.method === "POST") {
    readBody(req).then((body) => {
      const { repos } = JSON.parse(body.toString());
      if (!Array.isArray(repos) || !repos.length) throw new Error("No repositories selected");
      jsonResponse(res, 200, { jobs: startGitHubClones(repos) });
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  if (req.url === "/api/github/clone-status" && req.method === "GET") {
    jsonResponse(res, 200, { jobs: gitHubCloneStatus() });
    return;
  }

  if (req.url === "/api/gateway" && req.method === "POST") {
    readBody(req).then((body) => {
      const { provider, baseUrl, token, clear } = JSON.parse(body.toString());
      if (clear) clearProviderGateway(provider);
      else saveProviderGateway(provider, { baseUrl, token });
      broadcast(buildStatus());
      jsonResponse(res, 200, { success: true, provider });
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  if (req.url === "/api/key" && req.method === "POST") {
    readBody(req).then((body) => {
      const { provider, key } = JSON.parse(body.toString());
      saveProviderKey(provider, key);
      broadcast(buildStatus());
      jsonResponse(res, 200, { success: true, provider });
    }).catch((err) => jsonResponse(res, 400, { error: err.message }));
    return;
  }

  if (req.url.startsWith("/_api/")) {
    handleFileAPI(req, res);
    return;
  }

  // --- Static files ---
  let filePath = req.url.split("?")[0];
  if (filePath === "/" || filePath === "") filePath = "/index.html";

  const fullPath = join(PUBLIC_DIR, filePath);

  if (!fullPath.startsWith(PUBLIC_DIR + "/") && fullPath !== PUBLIC_DIR) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
    const indexPath = join(PUBLIC_DIR, "index.html");
    if (existsSync(indexPath)) {
      res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store", ...FRAME_HEADERS(req) });
      res.end(readFileSync(indexPath));
      return;
    }
    res.writeHead(404);
    res.end("Not found");
    return;
  }

  const ext = extname(fullPath);
  const ct = MIME_TYPES[ext] || "application/octet-stream";
  // App shell/JS/CSS change with every deploy and carry no version in their URL,
  // and the cockpit runs inside the dashboard iframe — a stale app.js/styles.css
  // would resurrect old UI. Never cache those; vendored libs are immutable.
  const cacheControl = filePath.startsWith("/vendor/")
    ? "public, max-age=604800, immutable"
    : "no-store";
  res.writeHead(200, { "Content-Type": ct, "Cache-Control": cacheControl, ...FRAME_HEADERS(req) });
  res.end(readFileSync(fullPath));
}

// The cockpit holds every running agent. A request that throws (a URL the
// parser rejects, a path that is a directory) answers 500 for THAT request;
// before SHE-162 it ended the process, so one GET from any page stopped
// every agent.
const server = createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error(`[ai-chat] ${req.method} ${req.url} threw:`, err);
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
    res.end("Internal error");
  });
});

// --- WebSocket Servers ---

const chatWSS = new WebSocketServer({ noServer: true });
const terminalWSS = new WebSocketServer({ noServer: true });
const shellWSS = new WebSocketServer({ noServer: true });

server.on("upgrade", async (req, socket, head) => {
  const refused = refuseCrossSite(req, PORT, { upgrade: true });
  if (refused) {
    console.warn(`[ai-chat] refused WebSocket ${req.url}: ${refused}`);
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return;
  }
  // A dead socket while the gate asks the control plane must not crash us.
  socket.on("error", () => {});
  const signed = await ownerGate.check(req);
  if (!signed.ok) {
    console.warn(`[ai-chat] refused WebSocket ${req.url.split("?")[0]}: ${signed.status === 503 ? "the control plane did not answer" : "no valid sign-in"}`);
    socket.end(`HTTP/1.1 ${signed.status === 503 ? "503 Service Unavailable" : "401 Unauthorized"}\r\nConnection: close\r\n\r\n`);
    return;
  }
  let url;
  try {
    url = new URL(req.url, "http://localhost");
  } catch {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return;
  }
  if (url.pathname === "/ws") {
    chatWSS.handleUpgrade(req, socket, head, (ws) => chatWSS.emit("connection", ws, req));
  } else if (url.pathname === "/ws/terminal") {
    terminalWSS.handleUpgrade(req, socket, head, (ws) => terminalWSS.emit("connection", ws, req));
  } else if (url.pathname === "/ws/shell") {
    // Plain per-connection bash console (shell.html) — one pty per socket.
    shellWSS.handleUpgrade(req, socket, head, (ws) => attachShellSocket(maskSocket(ws)));
  } else if (proxyBrowserUpgrade(req, socket, head)) {
    // handled: Steel sidecar screencast WS (/v1/sessions/cast, …)
  } else {
    socket.destroy();
  }
});

// =============================================================
// Chat WebSocket — clean switch on msg.type → SessionManager
// =============================================================

chatWSS.on("connection", (ws, req) => {
  maskSocket(ws); // SHE-135: vault values never reach a browser
  const url = new URL(req.url, "http://localhost");
  ws._clientType = url.searchParams.get("client") === "ma" ? "broker" : "browser";
  ws._brokerSlots = new Set();
  console.log(`[ai-chat] Browser connected (${browserSockets.size + 1} total)`);
  ws._lastPong = Date.now();
  browserSockets.add(ws);

  // Send status + pending OAuth state
  const status = buildStatus({
    pendingOAuth: getPendingOAuth(),
    pendingCodexAuth: getPendingCodexAuth(),
    pendingAntigravityAuth: getPendingAntigravityAuth(),
  });
  ws.send(JSON.stringify(status));

  // Send history for all active slots
  for (const s of listSlots().filter((slot) => !delegationBroker.isBrokerSlot(slot.id) || ws._clientType === "broker")) {
    const messages = getHistory(s.id);
    if (messages.length > 0) {
      ws.send(JSON.stringify(forPage({ type: "history", messages, slot: s.id })));
    }
  }

  // Replay in-flight streaming text
  replayStateToSocket(ws, (slotId) => !delegationBroker.isBrokerSlot(slotId) || ws._clientType === "broker");

  // Central existence gate (SHE-52): the server owns which slots exist, so a
  // slot-scoped command for an unknown id — a stale client acting on a tab
  // another device closed — must NEVER create one as a side effect. Refuse,
  // tell that client its slot is gone (it removes the ghost tab; a `send`
  // echoes the content back so no typed text is lost), and re-broadcast the
  // authoritative state.
  const requireSlot = (slot, cmd, extra = {}) => {
    if (hasSlot(slot)) return true;
    console.warn(`[ai-chat] ${cmd} for unknown slot ${slot} refused — closed on another device? (SHE-52)`);
    ws.send(JSON.stringify({ type: "slot_gone", slot, cmd, ...extra }));
    broadcast(buildStatus());
    return false;
  };

  ws.on("message", async (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); }
    catch (e) { console.warn(`[ws] Dropping unparseable frame (${e.message}): ${data.toString().slice(0, 120)}`); return; }

    switch (msg.type) {
      case "pong": {
        ws._lastPong = Date.now();
        break;
      }

      // --- Auth ---
      case "start_oauth": {
        const pending = getPendingOAuth();
        if (pending) {
          ws.send(JSON.stringify({ type: "oauth_url", url: pending.url }));
          break;
        }
        startClaudeAuth(
          (url) => { ws.send(JSON.stringify({ type: "oauth_url", url })); },
          (error) => { ws.send(JSON.stringify({ type: "oauth_error", error })); },
        );
        break;
      }

      case "complete_oauth": {
        try {
          await completeClaudeAuth(msg.code);
          stopAllAgents();
          broadcast({ type: "oauth_success" });
          broadcast(buildStatus({ apiKeySource: "oauth" }));
        } catch (err) {
          console.error("[ai-chat] OAuth error:", err.message);
          ws.send(JSON.stringify({ type: "oauth_error", error: err.message }));
        }
        break;
      }

      case "start_codex_oauth": {
        const pending = getPendingCodexAuth();
        if (pending) {
          ws.send(JSON.stringify({
            type: "codex_device_code",
            userCode: pending.userCode, verificationUri: pending.verificationUri,
          }));
          break;
        }
        startCodexDeviceAuth(
          () => {
            stopAllAgents();
            broadcast({ type: "codex_oauth_success" });
            broadcast(buildStatus());
          },
          (error) => { broadcast({ type: "codex_oauth_error", error }); },
        );
        let pollAttempts = 0;
        const pollForCode = () => {
          const code = getPendingCodexAuth();
          if (code) {
            ws.send(JSON.stringify({
              type: "codex_device_code",
              userCode: code.userCode, verificationUri: code.verificationUri,
            }));
          } else if (++pollAttempts < 30) {
            setTimeout(pollForCode, 200);
          } else {
            ws.send(JSON.stringify({
              type: "codex_oauth_error",
              error: "Timed out waiting for device code from Codex",
            }));
          }
        };
        setTimeout(pollForCode, 500);
        break;
      }

      case "cancel_codex_oauth": {
        cancelCodexAuth();
        broadcast(buildStatus());
        break;
      }

      case "start_antigravity_oauth": {
        const pending = getPendingAntigravityAuth();
        if (pending) {
          ws.send(JSON.stringify({ type: "antigravity_oauth_url", url: pending.url }));
          break;
        }
        startAntigravityAuth(
          (url) => { ws.send(JSON.stringify({ type: "antigravity_oauth_url", url })); },
          (error) => { ws.send(JSON.stringify({ type: "antigravity_oauth_error", error })); },
        );
        break;
      }

      case "complete_antigravity_oauth": {
        try {
          await completeAntigravityAuth(msg.code);
          stopAllAgents();
          broadcast({ type: "antigravity_oauth_success" });
          broadcast(buildStatus());
        } catch (err) {
          console.error("[ai-chat] Antigravity OAuth error:", err.message);
          ws.send(JSON.stringify({ type: "antigravity_oauth_error", error: err.message }));
        }
        break;
      }

      case "cancel_antigravity_oauth": {
        cancelAntigravityAuth();
        broadcast(buildStatus());
        break;
      }

      case "set_api_key": {
        try {
          saveProviderKey(msg.provider, msg.key);
        } catch (err) {
          ws.send(JSON.stringify({ type: "api_key_error", provider: msg.provider, error: err.message }));
          break;
        }
        stopAllAgents();
        broadcast({ type: "api_key_saved", provider: msg.provider });
        broadcast(buildStatus());
        break;
      }

      // --- Chat messages ---
      case "send": {
        const slot = msg.slot ?? 0;
        // The page keeps a message until the box confirms it, and resends it
        // on every reconnect (SHE-233): a copy already taken is confirmed again,
        // never given to the agent twice.
        const id = sendId(msg.id);
        if (id && alreadyTaken(id)) {
          console.log(`[ai-chat] send ${id} for slot ${slot} already taken; confirmed again`);
          ws.send(JSON.stringify({ type: "send_ack", id, slot }));
          break;
        }
        // Echo the content back on refusal — a message typed into a tab that
        // was just closed elsewhere must never be silently lost.
        if (!requireSlot(slot, "send", { content: msg.content, ...(id ? { id } : {}) })) break;
        markSlotUsed(slot);
        let content = msg.content;

        // Build display text for history
        let historyContent = content;
        if (Array.isArray(content)) {
          const textParts = content.filter(b => b.type === "text").map(b => b.text);
          const imageCount = content.filter(b => b.type === "image").length;
          const prefix = imageCount > 0 ? `[${imageCount} image${imageCount > 1 ? "s" : ""}] ` : "";
          historyContent = prefix + textParts.join(" ");
        }
        addUserMessage(slot, historyContent);
        if (id) {
          markTaken(id);
          ws.send(JSON.stringify({ type: "send_ack", id, slot }));
        } else {
          console.warn(`[ai-chat] send for slot ${slot} without an id: the page cannot know it arrived`);
        }

        // Expand @file references
        if (typeof content === "string") {
          content = expandFileReferences(content);
        } else if (Array.isArray(content)) {
          content = content.map(block => {
            if (block.type === "text" && block.text) {
              return { ...block, text: expandFileReferences(block.text) };
            }
            return block;
          });
        }

        const ai = aiAvailability();
        if (msg.from === "phone" && ai.phoneReplies) {
          content = withPhoneNote(content, { voice: ai.tts });
          console.log(`[ai-chat] send for slot ${slot}: from a phone, short reply asked${ai.tts ? ", voice note offered" : ""}`);
        }

        if (msg.compactFirst) { await compactThenSend(slot, content); break; }
        if (!isQueryActive(slot)) await startAgent(slot);
        await sendMessage(slot, content);
        break;
      }

      // A clicked option in an ask-user block. Answers the blocked
      // AskUserQuestion tool call via the control protocol when it's still
      // pending; otherwise (turn ended, agent restarted, replayed history) the
      // choice is delivered as a normal message so a click is never lost.
      case "answer_question": {
        const slot = msg.slot ?? 0;
        if (!requireSlot(slot, "answer_question", { content: msg.display })) break;
        const display = typeof msg.display === "string" && msg.display.trim() ? msg.display : "(answered)";
        addUserMessage(slot, display);
        if (!answerQuestion(slot, msg.requestId, msg.answers || {})) {
          console.log(`[ai-chat] answer_question for slot ${slot} fell back to a normal send (request ${msg.requestId} not pending)`);
          if (!isQueryActive(slot)) await startAgent(slot);
          await sendMessage(slot, display);
        }
        break;
      }

      case "mark_unread": {
        if (setSlotUnread(msg.slot, msg.unread !== false)) broadcast(buildStatus());
        else console.warn(`[ai-chat] mark_unread ignored: unknown slot ${msg.slot}`);
        break;
      }

      case "touch_slot": {
        const slot = msg.slot ?? 0;
        // markSlotUsed refuses unknown slots — a touch is a view action (tab
        // switch) and must never create one (SHE-78: switching to a tab another
        // device just closed resurrected it). The guard also keeps getHistory's
        // ensureSlot side effect from firing on a ghost id.
        const wasUnread = isSlotUnread(slot);
        if (!markSlotUsed(slot)) break;
        // Reading a tab on one device clears its unread mark on the others.
        if (wasUnread) broadcast(buildStatus());
        // A client that just materialized a slot mid-connection (opened on
        // another device / by an agent) missed the history streamed at connect.
        // Reply to just this client so its background tab shows the full thread.
        if (msg.wantHistory) {
          ws.send(JSON.stringify(forPage({ type: "history", messages: getHistory(slot), slot })));
        }
        break;
      }

      case "interrupt": {
        const iSlot = msg.slot ?? 0;
        // hasSlot first: isQueryActive's ensureSlot would CREATE a ghost slot
        // when a stale client interrupts a tab that was closed elsewhere.
        if (hasSlot(iSlot) && isQueryActive(iSlot)) {
          interruptAgent(iSlot);
        } else {
          // No agent running — force-clear generating state on frontend
          broadcast({ type: "turn_done", slot: iSlot });
        }
        break;
      }

      case "delegate_task": {
        try {
          const result = await delegationBroker.delegateTask(msg.task || {});
          if (result.slot_id !== undefined && result.slot_id !== null) {
            ws._brokerSlots.add(result.slot_id);
          }
          ws.send(JSON.stringify({ type: "task_status", ...result }));
        } catch (err) {
          ws.send(JSON.stringify({ type: "error", message: err.message || "Failed to delegate task" }));
        }
        break;
      }

      case "list_tasks": {
        const ownerType = msg.ownerType || "ma";
        ws.send(JSON.stringify({ type: "tasks_list", tasks: delegationBroker.listTasks(ownerType) }));
        break;
      }

      case "interrupt_task": {
        try {
          const result = delegationBroker.interruptTask(msg.taskId);
          ws.send(JSON.stringify({ type: "task_status", ...result }));
        } catch (err) {
          ws.send(JSON.stringify({ type: "error", message: err.message || "Failed to interrupt task" }));
        }
        break;
      }

      case "list_worker_status": {
        const ownerType = msg.ownerType || "ma";
        ws.send(JSON.stringify({ type: "worker_status_list", workers: delegationBroker.listWorkerStatus(ownerType) }));
        break;
      }

      case "new_session": {
        const nsSlot = msg.slot ?? 0;
        if (!requireSlot(nsSlot, "new_session")) break;
        resetSlot(nsSlot);
        broadcast(buildStatus());
        break;
      }

      case "set_model": {
        if (msg.model) {
          const slot = msg.slot ?? 0;
          if (!requireSlot(slot, "set_model")) break;
          const prevModel = getSlotModel(slot);
          // switchSlotModel decides what happens to the conversation:
          //  - same-family switch → keeps the session (SHE-14)
          //  - cross-family switch with a live session → portable handoff
          //    (translates the conversation into the target CLI's native format)
          //  - fresh slot → plain config change
          // On a handoff error it returns { error } WITHOUT changing the model,
          // and the source session stays intact (no silent fallback).
          const result = await switchSlotModel(slot, msg.model);
          if (result.error) {
            ws.send(JSON.stringify({ type: "error", slot, message: result.error }));
            // Revert the dropdown to the model that is actually still active.
            broadcast({ type: "model_changed", model: prevModel, slot, reset: false });
            break;
          }
          saveModel(msg.model);
          broadcast({ type: "model_changed", model: msg.model, slot, reset: result.reset, handoff: result.handoff || null });
        }
        break;
      }

      case "set_cwd": {
        if (msg.cwd) {
          const slot = msg.slot ?? 0;
          if (!requireSlot(slot, "set_cwd")) break;
          const abs = resolve(msg.cwd);
          if (abs !== HOME && !abs.startsWith(HOME + "/")) {
            ws.send(JSON.stringify({ type: "error", slot, message: "Directory must be under home" }));
            break;
          }
          // Locked cockpit: refuse (don't silently clamp) a switch outside the
          // lock so the client gets a clear error instead of a surprise cwd.
          if (WORKSPACE_LOCK && clampToWorkspaceLock(abs) !== abs) {
            ws.send(JSON.stringify({ type: "error", slot, message: `This workspace is locked to ${WORKSPACE_LOCK} — can't switch outside it` }));
            break;
          }
          if (!existsSync(abs)) {
            ws.send(JSON.stringify({ type: "error", slot, message: "Directory not found" }));
            break;
          }
          setCwd(slot, abs);
          ensureProject(abs);
          resetSlot(slot);
          broadcast({ type: "cwd_changed", cwd: abs, slot });
        }
        break;
      }

      // --- Projects column (SHE-168) ---
      // The page reports which controls were used (names only): SHE-204.
      case "ui_use": {
        recordUse(msg.screen, msg.counts);
        break;
      }

      // The owner takes the browser, or hands it back (the live view's button).
      case "browser_control": {
        if (!browserGate) break;
        if (msg.take === true) browserGate.takeControl();
        else await handBrowserBack();
        break;
      }

      case "rename_project": {
        if (renameProject(msg.path, msg.name)) broadcast(buildStatus());
        break;
      }

      case "remove_project": {
        if (removeProject(msg.path)) broadcast(buildStatus());
        break;
      }

      case "reorder_projects": {
        if (!Array.isArray(msg.paths)) break;
        reorderProjects(msg.paths);
        broadcast(buildStatus());
        break;
      }

      // Bring a project onto the list three ways: a new empty folder, a folder
      // that already exists, or a GitHub repository. The reply carries the
      // client's nonce so the dialog that asked can continue (or show why not).
      case "add_project": {
        let result;
        if (msg.how === "new") result = createProject(msg.name);
        else if (msg.how === "open") result = openProject(msg.path);
        else if (msg.how === "clone") result = await cloneProject(msg.repo);
        else result = { error: `Unknown way to add a project: ${msg.how}` };
        ws.send(JSON.stringify({ type: "project_added", nonce: msg.nonce ?? null, ...result }));
        if (!result.error) broadcast(buildStatus());
        break;
      }

      // Move a chat into a project and keep its history. With `moveIn`, the
      // agent is then asked to bring its files and write the project's notes.
      case "move_slot": {
        const slot = msg.slot;
        if (!requireSlot(slot, "move_slot")) break;
        const abs = resolve(String(msg.cwd || ""));
        if (abs !== HOME && !abs.startsWith(HOME + "/")) {
          ws.send(JSON.stringify({ type: "error", kind: "move", slot, message: "Directory must be under home" }));
          break;
        }
        if (WORKSPACE_LOCK && clampToWorkspaceLock(abs) !== abs) {
          ws.send(JSON.stringify({ type: "error", kind: "move", slot, message: `This workspace is locked to ${WORKSPACE_LOCK}` }));
          break;
        }
        if (!existsSync(abs)) {
          ws.send(JSON.stringify({ type: "error", kind: "move", slot, message: "Directory not found" }));
          break;
        }
        const moved = await moveSlot(slot, abs);
        if (moved.error) {
          ws.send(JSON.stringify({ type: "error", kind: "move", slot, message: moved.error }));
          break;
        }
        ensureProject(abs);
        if (moved.fromSessionId) recordSessionMove({ sessionId: moved.fromSessionId, fromCwd: moved.fromCwd, toCwd: moved.cwd });
        const project = projectFor(abs);
        const askMoveIn = msg.moveIn === true && !!moved.sessionId && !!project;
        const prompt = askMoveIn ? moveInPrompt({ project, createRepo: msg.createRepo === true }) : null;
        if (prompt) addUserMessage(slot, prompt);
        broadcast({ type: "slot_moved", slot, cwd: moved.cwd, sessionId: moved.sessionId });
        broadcast({ type: "history", messages: getHistory(slot), slot });
        broadcast(buildStatus());
        console.log(`[ai-chat] Moved tab ${slot}: ${moved.fromCwd} -> ${moved.cwd}${askMoveIn ? " (agent asked to move in)" : ""}`);
        if (askMoveIn) {
          if (!isQueryActive(slot)) await startAgent(slot);
          await sendMessage(slot, prompt);
          broadcast(buildStatus());
        }
        break;
      }

      case "list_workspaces": {
        ws.send(JSON.stringify({ type: "workspaces_list", workspaces: listWorkspaces() }));
        break;
      }

      case "list_sessions": {
        ws.send(JSON.stringify({
          type: "sessions_list",
          sessions: listSessions().map(sessionListRecord),
        }));
        break;
      }

      // Content/path search across ALL sessions on disk (SHE-82) — the browser
      // only holds the newest 50, so a term in an older conversation, or the
      // folder it ran in (e.g. ~/avsv), is only findable server-side. The scan
      // runs off-loop in a grep subprocess (round-7 P1). Latest-query-wins: a
      // new keystroke aborts this connection's in-flight scan so a burst never
      // stacks overlapping full-corpus scans. Echo the query so the client can
      // also drop any stale response.
      case "search_sessions": {
        ws._searchAbort?.abort();
        const ac = new AbortController();
        ws._searchAbort = ac;
        const query = String(msg.query || "");
        const results = await searchSessions(query, { signal: ac.signal });
        // Superseded mid-flight (or aborted): stay silent — the newer search
        // owns the answer now; sending stale results would clobber it.
        if (ws._searchAbort !== ac || ac.signal.aborted) break;
        ws.send(JSON.stringify({
          type: "sessions_search_result",
          query,
          sessions: results.map(sessionListRecord),
        }));
        break;
      }

      case "resume_session": {
        const slot = msg.slot ?? 0;
        if (!msg.sessionId) break;
        if (!requireSlot(slot, "resume_session")) break;
        const result = resumeSession(slot, msg.sessionId);
        if (result.error) {
          ws.send(JSON.stringify({ type: "error", slot, message: result.error }));
          break;
        }
        if (result.cwd) {
          broadcast({ type: "cwd_changed", cwd: result.cwd, slot });
        }
        if (result.model) {
          broadcast({ type: "model_changed", model: result.model, slot });
        }
        broadcast({ type: "session_event", slot, event: "resumed", sessionId: msg.sessionId });
        broadcast({ type: "history", messages: getHistory(slot), slot });
        broadcast(buildStatus());
        break;
      }

      case "compact": {
        const slot = msg.slot ?? 0;
        if (!requireSlot(slot, "compact")) break;
        const result = await compactSlot(slot);
        if (result.error) {
          ws.send(JSON.stringify({ type: "error", slot, message: result.error }));
        }
        break;
      }

      case "rewind": {
        const slot = msg.slot ?? 0;
        if (!requireSlot(slot, "rewind")) break;
        const count = Math.max(1, parseInt(msg.count) || 1);
        const result = rewindSlot(slot, count);
        if (result.error) {
          ws.send(JSON.stringify({ type: "error", slot, message: result.error }));
          break;
        }
        broadcast({ type: "session_event", slot, event: "rewound", userText: result.userText });
        broadcast({ type: "history", messages: getHistory(slot), slot });
        broadcast(buildStatus());
        break;
      }

      // --- Tab management ---
      case "create_tab": {
        const hint = msg.slot;
        // A non-fresh create only makes sense for an EXISTING slot (the legacy
        // touch semantics); for an unknown id it is a stale client replaying
        // tabs closed elsewhere — refuse and re-sync (SHE-78).
        if (msg.fresh !== true) {
          if (hint === undefined || hint === null) break;
          if (!clientCreateSlot(hint, undefined, false)) {
            broadcast(buildStatus());
            break;
          }
          broadcast(buildStatus());
          break;
        }
        // Fresh create: the SERVER allocates the canonical id (SHE-52). The
        // client's id is only a hint — two browsers holding the same snapshot
        // compute the same next id, and honoring both raced creates verbatim
        // merged two users' tabs into one conversation. A missing hint is the
        // draft-recovery path: the reconciled tab gets a brand-new identity
        // instead of resurrecting the closed slot's. The targeted ack lets the
        // requesting client rename its optimistic local tab.
        const config = {};
        if (msg.model) {
          const permitted = modelPermitted(msg.model);
          if (!permitted.ok) {
            ws.send(JSON.stringify({ type: "error", slot: hint ?? null, message: permitted.reason }));
            break;
          }
          config.model = msg.model;
        }
        if (msg.cwd) { config.cwd = msg.cwd; ensureProject(resolve(msg.cwd)); }
        if (msg.private === true) config.private = true;
        const allocated = allocateSlotId(hint, (id) => delegationBroker.isBrokerSlot(id));
        createSlot(allocated, config);
        ws.send(JSON.stringify({ type: "tab_created", nonce: msg.nonce ?? null, requested: hint ?? null, slot: allocated }));
        // Broadcast so every other device materializes the new tab NOW —
        // not on the next unrelated status event.
        broadcast(buildStatus());
        console.log(`[ai-chat] Created tab ${allocated}${hint !== allocated ? ` (hint ${hint} taken)` : ""}`);
        break;
      }

      case "reorder_tabs": {
        // Drag-reordered tab strip (SHE-75). Persist the new order server-side
        // (survives reload/restart) and broadcast so other devices re-lay their
        // strip to match. `order` is the full slot-id list top-to-bottom.
        if (!Array.isArray(msg.order)) break;
        reorderSlots(msg.order);
        broadcast(buildStatus());
        console.log(`[ai-chat] Reordered tabs -> ${msg.order.join(",")}`);
        break;
      }

      case "rename_slot": {
        // Custom tab title. Persist server-side (so it survives reload/restart)
        // and broadcast so other connected devices update their tab strip live.
        const slot = msg.slot;
        if (slot === undefined || slot === null) break;
        if (renameSlot(slot, msg.title)) {
          const title = (msg.title || "").trim().slice(0, 40) || null;
          broadcast({ type: "slot_renamed", slot, title });
          console.log(`[ai-chat] Renamed tab ${slot} -> ${title ?? "(auto)"}`);
        }
        break;
      }

      case "fork_slot": {
        // Branch the source slot's conversation into a brand-new slot. The
        // frontend allocates the new slot id (same as create_tab). An optional
        // model forks-and-switches agent in one step. On error nothing is
        // created and the source is untouched (no silent fallback).
        const sourceSlot = msg.slot ?? 0;
        if (!requireSlot(sourceSlot, "fork_slot")) break;
        // The client's newSlot is a hint; the server allocates the canonical
        // id (same rule as create_tab — two devices forking simultaneously
        // must land on distinct slots). The nonce lets the requesting client
        // rename its optimistic local tab.
        const newSlot = allocateSlotId(msg.newSlot, (id) => delegationBroker.isBrokerSlot(id));
        const result = await forkSlot(sourceSlot, newSlot, msg.model || null);
        if (result.error) {
          ws.send(JSON.stringify({ type: "error", slot: sourceSlot, message: result.error }));
          break;
        }
        broadcast({
          type: "slot_forked", sourceSlot, slot: newSlot, nonce: msg.nonce ?? null,
          requested: msg.newSlot ?? null,
          sessionId: result.sessionId, model: result.model, cwd: result.cwd, fork: result.fork,
        });
        broadcast({ type: "history", messages: result.history, slot: newSlot });
        console.log(`[ai-chat] Forked tab ${sourceSlot} → ${newSlot}`);
        break;
      }

      case "merge_slot": {
        // Merge tab `slot` into tab `into` (SHE-128): `into` gets the whole
        // conversation of `slot` and continues its work; `slot` closes unless
        // the owner kept it (SHE-240). On error both tabs are untouched.
        const source = msg.slot;
        const target = msg.into;
        if (!requireSlot(source, "merge_slot") || !requireSlot(target, "merge_slot")) break;
        if (delegationBroker.isBrokerSlot(source) || delegationBroker.isBrokerSlot(target)) {
          ws.send(JSON.stringify({ type: "error", slot: source, message: "Delegated-task tabs can't be merged." }));
          break;
        }
        const result = await mergeSlot(source, target, { keep: msg.keep === true });
        if (result.error) {
          ws.send(JSON.stringify({ type: "error", slot: msg.replySlot ?? source, message: result.error }));
          break;
        }
        // A kept source (SHE-240) stays open; the client that asked follows to
        // the target either way.
        if (!result.kept) broadcast({ type: "tab_closed", slot: source, mergedInto: target });
        ws.send(JSON.stringify({ type: "slot_merged", slot: source, into: target, kept: result.kept }));
        console.log(`[ai-chat] Merged tab ${source} into ${target}${result.kept ? " (kept open)" : ""}`);
        break;
      }

      case "close_tab": {
        const slot = msg.slot;
        // Any tab is closable, INCLUDING slot 0, as long as one user-visible
        // slot survives. The old `slot !== 0` guard silently dropped a close of
        // slot 0: the client removed the tab locally but the server kept the
        // slot and re-materialized it on the next status broadcast — "I closed
        // it several times and it keeps coming back" (SHE-50). "Slot 0 always
        // exists" is only a cold-start default, not a runtime invariant.
        const userSlots = listSlots().filter((s) => !delegationBroker.isBrokerSlot(s.id));
        if (slot === undefined || slot === null) {
          console.warn(`[ai-chat] close_tab ignored: no slot id in payload`);
        } else if (userSlots.length <= 1) {
          // Backstop for a client/server count desync: never leave zero tabs.
          // Log it and re-broadcast status so the client that optimistically
          // dropped the tab re-materializes it, rather than silently diverging.
          console.warn(`[ai-chat] close_tab ${slot} refused: it is the last user slot`);
          broadcast(buildStatus());
        } else {
          deleteSlot(slot);
          broadcast({ type: "tab_closed", slot });
          console.log(`[ai-chat] Closed tab ${slot}`);
        }
        break;
      }

      case "destroy_tab": {
        // A private chat, and everything saved of it (SHE-244).
        const slot = msg.slot;
        destroyPrivateTab(slot).then((result) => {
          if (result.error) { ws.send(JSON.stringify({ type: "error", slot, message: result.error })); return; }
          if (result.failed.length) {
            ws.send(JSON.stringify({ type: "error", slot: null, message:
              `The private chat is closed, but ${result.failed.length} of its files could not be deleted. The cockpit's log names them.` }));
          }
        });
        break;
      }

      // --- Console mode toggle ---
      case "toggle_console": {
        const slot = msg.slot ?? 0;
        if (!requireSlot(slot, "toggle_console")) break;
        if (msg.enable) {
          const sessionId = getSessionId(slot);
          if (!sessionId) {
            ws.send(JSON.stringify({ type: "error", slot, message: "Start a conversation first, then switch to console mode." }));
            break;
          }
          const model = getSlotModel(slot);
          const cwd = getCwd(slot);
          stopAgent(slot);
          const ok = TerminalBridge.spawn_(stopAllAgents, { sessionId, model, cwd });
          if (ok) {
            broadcast({ type: "console_mode", enabled: true, slot, sessionId });
          } else {
            ws.send(JSON.stringify({ type: "error", slot, message: "Terminal mode not available (node-pty not installed)" }));
          }
        } else {
          TerminalBridge.kill();
          // Refresh SessionManager state from disk — PTY turns are not in memory
          const freshMessages = refreshSlotFromDisk(slot);
          broadcast({ type: "console_mode", enabled: false, slot });
          broadcast({ type: "history", messages: freshMessages || getHistory(slot), slot });
          broadcast(buildStatus());
        }
        break;
      }

      // --- Files ---
      case "list_files": {
        const slot = msg.slot ?? 0;
        const cwd = getCwd(slot);
        ws.send(JSON.stringify({ type: "files_list", files: listFiles(cwd), cwd }));
        break;
      }
    }
  });

  ws.on("close", () => {
    browserSockets.delete(ws);
    console.log(`[ai-chat] Browser disconnected (${browserSockets.size} remaining)`);
  });
});

// --- Terminal WebSocket (unchanged) ---

terminalWSS.on("connection", (ws) => {
  maskSocket(ws); // SHE-147: the managed terminal shows secrets masked too
  console.log("[ai-chat] Terminal client connected");
  TerminalBridge.addSocket(ws);

  if (!TerminalBridge.isRunning()) {
    // If console mode already requested a spawn via toggle_console, the PTY
    // may not be up yet. Wait briefly for it, otherwise spawn a standalone one.
    let waited = 0;
    const waitForPty = () => {
      if (TerminalBridge.isRunning()) return; // spawned by toggle_console
      if (waited++ < 10) { setTimeout(waitForPty, 100); return; }
      // No PTY after 1s — spawn a standalone terminal (legacy path)
      const ok = TerminalBridge.spawn_(stopAllAgents);
      if (!ok) {
        ws.send(JSON.stringify({ type: "terminal_error", error: "Terminal mode not available (node-pty not installed)" }));
      }
    };
    waitForPty();
  }

  ws.on("message", (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); }
    catch (e) { console.warn(`[ws] Dropping unparseable frame (${e.message}): ${data.toString().slice(0, 120)}`); return; }
    TerminalBridge.handleMessage(ws, msg);
  });
});

// --- Graceful Shutdown ---

function shutdown() {
  beginShutdown();
  clearInterval(heartbeatInterval);
  // A tab created/closed inside the 300 ms save debounce must survive the
  // restart — flush before exiting so clients never need to resurrect tabs.
  flushTabs();
  releaseState(TABS_FILE);
  stopAllAgents();
  TerminalBridge.kill();
  server.close();
  // A backup browser bills while it runs: stop them, but never wait long.
  Promise.race([browserBackups.offAll(), new Promise((r) => setTimeout(r, 5000))])
    .finally(() => process.exit(0));
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

// --- Private chats (SHE-244) ---
/** Destroy one private chat; a fresh chat takes its place if it was the last. */
async function destroyPrivateTab(slot) {
  const result = await destroyPrivateSlot(slot).catch((err) => {
    console.error(`[ai-chat] Destroying private chat ${slot} FAILED: ${err.stack || err.message}`);
    return { error: `Couldn't destroy the chat: ${err.message}` };
  });
  if (result.error) return result;
  broadcast({ type: "tab_closed", slot, destroyed: true });
  if (!listSlots().some((s) => !delegationBroker.isBrokerSlot(s.id))) createSlot(allocateSlotId(0), {});
  broadcast(buildStatus());
  return result;
}

const PRIVATE_SWEEP_MS = 10 * 60 * 1000;
setInterval(() => {
  for (const slot of idlePrivateSlots()) {
    console.log(`[ai-chat] Private chat ${slot} unused for a day: destroying it`);
    destroyPrivateTab(slot);
  }
}, PRIVATE_SWEEP_MS).unref();

// --- Heartbeat: detect dead browser connections ---
const heartbeatInterval = setInterval(() => {
  const now = Date.now();
  for (const ws of browserSockets) {
    if (now - ws._lastPong > HEARTBEAT_TIMEOUT_MS) {
      console.log("[ai-chat] Heartbeat timeout — terminating dead socket");
      browserSockets.delete(ws);
      ws.terminate();
      continue;
    }
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: "ping" }));
  }
}, HEARTBEAT_INTERVAL_MS);

// --- Start ---
// No boot-time dotfile writes: creating/patching ~/.claude.json here would
// violate the additive-layer rule (docs/FOOTPRINT.md). The onboarding flag is
// only set inside the user-initiated OAuth login (session.mjs), where writing
// the user's Claude credentials is the requested outcome.
server.listen(PORT, HOST, () => {
  console.log(`[ai-chat] Listening on ${HOST}:${PORT}`);
  console.log(`[ai-chat] API key: ${!!loadApiKey()}, OAuth: ${hasOAuthCredentials()}`);
});
