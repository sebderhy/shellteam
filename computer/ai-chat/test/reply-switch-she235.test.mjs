/**
 * SHE-235 — a reply being written when the owner switched chats and back showed
 * twice: the restored screen kept a cut-off copy, and the rest of the reply
 * started a new bubble under it. The behaviour is pinned in a real browser by
 * scripts/qa/reply-switch-e2e.mjs (a release gate: it needs Chromium). This
 * test keeps the wiring that gate relies on from being dropped in CI.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PUB = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const app = readFileSync(join(PUB, "app.js"), "utf8");
const chat = readFileSync(join(PUB, "chat.js"), "utf8");

test("leaving a chat marks the reply being written, and coming back picks it up", () => {
  const sw = app.slice(app.indexOf("function switchSessionTab"), app.indexOf("function closeSessionTab"));
  assert.ok(sw.indexOf("Chat.markStreamForSnapshot()") < sw.indexOf("current.domSnapshot = E.messages.innerHTML"),
    "mark before the screen is saved");
  assert.ok(sw.indexOf("E.messages.innerHTML = target.domSnapshot") < sw.indexOf("Chat.resumeStream(target.streamingText)"),
    "pick it up after the screen is restored");
  assert.match(chat, /resumeStream\(streamingText\) \{/);
});

test("reply text that arrived while away is kept, not skipped", () => {
  const rp = app.slice(app.indexOf("function replayPendingMessages"), app.indexOf("// --- Input ---"));
  assert.match(rp, /msg\.type === 'text_delta'\) \{ Chat\.absorbDelta/);
});
