/**
 * SHE-242 — Codex 0.177.1+ refuses to resume a thread whose recorded provider
 * is not configured: "This chat uses model provider "", which is no longer
 * configured". Every chat switched from Claude to Codex recorded none. The
 * cockpit now names the provider it runs with on every thread/start and
 * thread/resume, which Codex accepts and stores in its own thread index.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { CodexAgent } from "../lib/codex-agent.mjs";
import { fakeCodex } from "./fixtures/fake-codex.mjs";

async function firstThreadRequest({ sessionId, key }) {
  const fake = fakeCodex();
  const env = { ...fake.env };
  if (key) env.OPENAI_API_KEY = "sk-test"; else delete env.OPENAI_API_KEY;
  const agent = new CodexAgent({ model: "gpt-6-luna", cwd: fake.dir, env, sessionId });
  agent.start();
  try {
    const done = once(agent, "turn_done");
    agent.sendMessage("hi");
    await done;
    return fake.records().find((r) => r.method === "thread/resume" || r.method === "thread/start");
  } finally {
    agent.stop();
    fake.cleanup();
  }
}

test("a resumed chat names the provider: openai on a ChatGPT login", async () => {
  const req = await firstThreadRequest({ sessionId: "01a2696f-72da-7bed-a188-0f354f616bd9", key: false });
  assert.equal(req.method, "thread/resume");
  assert.equal(req.params.modelProvider, "openai");
});

test("a resumed chat names ShellTeam's openai-api provider when Codex runs on a key", async () => {
  const req = await firstThreadRequest({ sessionId: "01a2696f-72da-7bed-a188-0f354f616bd9", key: true });
  assert.equal(req.method, "thread/resume");
  assert.equal(req.params.modelProvider, "openai-api");
});

test("a new chat names it too", async () => {
  const req = await firstThreadRequest({ sessionId: null, key: false });
  assert.equal(req.method, "thread/start");
  assert.equal(req.params.modelProvider, "openai");
});
