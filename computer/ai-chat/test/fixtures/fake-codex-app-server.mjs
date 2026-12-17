#!/usr/bin/env node
/**
 * A stand-in for `codex app-server --stdio`, for tests that drive CodexAgent's
 * real spawn/close path without quota or network.
 *
 * Speaks the slice of the protocol the cockpit uses: initialize,
 * thread/start|resume, turn/start, turn/steer, thread/compact/start, thread/delete. Each turn answers its input as
 * "reply to <text>" and completes after FAKE_CODEX_TURN_MS; a steered input
 * is read by the running turn ("steered: <text>"). The process exits when its
 * stdin closes, like the real one.
 *
 *   FAKE_CODEX_LOG           append one JSON line per argv and per request
 *   FAKE_CODEX_TURN_MS       how long a turn runs before completing (default 0)
 *   FAKE_CODEX_REFUSE_STEER  answer turn/steer with an error (turn already over)
 *   FAKE_CODEX_THREAD        thread id handed out (default "thread-fake")
 *   FAKE_CODEX_SUBAGENT      the turn first starts a sub-agent: its own thread
 *                            runs a whole turn ("sub-agent report"), on this
 *                            same connection as Codex 0.177 does (SHE-245); the
 *                            main turn answers only when it finishes
 */
import { appendFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const LOG = process.env.FAKE_CODEX_LOG;
const TURN_MS = Number(process.env.FAKE_CODEX_TURN_MS || 0);
const THREAD = process.env.FAKE_CODEX_THREAD || "thread-fake";
const log = (record) => { if (LOG) appendFileSync(LOG, `${JSON.stringify(record)}\n`); };
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => send({ method, params });

log({ argv: process.argv.slice(2) });

let turnSeq = 0;
let experimentalApi = false;
let turn = null;   // { id, timer }
const textOf = (input) => input.filter((i) => i.type === "text").map((i) => i.text).join("");

function reply(text, threadId = THREAD, turnId = turn.id) {
  const id = `msg-${Math.random().toString(36).slice(2)}`;
  notify("item/started", { threadId, turnId, item: { type: "agentMessage", id, text: "" } });
  notify("item/agentMessage/delta", { threadId, turnId, itemId: id, delta: text });
  notify("item/completed", { threadId, turnId, item: { type: "agentMessage", id, text } });
}

/** A sub-agent's whole turn, as Codex streams it to its parent's client. */
function subAgentTurn() {
  const threadId = `${THREAD}-sub`, turnId = "sub-turn-1";
  // The parent's spawn call (a collabAgentToolCall item on its own thread).
  const spawn = { type: "collabAgentToolCall", id: "spawn-1", tool: "spawnAgent", senderThreadId: THREAD,
    receiverThreadIds: [], prompt: "Check the restaurant flow.\nThen report back.", agentsStates: {}, status: "inProgress" };
  notify("item/started", { threadId: THREAD, turnId: turn.id, item: spawn });
  notify("item/completed", { threadId: THREAD, turnId: turn.id, item: { ...spawn, receiverThreadIds: [threadId], status: "completed" } });
  notify("thread/started", { thread: { id: threadId } });
  notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress" } });
  notify("item/started", { threadId, turnId, item: { type: "commandExecution", id: "sub-cmd", command: "ls" } });
  notify("item/completed", { threadId, turnId, item: { type: "commandExecution", id: "sub-cmd", command: "ls", aggregatedOutput: "", exitCode: 0 } });
  reply("sub-agent report", threadId, turnId);
  notify("thread/tokenUsage/updated", { threadId, turnId, tokenUsage: { last: { totalTokens: 99 }, modelContextWindow: 258400 } });
  notify("turn/completed", { threadId, turn: { id: turnId, status: "completed", error: null, items: [] } });
}

function finishTurn() {
  const { id } = turn;
  notify("thread/tokenUsage/updated", { threadId: THREAD, turnId: id, tokenUsage: { last: { totalTokens: 1234 }, modelContextWindow: 258400 } });
  notify("turn/completed", { threadId: THREAD, turn: { id, status: "completed", error: null, items: [] } });
  turn = null;
}

function handle({ id, method, params }) {
  log({ method, params });
  switch (method) {
    case "initialize":
      experimentalApi = !!params.capabilities?.experimentalApi;
      return send({ id, result: { userAgent: "fake" } });
    case "thread/resume":
      // As Codex 0.150-0.158 answer (seen live on 0.150.0, 2026-10-25).
      if (params.excludeTurns && !experimentalApi) {
        return send({ id, error: { code: -32600, message: "thread/resume.excludeTurns requires experimentalApi capability" } });
      }
      return send({ id, result: { thread: { id: THREAD } } });
    case "thread/start": return send({ id, result: { thread: { id: THREAD } } });
    case "turn/start": {
      turn = { id: `turn-${++turnSeq}` };
      send({ id, result: { turn: { id: turn.id, status: "inProgress" } } });
      notify("turn/started", { threadId: THREAD, turn: { id: turn.id, status: "inProgress" } });
      notify("item/started", { threadId: THREAD, turnId: turn.id, item: { type: "userMessage", id: "u0", clientId: null, content: params.input } });
      const answer = `reply to ${textOf(params.input)}`;
      if (process.env.FAKE_CODEX_SUBAGENT) {
        subAgentTurn();
        turn.timer = setTimeout(() => { if (turn) { reply(answer); finishTurn(); } }, TURN_MS);
        return;
      }
      reply(answer);
      turn.timer = setTimeout(finishTurn, TURN_MS);
      return;
    }
    case "thread/compact/start": {
      // As Codex 0.177.3 answers (seen live 2026-12-13): an empty result, then
      // a turn holding one contextCompaction item and no model output.
      turn = { id: `turn-${++turnSeq}` };
      send({ id, result: {} });
      notify("turn/started", { threadId: THREAD, turn: { id: turn.id, status: "inProgress" } });
      notify("item/started", { threadId: THREAD, turnId: turn.id, item: { type: "contextCompaction", id: "cc0" } });
      notify("item/completed", { threadId: THREAD, turnId: turn.id, item: { type: "contextCompaction", id: "cc0" } });
      turn.timer = setTimeout(finishTurn, TURN_MS);
      return;
    }
    case "turn/steer": {
      if (process.env.FAKE_CODEX_REFUSE_STEER || !turn || params.expectedTurnId !== turn.id) {
        return send({ id, error: { code: -32600, message: "no active turn to steer" } });
      }
      send({ id, result: { turnId: turn.id } });
      notify("item/started", { threadId: THREAD, turnId: turn.id, item: { type: "userMessage", id: "u1", clientId: params.clientUserMessageId, content: params.input } });
      reply(`steered: ${textOf(params.input)}`);
      return;
    }
    case "thread/delete": {
      // Like Codex: the thread's rollout goes (SHE-244).
      const root = join(process.env.CODEX_HOME || join(process.env.HOME, ".codex"), "sessions");
      const walk = (dir) => { for (const e of (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [])) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p); else if (e.name.endsWith(`${params.threadId}.jsonl`)) rmSync(p);
      } };
      walk(root);
      return send({ id, result: {} });
    }
    default:
      if (id != null) send({ id, error: { code: -32601, message: `fake app-server: ${method} not implemented` } });
  }
}

let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
