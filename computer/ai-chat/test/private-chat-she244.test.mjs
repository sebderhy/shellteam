/**
 * SHE-244 — private chats. Seb (15 Dec): "sessions that are completely
 * private, that don't influence memory and can easily self-destruct", and
 * "the session must still be able to use the existing memory".
 *
 * A private chat starts its agent with memory writing off (the memory side
 * is tests/test_she244_private_chats.py), remembers every session it had,
 * and destroying it deletes what every agent saved of it, and nothing else.
 * Fake codex and agy on PATH: no CLI, no cost.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { fakeCodex } from "./fixtures/fake-codex.mjs";

process.env.HOME = mkdtempSync(join(tmpdir(), "st-private-"));
const fake = fakeCodex();
// A fake agy: `agy conversations clean --yes <id>` removes the conversation.
writeFileSync(join(fake.dir, "agy"), `#!/bin/sh\necho "$@" >> "${fake.dir}/agy-calls"\nrm -f "$HOME/.gemini/antigravity-cli/conversations/$4.db"\n`);
chmodSync(join(fake.dir, "agy"), 0o755);
process.env.PATH = `${fake.dir}:${process.env.PATH}`;
delete process.env.CODEX_HOME;
process.env.FAKE_CODEX_LOG = fake.env.FAKE_CODEX_LOG;

const sm = await import("../lib/session-manager.mjs");
const { HOME, TABS_FILE } = await import("../lib/constants.mjs");
const { CodexAgent } = await import("../lib/codex-agent.mjs");

const spawned = [];
sm._testSetAgentFactory((opts) => { spawned.push(opts); return { on() {}, start() {}, stop() {}, interrupt() {}, sendMessage() {} }; });
sm.setBroadcast(() => {});

function put(path, text = "x\n") { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); return path; }

/** What each agent keeps of a session, as it lays it out. */
function sessionFiles(id) {
  const attachment = put(join(HOME, ".shellteam", "attachments", `${randomUUID()}.png`), "png");
  const claudeLine = JSON.stringify({ type: "user", message: { content: `see ${attachment}` } }) + "\n";
  return {
    attachment,
    claude: put(join(HOME, ".claude", "projects", "-home-x-proj", `${id}.jsonl`), claudeLine),
    claudeSub: put(join(HOME, ".claude", "projects", "-home-x-proj", id, "subagents", "a.jsonl")),
    claudeKeep: put(join(HOME, ".config", "shellteam", "claude-transcripts", "-home-x-proj", `${id}.jsonl`), claudeLine),
    claudeEnv: put(join(HOME, ".claude", "session-env", id, "env")),
    codex: put(join(HOME, ".codex", "sessions", "2026", "12", "15", `rollout-2026-12-15T10-00-00-${id}.jsonl`)),
    cockpit: put(join(HOME, ".config", "shellteam", "codex-history", `${id}.jsonl`)),
    pi: put(join(HOME, ".pi", "agent", "sessions", "--home-x-proj--", `2026-12-15_${id}.jsonl`)),
    agy: put(join(HOME, ".gemini", "antigravity-cli", "conversations", `${id}.db`)),
    agyBrain: put(join(HOME, ".gemini", "antigravity-cli", "brain", id, "notes.md")),
    csf: put(join(HOME, ".shellteam", "sessions", `csf_${id}.json`), JSON.stringify({ source: { nativeSessionId: id } })),
  };
}

test("a private chat's agent starts with memory writing off; an ordinary chat's does not", async () => {
  sm.createSlot(901, { model: "claude-opus-5-5", cwd: HOME, private: true });
  sm.createSlot(902, { model: "claude-opus-5-5", cwd: HOME });
  await sm.startAgent(901);
  await sm.startAgent(902);
  const [priv, ordinary] = spawned.slice(-2);
  assert.equal(priv.env.SHELLTEAM_PRIVATE, "1");
  assert.equal(priv.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
  assert.equal(ordinary.env.SHELLTEAM_PRIVATE, undefined);
  assert.equal(sm.listSlots().find((s) => s.id === 901).private, true);
  sm.stopAgent(901); sm.stopAgent(902);
});

test("Codex in a private chat starts with its own memories off", async () => {
  const codex = fakeCodex();
  const agent = new CodexAgent({ model: "gpt-6.3-astra-max", cwd: codex.dir, env: { ...codex.env, SHELLTEAM_PRIVATE: "1" } });
  agent.start();
  try {
    const done = once(agent, "turn_done");
    agent.sendMessage("hello");
    await done;
    const argv = codex.records().find((r) => r.argv).argv.join(" ");
    assert.match(argv, /features\.memories=false/);
  } finally { agent.stop(); codex.cleanup(); }
});

test("the tab file lists every session a private chat had, for the memory job", () => {
  sm.createSlot(903, { model: "claude-opus-5-5", cwd: HOME, private: true });
  sm.setSessionId(903, "11111111-aaaa-4aaa-8aaa-000000000001");
  sm.setSessionId(903, "11111111-aaaa-4aaa-8aaa-000000000002");   // a model switch
  sm.flushTabs();
  const tab = JSON.parse(readFileSync(TABS_FILE, "utf8")).find((t) => t.id === 903);
  assert.equal(tab.private, true);
  assert.deepEqual(tab.sessionTrail, ["11111111-aaaa-4aaa-8aaa-000000000001", "11111111-aaaa-4aaa-8aaa-000000000002"]);
});

test("an ordinary chat cannot be destroyed: its files stay", async () => {
  sm.createSlot(904, { model: "claude-opus-5-5", cwd: HOME });
  const id = "22222222-bbbb-4bbb-8bbb-000000000001";
  const files = sessionFiles(id);
  sm.setSessionId(904, id);
  const result = await sm.destroyPrivateSlot(904);
  assert.match(result.error, /private/);
  assert.ok(sm.hasSlot(904));
  for (const path of Object.values(files)) assert.ok(existsSync(path), path);
});

test("destroying a private chat deletes what every agent saved of every session it had, and nothing else", async () => {
  sm.createSlot(905, { model: "claude-opus-5-5", cwd: HOME, private: true });
  const first = "33333333-cccc-4ccc-8ccc-000000000001", now = "33333333-cccc-4ccc-8ccc-000000000002";
  const gone = [...Object.values(sessionFiles(first)), ...Object.values(sessionFiles(now))];
  const other = sessionFiles("44444444-dddd-4ddd-8ddd-000000000001");
  sm.setSessionId(905, first);
  sm.setSessionId(905, now);

  const result = await sm.destroyPrivateSlot(905);
  assert.deepEqual(result.failed, []);
  assert.ok(!sm.hasSlot(905));
  for (const path of gone) assert.ok(!existsSync(path), `still there: ${path}`);
  for (const path of Object.values(other)) assert.ok(existsSync(path), `wrongly deleted: ${path}`);
  // Codex and Antigravity were asked to delete their own conversations.
  const deletes = fake.records().filter((r) => r.method === "thread/delete").map((r) => r.params.threadId);
  assert.deepEqual(deletes.sort(), [first, now]);
  assert.match(readFileSync(join(fake.dir, "agy-calls"), "utf8"), new RegExp(`conversations clean --yes ${now}`));
  assert.ok(!JSON.parse(readFileSync(TABS_FILE, "utf8")).some((t) => t.id === 905));
});

test("an idle private chat is due to destroy itself; the stale-tab sweep never closes one", () => {
  sm.createSlot(906, { model: "claude-opus-5-5", cwd: HOME, private: true });
  sm.createSlot(907, { model: "claude-opus-5-5", cwd: HOME });
  const twoDaysAgo = Date.now() - 2 * 24 * 3600 * 1000;
  sm.setSlotLastUsedAt(906, twoDaysAgo);
  sm.setSlotLastUsedAt(907, twoDaysAgo);
  assert.ok(sm.idlePrivateSlots().includes(906));
  assert.ok(!sm.idlePrivateSlots().includes(907));
  assert.ok(!sm.idlePrivateSlots().includes(901), "a chat used today is kept");
  const { removed } = sm.pruneStaleSlots(1);
  assert.ok(removed.some((r) => r.id === 907));
  assert.ok(!removed.some((r) => r.id === 906), "pruning would leave its transcripts behind");
});
