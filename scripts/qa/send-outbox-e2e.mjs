#!/usr/bin/env node
// Release-QA gate for sending a message (SHE-233 / SHE-234): the real page in a
// real Chromium against a real, isolated cockpit, counting every `send` frame
// that leaves the page.
//
// Why it exists: SHE-233 made the page keep a message until the cockpit
// confirms it. Its unit tests were green, yet on 25 Nov 2026 the page, served
// fresh from disk while the cockpit server had not been restarted, met a server
// that never confirms, took that for a dead connection, and sent one message
// to a paid agent 13 times. Nothing tested a page newer than its server.
//
// Three cockpits, faked at the socket from the real one:
//   old      : no `confirmsSends`, no `send_ack` (a server not yet restarted)
//              -> the message goes out exactly once
//   silent   : says it confirms, never does (a dead link that keeps reopening)
//              -> at most 3 sends, then the text is back in the message box
//   normal   : the real thing -> once, and the bubble ends clean
//
// The isolated cockpit has no real model credentials, so no paid call is made.
//
// Usage:
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core/index.mjs \
//   CHROME=/path/to/chrome node scripts/qa/send-outbox-e2e.mjs
// Exit 0 = all three passed.
import { startIsolatedCockpit, openCockpit, sleep } from "./lib/isolated-cockpit.mjs";

const cockpit = await startIsolatedCockpit("send-outbox-e2e");
const { browser } = cockpit;
const failures = [];

async function scenario(name, { strip = false, dropAcks = false, waitMs }) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let sends = 0;
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const upstream = ws.connectToServer();
    ws.onMessage((m) => { if (JSON.parse(m).type === "send") sends++; upstream.send(m); });
    upstream.onMessage((m) => {
      const msg = JSON.parse(m);
      if (dropAcks && msg.type === "send_ack") return;
      if (strip && msg.type === "status") delete msg.confirmsSends;
      ws.send(JSON.stringify(msg));
    });
  });
  await openCockpit(page, cockpit);
  const input = page.locator("#input");
  const text = `she234-${name}`;
  await input.fill(text);
  await input.press("Enter");
  await sleep(waitMs);
  const undelivered = await page.locator(".msg-user.undelivered").count();
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem("shellteam.outbox") || "[]").length);
  const back = await input.inputValue();
  await page.evaluate(() => localStorage.removeItem("shellteam.outbox"));
  await page.close();
  return { sends, undelivered, kept, back, text };
}

function expect(name, ok, detail) {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${detail}`);
  if (!ok) failures.push(name);
}

try {
  const old = await scenario("old", { strip: true, dropAcks: true, waitMs: 45_000 });
  expect("old server", old.sends === 1 && old.undelivered === 0 && old.kept === 0,
    `${old.sends} send(s) in 45 s (must be 1), ${old.undelivered} undelivered bubble(s), ${old.kept} kept`);

  const silent = await scenario("silent", { dropAcks: true, waitMs: 60_000 });
  expect("silent server", silent.sends === 3 && silent.kept === 0 && silent.back === silent.text,
    `${silent.sends} send(s) in 60 s (must be 3), ${silent.kept} kept, text back in the box: ${silent.back === silent.text}`);

  const normal = await scenario("normal", { waitMs: 3_000 });
  expect("normal server", normal.sends === 1 && normal.undelivered === 0 && normal.kept === 0,
    `${normal.sends} send(s), ${normal.undelivered} undelivered bubble(s), ${normal.kept} kept`);
} finally {
  await cockpit.stop();
}
if (failures.length) { console.error(`\n${failures.length} failed\n--- cockpit log tail ---\n${cockpit.log.slice(-3000)}`); process.exit(1); }
