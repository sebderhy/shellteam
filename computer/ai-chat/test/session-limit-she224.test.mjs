// The cockpit's cap on open chats is a backstop against runaway creation, not
// a resource limit (idle chats use nothing). 8 blocked real use (SHE-61), then
// 20 did (Seb, 21 Nov 2026): it is 30.
//
// Run: node --test computer/ai-chat/test/session-limit-she224.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const app = readFileSync(fileURLToPath(new URL("../public/app.js", import.meta.url)), "utf8");

test("up to 30 chats can be open", () => {
  assert.match(app, /^const MAX_SESSION_TABS = 30;$/m);
});
