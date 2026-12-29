// SHE-254: a chat whose tools printed audio as text made a 21.6 MB history frame;
// the proxy refused it and the page reconnected forever.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { forPage, HISTORY_IMAGE_CHARS } from "../lib/page-view.mjs";

const big = "UklGR".repeat(140_000);
const image = (n) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(n) } });

test("a history full of huge tool results stays small, and the original is untouched", () => {
  const messages = Array.from({ length: 30 }, (_, i) => ({ type: "tool_result", id: `t${i}`, content: big }));
  const sent = forPage({ type: "history", slot: 1, messages });
  assert.ok(JSON.stringify(sent).length < 1_000_000);
  assert.equal(sent.messages[0].id, "t0");
  assert.equal(sent.slot, 1);
  assert.match(sent.messages[0].content, /^UklGR.*more characters\]$/s);
  assert.equal(messages[0].content, big);
});

test("the live message is trimmed too, in text blocks and in tool input", () => {
  assert.ok(forPage({ type: "tool_result", content: [{ type: "text", text: big }] }).content[0].text.length < 21_000);
  const input = forPage({ type: "tool_input", input: { file_path: "/a", content: big, todos: [1] } }).input;
  assert.ok(input.content.length < 21_000);
  assert.equal(input.file_path, "/a");
  assert.deepEqual(input.todos, [1]);
});

test("the newest screenshots stay, older ones become a line", () => {
  const shot = Math.floor(HISTORY_IMAGE_CHARS / 2);
  const messages = [1, 2, 3].map((id) => ({ type: "tool_result", id, content: [image(shot)] }));
  const kinds = forPage({ type: "history", messages }).messages.map((m) => m.content[0].type);
  assert.deepEqual(kinds, ["text", "image", "image"]);
  assert.equal(forPage(messages[0]).content[0].type, "image", "a live screenshot is always shown");
});

test("everything else passes as it is", () => {
  for (const msg of [{ type: "status" }, { type: "user_message", content: big }, { type: "tool_result", content: "ok" }, { type: "tool_result" }]) {
    assert.deepEqual(forPage(msg), msg);
  }
});

test("every history the server sends the page goes through it", () => {
  const src = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  for (const line of src.split("\n").filter((l) => l.includes('type: "history"'))) {
    assert.match(line, /broadcast\(|forPage\(/, line);
  }
  assert.match(src, /const page = JSON\.stringify\(forPage\(obj\)\)/);
});
