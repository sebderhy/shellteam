/**
 * SHE-240 — a merge can keep the merged chat open. Seb (11 Dec): "when I merge
 * a conversation to another, allow the user to keep the previous
 * conversation, i.e. just do the merge without closing it." The merge (SHE-128)
 * always closed the merged chat. Now the merge dialog has a "keep it open"
 * box: the target still gets the whole conversation, the merged chat stays
 * as it was with a marker, and the target's agent is not told it closed.
 * Mock agents only: no CLI, no cost.
 *
 * Run: node --test computer/ai-chat/test/merge-keep-she240.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HOME = mkdtempSync(join(tmpdir(), "st-merge-keep-"));
const sm = await import("../lib/session-manager.mjs");
const { CODEX_HISTORY_DIR, HOME } = await import("../lib/constants.mjs");

const sent = [];
sm._testSetAgentFactory(() => ({ on() {}, start() {}, stop() {}, interrupt() {}, sendMessage(c) { sent.push(c); } }));
const broadcasts = [];
sm.setBroadcast((m) => broadcasts.push(m));

let nextSlot = 400;
function codexTab(lines, title) {
  const id = nextSlot++;
  const sid = `codex-thread-${id}`;
  mkdirSync(CODEX_HISTORY_DIR, { recursive: true });
  writeFileSync(join(CODEX_HISTORY_DIR, `${sid}.jsonl`), [
    { type: "session_meta", model: "gpt-6-luna", cwd: HOME, timestamp: Date.now() },
    ...lines,
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  sm.createSlot(id, { model: "gpt-6-luna", cwd: HOME });
  sm.setSessionId(id, sid);
  if (title) sm.renameSlot(id, title);
  return id;
}
const WORK = [
  { type: "user_message", content: "Fix the login redirect.", timestamp: Date.now() },
  { type: "text_done", text: "Fixed. MANGO-3" },
  { type: "turn_done" },
];

test("keep: the target gets the whole conversation, the merged chat stays open with a marker", async () => {
  const a = codexTab([{ type: "user_message", content: "Signup page." }, { type: "turn_done" }], "Signup");
  const b = codexTab(WORK, "Login fix");
  const bSession = sm.listSlots().find((s) => s.id === b).sessionId;
  sent.length = 0; broadcasts.length = 0;

  const result = await sm.mergeSlot(b, a, { keep: true });

  assert.ok(!result.error, result.error);
  assert.equal(result.kept, true);
  assert.ok(existsSync(result.file));
  assert.match(readFileSync(result.file, "utf8"), /MANGO-3/);
  assert.equal(sm.hasSlot(b), true, "the merged chat is still there");
  assert.equal(sm.listSlots().find((s) => s.id === b).sessionId, bSession, "with its own conversation, still resumable");

  assert.equal(sent.length, 1, "only the target's agent was started");
  assert.doesNotMatch(sent[0], /now closed/, "the target is not told the chat closed");
  assert.match(sent[0], /still open/);

  const out = sm.getHistory(b).find((m) => m.type === "session_event" && m.event === "merged_out");
  assert.equal(out?.intoSlot, a);
  assert.equal(out?.intoTitle, "Signup");
  assert.ok(broadcasts.some((m) => m.type === "session_event" && m.event === "merged_out" && m.slot === b), "live marker in the kept chat");
  assert.ok(sm.getHistory(a).some((m) => m.type === "session_event" && m.event === "merged"), "the target still shows its marker");
});

test("without keep the merged chat closes, as before", async () => {
  const a = codexTab([], "A");
  const b = codexTab(WORK, "B");
  sent.length = 0;
  const result = await sm.mergeSlot(b, a);
  assert.ok(!result.error, result.error);
  assert.equal(result.kept, false);
  assert.equal(sm.hasSlot(b), false);
  assert.match(sent[0], /now closed/);
});

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("the server closes the merged chat only when it was not kept, and tells the client either way", () => {
  const server = read("../server.mjs");
  const block = server.slice(server.indexOf('case "merge_slot"'), server.indexOf('case "close_tab"'));
  assert.match(block, /mergeSlot\(source, target, \{ keep: msg\.keep === true \}\)/);
  assert.match(block, /if \(!result\.kept\) broadcast\(\{ type: "tab_closed", slot: source, mergedInto: target \}\)/);
  assert.match(block, /type: "slot_merged"/, "a kept merge still lets the client follow to the target");
});

test("the merge asks in a dialog with a keep box that remembers the last choice, not confirm()", () => {
  const app = read("../public/app.js");
  const merge = app.slice(app.indexOf("function mergeTabs("), app.indexOf("function switchSessionTab("));
  assert.doesNotMatch(merge, /confirm\(/);
  assert.match(merge, /Projects\.openMergeDialog\(/);
  assert.match(merge, /keep/);
  const projects = read("../public/projects.js");
  const dlg = projects.slice(projects.indexOf("function openMergeDialog("));
  assert.match(dlg, /id="pjMergeKeep"/);
  assert.match(dlg, /localStorage\.(get|set)Item\('mergeKeep'/);
  assert.match(app, /case 'slot_merged':/);
  const chat = read("../public/chat.js");
  assert.match(chat, /msg\.event === 'merged_out'/, "the kept chat shows where it was merged");
});
