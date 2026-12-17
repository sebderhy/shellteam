/**
 * private-chat.mjs — chats that leave nothing behind (SHE-244).
 *
 * A private chat runs like any other, with three differences:
 *  - its agent starts with PRIVATE_ENV: `shellteam-memory note` refuses,
 *    Claude Code's auto memory is off, and Codex starts with its memories
 *    off (codex-agent.mjs); the conversation archive hook skips it;
 *  - the memory job and memory search skip every session it ever had
 *    (api/services/memory/reading.py: private_sessions, from the tab file);
 *  - destroying it deletes what every agent saved of it on this box, the
 *    copies a model switch made, and the files pasted into it.
 *
 * It reads memory like any chat: only writing to memory is off.
 *
 * Destroying goes through each agent's own delete where it has one (Codex
 * `thread/delete`, `agy conversations clean`) and removes the files named
 * after the session otherwise. Only paths named by the session id are
 * touched. What a provider keeps on its own servers is out of reach.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { deleteCodexThread } from "./codex-agent.mjs";
import { isSafeSessionId } from "./history.mjs";

const run = promisify(execFile);

export const PRIVATE_ENV = Object.freeze({ SHELLTEAM_PRIVATE: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });

// A private chat is destroyed after this long without use.
export const PRIVATE_IDLE_MS = 24 * 60 * 60 * 1000;

function listDir(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return [];
    throw err;
  }
}

/** Every path under `root` whose name is `name` or starts with `prefix`. */
function findNamed(root, match, depth = 6) {
  const out = [];
  for (const entry of listDir(root)) {
    const path = join(root, entry.name);
    if (match(entry.name)) out.push(path);
    else if (entry.isDirectory() && depth > 0) out.push(...findNamed(path, match, depth - 1));
  }
  return out;
}

/** Where each agent keeps a session, by name: [kind, path] pairs. */
export function sessionPaths(home, id) {
  if (!isSafeSessionId(id)) throw new Error(`unsafe session id ${JSON.stringify(id)}`);
  const claude = join(home, ".claude");
  const shellteam = join(home, ".config", "shellteam");
  const paths = [];
  const add = (kind, list) => { for (const p of list) paths.push([kind, p]); };
  // Claude Code: the transcript, its folder (sub-agents, tool results), and
  // the per-session leftovers it keeps beside it.
  add("claude", findNamed(join(claude, "projects"), (n) => n === `${id}.jsonl` || n === id, 1));
  add("claude", findNamed(join(shellteam, "claude-transcripts"), (n) => n === `${id}.jsonl`, 2));
  for (const dir of ["session-env", "file-history", "todos", "debug", "tasks"]) {
    add("claude", findNamed(join(claude, dir), (n) => n.startsWith(id), 0));
  }
  // Codex: its rollout (removed by thread/delete first), and the cockpit's
  // own record of the chat, which other CLIs (Antigravity) use too.
  add("codex", findNamed(join(home, ".codex", "sessions"), (n) => n.startsWith("rollout-") && n.endsWith(`${id}.jsonl`), 4));
  add("cockpit", findNamed(join(shellteam, "codex-history"), (n) => n === `${id}.jsonl`, 0));
  // Pi: <cwd>/<time>_<id>.jsonl
  add("pi", findNamed(join(home, ".pi", "agent", "sessions"), (n) => n.endsWith(`_${id}.jsonl`), 1));
  // Antigravity: its conversation, and its working notes for it.
  const agy = join(home, ".gemini", "antigravity-cli");
  add("antigravity", findNamed(join(agy, "conversations"), (n) => n.startsWith(id), 0));
  add("antigravity", findNamed(join(agy, "brain"), (n) => n === id, 0));
  add("antigravity", findNamed(join(agy, "implicit"), (n) => n.startsWith(id), 0));
  return paths;
}

const ATTACHMENT_RE = /\.shellteam\/attachments\/([0-9a-f-]{36}\.[a-z0-9]{1,8})/g;

/** The pasted files these transcripts name (lib/attachments.mjs). */
function attachmentsIn(home, files) {
  const names = new Set();
  for (const file of files) {
    if (!file.endsWith(".jsonl") || !statSync(file).isFile()) continue;
    for (const m of readFileSync(file, "utf8").matchAll(ATTACHMENT_RE)) names.add(m[1]);
  }
  return [...names].map((n) => join(home, ".shellteam", "attachments", n)).filter(existsSync);
}

/**
 * Delete everything saved of these sessions. Returns
 * { removed: [paths], failed: [{ id, what, error }] }; never throws for one
 * session, so the others are still deleted, and every failure is logged.
 */
export async function destroySessions(ids, { home, env = process.env } = {}) {
  const removed = [], failed = [];
  // A model switch keeps a copy of the conversation (lib/portable): it names
  // the sessions it came from and went to.
  const wanted = [...new Set(ids.filter((id) => id && isSafeSessionId(id)))];
  for (const entry of listDir(join(home, ".shellteam", "sessions"))) {
    if (!entry.name.endsWith(".json")) continue;
    const path = join(home, ".shellteam", "sessions", entry.name);
    const text = readFileSync(path, "utf8");
    if (!wanted.some((id) => text.includes(`"${id}"`))) continue;
    try { rmSync(path, { force: true }); removed.push(path); }
    catch (err) { failed.push({ id: entry.name, what: path, error: err.message }); }
  }
  for (const id of new Set(ids.filter(Boolean))) {
    if (!isSafeSessionId(id)) { failed.push({ id, what: "id", error: "unsafe session id" }); continue; }
    let paths = sessionPaths(home, id);
    const kinds = new Set(paths.map(([k]) => k));
    // Files pasted into the chat are named at random, so they are found in
    // its transcripts before those go.
    const pasted = attachmentsIn(home, paths.map(([, p]) => p));
    if (kinds.has("codex")) {
      try { await deleteCodexThread(id, { env: { ...env, HOME: home }, cwd: home }); }
      catch (err) { failed.push({ id, what: "codex thread/delete", error: err.message }); }
    }
    if (kinds.has("antigravity")) {
      try { await run("agy", ["conversations", "clean", "--yes", id], { env: { ...env, HOME: home }, timeout: 30_000 }); }
      catch (err) { failed.push({ id, what: "agy conversations clean", error: err.message }); }
    }
    // Whatever the agents' own deletes left, by name.
    paths = [...sessionPaths(home, id), ...pasted.map((p) => ["attachment", p])];
    for (const [, path] of paths) {
      try { rmSync(path, { recursive: true, force: true }); removed.push(path); }
      catch (err) { failed.push({ id, what: path, error: err.message }); }
    }
    const left = sessionPaths(home, id).map(([, p]) => p).filter(existsSync);
    for (const path of left) failed.push({ id, what: path, error: "still on disk after deletion" });
  }
  for (const f of failed) console.error(`[private-chat] destroy ${f.id}: ${f.what} FAILED: ${f.error}`);
  console.log(`[private-chat] destroyed ${removed.length} path(s) of ${ids.length} session(s), ${failed.length} failure(s)`);
  return { removed, failed };
}
