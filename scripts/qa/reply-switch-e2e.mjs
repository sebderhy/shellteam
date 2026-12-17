#!/usr/bin/env node
// Release-QA gate (SHE-235): a reply being written when the owner switches
// chats and back must show ONCE, in full.
//
// On 25 Nov 2026 a reply showed twice, the first copy cut off mid-word: the
// cockpit restored the chat's saved screen with the half-written reply, then
// drew the end of the reply as a new bubble under it. The agent had written it
// once. Static tests could not see it: it lives in the page's DOM.
//
// The real page in a real Chromium, against an isolated cockpit; the agent's
// reply is played into the page's socket, so no model runs.
//   done-away : the reply ends while the owner is in another chat
//   done-back : the owner comes back while it is still being written
//
// Usage: PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs node scripts/qa/reply-switch-e2e.mjs
import { startIsolatedCockpit, openCockpit, sleep } from "./lib/isolated-cockpit.mjs";

const cockpit = await startIsolatedCockpit("reply-switch-e2e");
const failures = [];
const FULL = "Pas automatiquement. La bascule texte, puis souris, ne couvre que les tâches confiées au module.";
const PARTS = ["Pas automatiquement. ", "La bascule texte, ", "puis souris, ", "ne couvre que les tâches confiées au module."];

async function scenario(name, { endWhileAway }) {
  const page = await cockpit.browser.newPage({ viewport: { width: 1280, height: 800 } });
  let toPage = null;
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const upstream = ws.connectToServer();
    toPage = ws;
    ws.onMessage((m) => upstream.send(m));
    upstream.onMessage((m) => ws.send(m));
  });
  await openCockpit(page, cockpit);
  const slotA = await page.evaluate(() => activeSlotId);
  const play = (msg) => toPage.send(JSON.stringify({ ...msg, slot: slotA }));

  play({ type: "text_delta", text: PARTS[0] });
  play({ type: "text_delta", text: PARTS[1] });
  await sleep(300);
  await page.evaluate(() => addSessionTab());
  await page.waitForFunction((a) => activeSlotId !== a, slotA, { timeout: 10000 });
  const slotB = await page.evaluate(() => activeSlotId);

  play({ type: "text_delta", text: PARTS[2] });
  if (endWhileAway) {
    play({ type: "text_delta", text: PARTS[3] });
    play({ type: "text_done", text: FULL });
    play({ type: "turn_done" });
  }
  await sleep(300);
  await page.evaluate((a) => switchSessionTab(a), slotA);
  await sleep(300);
  if (!endWhileAway) {
    play({ type: "text_delta", text: PARTS[3] });
    play({ type: "text_done", text: FULL });
    play({ type: "turn_done" });
    await sleep(300);
  }
  const blocks = await page.$$eval(".msg-assistant .content", (els) => els.map((e) => e.textContent.trim()).filter(Boolean));
  const mine = blocks.filter((t) => t.startsWith("Pas automatiquement"));
  const ok = mine.length === 1 && mine[0] === FULL;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${mine.length} bubble(s) for the reply${mine.length ? `: ${mine.map((t) => JSON.stringify(t.slice(-30))).join(", ")}` : ""} (chat ${slotA}, left for ${slotB})`);
  if (!ok) failures.push(name);
  await page.close();
}

try {
  await scenario("done-away", { endWhileAway: true });
  await scenario("done-back", { endWhileAway: false });
} finally {
  await cockpit.stop();
}
if (failures.length) { console.error(`\n${failures.length} failed\n--- cockpit log tail ---\n${cockpit.log.slice(-2000)}`); process.exit(1); }
