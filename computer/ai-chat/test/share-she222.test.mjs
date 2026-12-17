// SHE-222: "Share to ShellTeam". A voice note (or a photo, a file, a link)
// shared from a phone's share sheet reaches the cockpit from the dashboard
// (frontend/sw.js -> dashboard.html). The cockpit asks which chat it is for,
// then attaches the files to that chat's message and writes the voice note
// out in it, for the owner to read over and send. SHE-236: attached only, the
// recording is no longer written out in the page.
//
// Run: node --test computer/ai-chat/test/share-she222.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const projects = read("../public/projects.js");
const app = read("../public/app.js");
const between = (src, a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a) + a.length));

test("a share waits for the chat list, then asks which chat it is for", () => {
  const dash = between(projects, "function onDashboardMessage(", "function init(");
  assert.match(dash, /d\.kind === 'share'/);
  const share = between(projects, "// ── Share to ShellTeam", "// ── First screen");
  assert.match(share, /_slotsSyncedThisConnection/, "not before the chats are known");
  assert.match(share, /Which chat is \$\{/, "the picker says what it is for");
  assert.match(share, /onPick: \(\) => attachShared\(share\)/, "picked: it goes to that chat");
  assert.match(share, /onClose: \(\) => attachShared\(share\)/, "closed: it goes to the chat on screen, never lost");
  assert.match(share, /if \(d\.problem\) \{ showError\(d\.problem\)/, "a failed share says so");
  // Every chat, idle ones included: an idle chat has no state kind, and a
  // filter on it offered only the chats at work (caught on screen, SHE-222).
  assert.match(share, /jumpItems\(\)\.filter\(it => !it\.icon \|\| it\.label\.startsWith\('New agent in '\)\)/);
  assert.match(app, /_slotsSyncedThisConnection = true;\s*\n\s*window\.Projects\?\.slotsSynced\?\.\(\);/);
});

test("the picker offers chats and new chats only, and its close hook runs once", () => {
  const jump = between(projects, "function openJump(", "function openTool(");
  assert.match(jump, /opts\.items \|\| jumpItems\(\)/);
  assert.match(jump, /box\._onClose = null; closeDialog\(\)/, "a pick is not also a close");
  assert.match(projects, /function closeDialog\(\) \{ const onClose = dialogEl\?\.firstElementChild\?\._onClose;/);
});

test("SHE-236: a shared file is attached only; a voice note is not written out in the page", () => {
  // A long recording was sent twice from the phone (attach + transcribe) and
  // the phone dropped both. The agent writes it out itself if it needs to.
  const attach = between(app, "async function attachShared(", "// --- Session Browser");
  assert.match(attach, /for \(const f of files\) addFile\(f\)/);
  assert.doesNotMatch(attach, /\/transcribe/, "no second upload of the same file");
  assert.match(app, /function isAudioFile\(f\) \{[^}]*audio\\\//);
  assert.match(app, /\\\.\(opus\|ogg\|m4a\|mp3\|wav\|aac\|amr\)\$/, "WhatsApp's .opus counts as audio even without a type");
});

test("SHE-236: a file that did not upload stays in the message box, to retry", () => {
  const add = between(app, "function addFile(", "function updateAttachmentPreviews(");
  assert.doesNotMatch(add, /S\.pendingFiles = S\.pendingFiles\.filter\(f => f !== entry\)/, "a failed upload must not drop the file");
  const send = between(app, "function handleSend(", "// Prepend any quote");
  assert.match(send, /f\.failed/, "sending with a file that did not upload is refused, not silently without it");
});
