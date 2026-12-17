/**
 * SHE-243 — Compact on a Codex chat used to start a model turn ("briefly
 * acknowledge") with model_auto_compact_token_limit=1. When the model kept
 * working in that turn (GPT-6.3 Astra picked up the unfinished task from the
 * summary), every step was over the 1-token limit and compacted again: 81
 * compactions in one afternoon on a chat at 37k of 258k tokens. Compact now
 * asks Codex to compact (thread/compact/start): no model turn, no fake limit.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { CodexAgent } from "../lib/codex-agent.mjs";
import { fakeCodex } from "./fixtures/fake-codex.mjs";

const THREAD = "01a26fcf-4861-7aac-aead-da429b9b1393";

test("/compact asks Codex to compact the thread, with no model turn and no 1-token limit", async () => {
  const fake = fakeCodex({ THREAD });
  const agent = new CodexAgent({ model: "gpt-6.3-astra-max", cwd: fake.dir, env: fake.env, sessionId: THREAD });
  const events = [];
  agent.on("session_event", (e) => events.push(e.event));
  agent.start();
  try {
    const done = once(agent, "turn_done");
    agent.sendMessage("/compact");
    await done;
    const records = fake.records();
    const methods = records.filter((r) => r.method).map((r) => r.method);
    assert.ok(methods.includes("thread/compact/start"), `methods: ${methods}`);
    assert.equal(records.find((r) => r.method === "thread/compact/start").params.threadId, THREAD);
    assert.ok(!methods.includes("turn/start"), "no model turn is started");
    const argv = records.find((r) => r.argv).argv.join(" ");
    assert.doesNotMatch(argv, /model_auto_compact_token_limit=1(\D|$)/);
    assert.ok(events.includes("compacted"));
  } finally {
    agent.stop();
    fake.cleanup();
  }
});

test("a message after a compact runs as a normal turn", async () => {
  const fake = fakeCodex({ THREAD });
  const agent = new CodexAgent({ model: "gpt-6.3-astra-max", cwd: fake.dir, env: fake.env, sessionId: THREAD });
  agent.start();
  try {
    let done = once(agent, "turn_done");
    agent.sendMessage("/compact");
    await done;
    done = once(agent, "turn_done");
    agent.sendMessage("keep going");
    await done;
    const starts = fake.records().filter((r) => r.method === "turn/start");
    assert.equal(starts.length, 1);
    assert.equal(starts[0].params.input[0].text, "keep going");
  } finally {
    agent.stop();
    fake.cleanup();
  }
});

test("overflow recovery compacts natively, then resends the message", async () => {
  const fake = fakeCodex({ THREAD });
  const agent = new CodexAgent({ model: "gpt-6.3-astra-max", cwd: fake.dir, env: fake.env, sessionId: THREAD });
  agent.start();
  try {
    agent._lastPrompt = "the big task";
    agent._recovery = { prompt: "the big task", phase: "compact-pending" };
    const done = once(agent, "turn_done");
    agent._startRecoveryCompact();
    await done;
    const methods = fake.records().filter((r) => r.method).map((r) => r.method);
    const compactAt = methods.indexOf("thread/compact/start");
    assert.ok(compactAt >= 0, `methods: ${methods}`);
    const turn = fake.records().filter((r) => r.method === "turn/start");
    assert.equal(turn.length, 1);
    assert.equal(turn[0].params.input[0].text, "the big task");
    assert.ok(methods.indexOf("turn/start") > compactAt);
  } finally {
    agent.stop();
    fake.cleanup();
  }
});
