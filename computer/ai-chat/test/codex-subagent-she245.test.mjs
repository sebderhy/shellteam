/**
 * SHE-245 — Seb (16 Dec): in a Codex chat he seemed to get the sub-agents'
 * messages rather than the main agent's, and often no real answer. Codex's
 * app-server streams every sub-agent's events on its parent's connection. The
 * cockpit showed them as the chat's own, and took a sub-agent's turn/completed
 * for the chat's: it closed the app-server, which interrupted the main agent
 * mid-answer (his traces: the main turn aborted the second a sub-agent
 * finished, 15 Dec 16:04:11 and 16 Dec 06:13:20), and the sub-agent's report
 * stood as the answer.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { CodexAgent } from "../lib/codex-agent.mjs";
import { fakeCodex } from "./fixtures/fake-codex.mjs";

test("a sub-agent's messages and turn end are not the chat's; the main answer arrives", async () => {
  const fake = fakeCodex({ SUBAGENT: 1, TURN_MS: 300 });
  const agent = new CodexAgent({ model: "gpt-6.3-astra-max", cwd: fake.dir, env: fake.env });
  const texts = [], tools = [];
  let turnsDone = 0;
  agent.on("text_done", (e) => texts.push(e.text));
  agent.on("tool_start", (e) => tools.push(e));
  agent.on("turn_done", () => { turnsDone++; });
  agent.start();
  try {
    const done = once(agent, "turn_done");
    agent.sendMessage("what were the bugs?");
    await done;
    assert.deepEqual(texts, ["reply to what were the bugs?"]);
    assert.deepEqual(tools.map((t) => t.name), ["Agent"], "the sub-agent's commands are not the chat's");
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(turnsDone, 1);
  } finally {
    agent.stop();
    fake.cleanup();
  }
});

// Seb (16 Dec): "do it exactly the way we do it with Claude": one Agent block
// that shows a sub-agent is working in the background, without its details.
test("a sub-agent shows as one Agent block, like Claude's: working, then done", async () => {
  const fake = fakeCodex({ SUBAGENT: 1, TURN_MS: 300 });
  const agent = new CodexAgent({ model: "gpt-6.3-astra-max", cwd: fake.dir, env: fake.env });
  const seen = [];
  for (const type of ["tool_start", "tool_input", "tool_result", "subagent_progress", "subagent_done"]) {
    agent.on(type, (e) => seen.push({ type, ...e }));
  }
  agent.start();
  try {
    const done = once(agent, "turn_done");
    agent.sendMessage("check it");
    await done;
    const starts = seen.filter((e) => e.type === "tool_start");
    assert.deepEqual(starts.map((e) => e.name), ["Agent"], "one Agent block, the sub-agent's commands hidden");
    const id = starts[0].id;
    const input = seen.find((e) => e.type === "tool_input" && e.id === id).input;
    assert.equal(input.description, "Check the restaurant flow.");
    assert.ok(seen.some((e) => e.type === "subagent_progress" && e.parent_id === id && e.step >= 1));
    const finished = seen.find((e) => e.type === "subagent_done");
    assert.equal(finished.parent_id, id);
    assert.equal(seen.find((e) => e.type === "tool_result" && e.id === id).content, "sub-agent report");
    assert.ok(seen.indexOf(finished) > seen.findIndex((e) => e.type === "subagent_progress"));
  } finally {
    agent.stop();
    fake.cleanup();
  }
});

// The same block for Antigravity, through the same shared lifecycle. agy runs
// a sub-agent inside one tool call and streams none of its steps. A synthetic
// step: the parameter name is read from the agy binary, not a real stream.
test("an Antigravity sub-agent call is the same Agent block, done when the call ends", async () => {
  const { AntigravityAgent } = await import("../lib/antigravity-agent.mjs");
  const agent = new AntigravityAgent({ model: "x", cwd: process.cwd(), env: {} });
  agent._conversationId = "c1";
  const seen = [];
  for (const type of ["tool_start", "tool_input", "tool_result", "subagent_done"]) agent.on(type, (e) => seen.push({ type, ...e }));
  const step = { step_index: 4, step_type: "tool", tool_info: { name: "invoke_subagent", parameters: { Prompt: "Audit the tests.\nReport." } } };
  agent._onStep({ ...step, state: "RUNNING" });
  agent._onStep({ ...step, state: "DONE", tool_info: { ...step.tool_info, output: "all good" } });
  assert.deepEqual(seen.map((e) => e.type), ["tool_start", "tool_input", "tool_result", "subagent_done"]);
  assert.equal(seen[0].name, "Agent");
  assert.equal(seen[1].input.description, "Audit the tests.");
  assert.equal(seen[3].parent_id, seen[0].id);
});
