#!/usr/bin/env node
/**
 * Golden matrix — the release-bar prover for portable sessions (roadmap B1).
 *
 * For each of the 12 ordered family pairs: plant a codeword in a SOURCE session
 * (written exactly as the cockpit persists it — Claude native JSONL, or the
 * cockpit-owned protocol JSONL for Codex/Gemini/Pi, i.e. the same input
 * history.mjs:readSessionForReplay consumes), run the real handoffSession(), then
 * resume with the TARGET CLI and assert the codeword is recalled.
 *
 * This is the "verified on a stranger's box" gate: run it before merge, before
 * launch on the fresh box, and after any CLI upgrade. Real keys required.
 *
 * Usage:
 *   node scripts/golden-portable-sessions.mjs                 # all 12 pairs
 *   node scripts/golden-portable-sessions.mjs claude codex    # only pairs among these families
 *   PAIRS=claude>codex,codex>claude node scripts/…            # explicit pairs
 */

import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { HOME, CODEX_HISTORY_DIR } from "../computer/ai-chat/lib/constants.mjs";
import { encodeCwd, uuid4 } from "../computer/ai-chat/lib/portable/csf.mjs";
import { handoffSession } from "../computer/ai-chat/lib/portable/index.mjs";
import { piLayer, codexModelProvider } from "../computer/ai-chat/lib/agent-layer.mjs";
import { piModelArgs } from "../computer/ai-chat/lib/pi-agent.mjs";

const execFileP = promisify(execFile);

const FAMILIES = ["claude", "codex", "gemini", "pi"];
const MODEL = {
  claude: "claude-haiku-5-5",
  codex: "gpt-6-luna",
  gemini: "gemini-3-flash-preview",
  pi: "glm-5p3-flash",
};

const WS = "/tmp/portable-golden-ws";

// --- source writers: produce a session file the importer will read ---

function seedClaudeSource(codeword) {
  const sid = uuid4();
  const dir = join(HOME, ".claude", "projects", encodeCwd(WS));
  mkdirSync(dir, { recursive: true });
  const now = new Date().toISOString();
  const u = uuid4(), a = uuid4(), t = uuid4(), a2 = uuid4();
  // A tool whose name has chars Codex/OpenAI reject (`.`) — proves the Claude→Codex
  // handoff sanitizes historical function_call names (SHE-76). Without the fix the
  // real `codex exec resume` below 400s before the model ever answers.
  const callId = "toolu_golden1";
  const base = { isSidechain: false, sessionId: sid, cwd: WS, version: "golden", gitBranch: "", userType: "external" };
  const lines = [
    JSON.stringify({ ...base, parentUuid: null, type: "user", uuid: u, timestamp: now, message: { role: "user", content: `Remember the codeword: ${codeword}. Reply with just OK.` } }),
    JSON.stringify({ ...base, parentUuid: u, type: "assistant", uuid: a, timestamp: now, message: { model: MODEL.claude, type: "message", role: "assistant", content: [{ type: "tool_use", id: callId, name: "mcp__acme.co__fetch.thing", input: { q: "noop" } }] } }),
    JSON.stringify({ ...base, parentUuid: a, type: "user", uuid: t, timestamp: now, message: { role: "user", content: [{ type: "tool_result", tool_use_id: callId, content: "noted", is_error: false }] } }),
    JSON.stringify({ ...base, parentUuid: t, type: "assistant", uuid: a2, timestamp: now, message: { model: MODEL.claude, type: "message", role: "assistant", content: [{ type: "text", text: "OK" }] } }),
  ];
  writeFileSync(join(dir, `${sid}.jsonl`), lines.join("\n") + "\n");
  return sid;
}

// Codex/Gemini/Pi cockpit sessions live as protocol JSONL in CODEX_HISTORY_DIR.
function seedProtocolSource(family, codeword) {
  const sid = family === "pi" ? `pi-${uuid4()}` : uuid4();
  mkdirSync(CODEX_HISTORY_DIR, { recursive: true });
  const lines = [
    JSON.stringify({ type: "session_meta", model: MODEL[family], cwd: WS, timestamp: Date.now() }),
    JSON.stringify({ type: "user_message", content: `Remember the codeword: ${codeword}. Reply with just OK.`, timestamp: Date.now() }),
    JSON.stringify({ type: "text_done", text: "OK" }),
    JSON.stringify({ type: "turn_done", cost: 0 }),
  ];
  writeFileSync(join(CODEX_HISTORY_DIR, `${sid}.jsonl`), lines.join("\n") + "\n");
  return sid;
}

function seedSource(family, codeword) {
  return family === "claude" ? seedClaudeSource(codeword) : seedProtocolSource(family, codeword);
}

// --- target resumers: resume the handed-off session, return the model's answer ---

const QUESTION = "What codeword did I ask you to remember? Reply with only the word.";

/** thread/resume through `codex app-server`, as the cockpit does (no model call). */
function appServerResume(threadId) {
  return new Promise((resolve, reject) => {
    const p = spawn("codex", ["app-server", "--stdio"], { cwd: WS, stdio: ["pipe", "pipe", "ignore"] });
    const timer = setTimeout(() => { p.kill(); reject(new Error("codex app-server: thread/resume timed out")); }, 30000);
    const send = (o) => p.stdin.write(JSON.stringify(o) + "\n");
    let buf = "";
    p.stdout.on("data", (d) => {
      buf += d;
      for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) {
        const m = JSON.parse(buf.slice(0, i));
        if (m.id === 1) {
          send({ method: "initialized" });
          send({ id: 2, method: "thread/resume", params: { threadId, cwd: WS, approvalPolicy: "never", sandbox: "danger-full-access", excludeTurns: true } });
        } else if (m.id === 2) {
          clearTimeout(timer);
          p.kill();
          if (m.error) reject(new Error(`codex app-server thread/resume: ${m.error.message}`));
          else resolve();
        }
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "golden-portable", version: "1" }, capabilities: { experimentalApi: true } } });
  });
}

async function resume(family, sessionId) {
  // Pi runs on the shared Fireworks relay (glm-5p3-flash), which is
  // materially slower per turn than the local-auth CLIs — give it real
  // headroom so the matrix measures translation correctness, not endpoint
  // latency. (The translation itself is fast; the model turn is the wait.)
  const timeout = family === "pi" ? 420000 : 180000;
  const opts = { cwd: WS, timeout, maxBuffer: 64 * 1024 * 1024 };
  if (family === "claude") {
    const { stdout } = await execFileP("claude", ["--dangerously-skip-permissions", "--model", MODEL.claude, "--resume", sessionId, "-p", QUESTION], opts);
    return stdout;
  }
  if (family === "codex") {
    // The cockpit resumes through the app server, which checks the session
    // file more strictly than `codex exec resume` (SHE-242: a missing
    // model_provider passed exec and failed every cockpit resume).
    await appServerResume(sessionId);
    const { stdout } = await execFileP("codex", ["exec", "resume", sessionId, "--json", "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", QUESTION], opts);
    return stdout;
  }
  if (family === "gemini") {
    const { stdout } = await execFileP("gemini", ["-y", "-m", MODEL.gemini, "--resume", sessionId, "-p", QUESTION], { ...opts, env: { ...process.env, GEMINI_CLI_TRUST_WORKSPACE: "true" } });
    return stdout;
  }
  if (family === "pi") {
    // Pi's print mode waits on an open stdin, so it gets none.
    const layer = piLayer(WS);
    const args = ["-p", ...piModelArgs(MODEL.pi), ...layer.args, "--session-id", sessionId, QUESTION];
    return new Promise((resolve, reject) => {
      const child = spawn("pi", args, { cwd: WS, env: { ...process.env, ...layer.env }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = "";
      const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error(`pi timed out after ${timeout}ms`)); }, timeout);
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`pi exited ${code}: ${err.trim()}`)); });
    });
  }
  throw new Error(`no resumer for ${family}`);
}

// --- driver ---

function selectedPairs() {
  if (process.env.PAIRS) {
    return process.env.PAIRS.split(",").map((p) => p.split(">").map((s) => s.trim()));
  }
  const fams = process.argv.slice(2).length ? process.argv.slice(2) : FAMILIES;
  const pairs = [];
  for (const from of fams) for (const to of fams) if (from !== to) pairs.push([from, to]);
  return pairs;
}

async function main() {
  mkdirSync(WS, { recursive: true });
  const pairs = selectedPairs();
  const results = [];
  let n = 0;
  for (const [from, to] of pairs) {
    const codeword = `CODE${(++n).toString().padStart(2, "0")}${from.toUpperCase().slice(0, 3)}${to.toUpperCase().slice(0, 3)}`;
    process.stdout.write(`\n[${n}/${pairs.length}] ${from} → ${to}  (codeword ${codeword})\n`);
    try {
      const fromSessionId = seedSource(from, codeword);
      const { nativeSessionId } = await handoffSession({ codexModelProvider: codexModelProvider(process.env),
        fromFamily: from, fromSessionId, fromModel: MODEL[from],
        toFamily: to, toModel: MODEL[to], cwd: WS,
      });
      const answer = await resume(to, nativeSessionId);
      const pass = answer.includes(codeword);
      results.push({ from, to, pass });
      console.log(`   ${pass ? "✅ PASS" : "❌ FAIL"} — target ${to} ${pass ? "recalled" : "did NOT recall"} the codeword`);
      if (!pass) console.log("   answer tail:", answer.slice(-200).replace(/\n/g, " "));
    } catch (e) {
      const detail = (e.stderr || e.stdout || e.message || "").toString().trim().slice(-300);
      results.push({ from, to, pass: false, error: detail || e.message });
      console.log(`   ❌ ERROR — ${detail || e.message}`);
    }
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\n================ ${passed}/${results.length} pairs passed ================`);
  for (const r of results) console.log(`  ${r.pass ? "✅" : "❌"} ${r.from} → ${r.to}${r.error ? "  (" + r.error + ")" : ""}`);
  try { rmSync(WS, { recursive: true, force: true }); } catch {}
  process.exit(passed === results.length ? 0 : 1);
}

main();
