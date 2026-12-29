// SHE-238: the note on a message sent from a phone reaches the agent only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { withPhoneNote, withoutPhoneNote } from "../lib/phone-note.mjs";
import { readSessionForReplay } from "../lib/history.mjs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("the note comes off exactly, with or without the voice half", () => {
  for (const voice of [true, false]) {
    const sent = withPhoneNote("why did cost [AI] go up?", { voice });
    assert.equal(withoutPhoneNote(sent), "why did cost [AI] go up?");
    assert.equal(/voice-note/.test(sent), voice, "no voice note offered on a box that cannot speak");
  }
});

test("images: the note joins the text, or stands alone when there is none", () => {
  const img = { type: "image", source: {} };
  const both = withPhoneNote([img, { type: "text", text: "look" }], { voice: true });
  assert.equal(both.length, 2);
  assert.equal(withoutPhoneNote(both[1].text), "look");
  const alone = withPhoneNote([img], { voice: true });
  assert.equal(withoutPhoneNote(alone[1].text), "");
});

test("a slash command does not take the note as its arguments", () => {
  assert.equal(withPhoneNote("/compact", { voice: true }), "/compact");
});

test("a Claude transcript replays what the owner typed", () => {
  const dir = mkdtempSync(join(tmpdir(), "she238-"));
  const file = join(dir, "s.jsonl");
  writeFileSync(file, JSON.stringify({ type: "user", message: { role: "user", content: withPhoneNote("hello", { voice: true }) } }) + "\n");
  assert.equal(readSessionForReplay(file)[0].content, "hello");
  rmSync(dir, { recursive: true });
});

test("the server adds it only to a phone's message, only when the flag is on, after history", () => {
  const src = read("../server.mjs");
  assert.match(src, /msg\.from === "phone" && ai\.phoneReplies/);
  assert.ok(src.indexOf("addUserMessage(slot, historyContent)") < src.indexOf("content = withPhoneNote("));
});

test("SHE-239: the agent is asked to say which language it speaks in", () => {
  assert.match(withPhoneNote("x", { voice: true }), /voice-note followed by the two-letter code[^]*voice-note fr/);
});

test("SHE-250: the voice note is spoken to someone, not the written reply read out", () => {
  const note = withPhoneNote("x", { voice: true });
  assert.match(note, /on the phone to someone you know/);
  assert.match(note, /not your written reply read out/);
  assert.match(note, /under 1200 characters/);
  assert.equal(withoutPhoneNote(note), "x", "the note still comes off whole");
});
