#!/usr/bin/env node
// Release-QA gate (SHE-238): a phone says it is one, a desktop does not; a voice
// note shows folded with a play button, and audio is made once, only on tap.
// Real page, isolated cockpit, replies played into the socket, /speak faked: no
// model, no paid call.
//
// Usage: PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs node scripts/qa/phone-reply-e2e.mjs
import { startIsolatedCockpit, openCockpit, sleep } from "./lib/isolated-cockpit.mjs";

const cockpit = await startIsolatedCockpit("phone-reply-e2e");
const failures = [];
const expect = (name, ok, detail) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${detail}`); if (!ok) failures.push(name); };
const REPLY = "Cost rose because of retries. Fixed; nothing needs you.\n\n```voice-note fr\nSo, what happened is that the same request was sent about three times over. I've stopped that.\n```";

try {
  for (const [name, opts] of [["phone", { viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
    ["narrow", { viewport: { width: 340, height: 740 }, screen: { width: 340, height: 740 }, isMobile: true, hasTouch: true }],
    ["desktop", { viewport: { width: 1280, height: 800 } }]]) {
    const page = await (await cockpit.browser.newContext(opts)).newPage();
    const sends = [];
    let toPage, spoken = [], langs = [];
    await page.routeWebSocket(/\/ws$/, (ws) => {
      const up = ws.connectToServer();
      toPage = ws;
      ws.onMessage((m) => { const f = JSON.parse(m); if (f.type === "send") sends.push(f); else up.send(m); });
      up.onMessage((m) => ws.send(m));
    });
    await page.route("**/speak", (r) => { { const b = r.request().postDataJSON(); spoken.push(b.text); langs.push(b.language); }; return r.fulfill({ status: spoken.length === 1 ? 502 : 200, contentType: spoken.length === 1 ? "application/json" : "audio/mpeg", body: spoken.length === 1 ? '{"error":"Speech synthesis failed"}' : "x" }); });
    await openCockpit(page, cockpit);
    await page.evaluate(() => { S.ttsAvailable = true; E.input.value = "why did the cost go up?"; handleSend(); });
    await sleep(500);
    const want = name === "desktop" ? undefined : "phone";
    expect(`${name}: says where it was sent from`, sends.length >= 1 && sends[0].from === want, `from=${sends[0]?.from}`);
    const slot = await page.evaluate(() => activeSlotId);
    for (const m of [{ type: "text_delta", text: REPLY }, { type: "text_done", text: REPLY }, { type: "turn_done" }]) toPage.send(JSON.stringify({ ...m, slot }));
    await sleep(500);
    expect(`${name}: one folded note, no audio made`, await page.locator(".voice-note details:not([open])").count() === 1 && spoken.length === 0, `${spoken.length} audio`);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/note-${name}.png` });
    const box = await page.locator(".voice-note-play").boundingBox();
    expect(`${name}: play is a full tap target`, box && box.height >= 44, `${box?.height}px`);
    await page.locator(".voice-note-play").click();
    await sleep(400);
    expect(`${name}: a failure says so and can be retried`, /Speech synthesis failed/.test(await page.locator(".voice-note").textContent()), await page.locator(".voice-note-play").textContent());
    await page.locator(".voice-note-play").click();
    await page.locator(".voice-note summary").click();
    await sleep(400);
    expect(`${name}: tap speaks the script only`, spoken.length === 2 && spoken[1].startsWith("So, what happened") && !/Cost rose/.test(spoken[1])
      && await page.locator(".voice-note audio").count() === 1, JSON.stringify(spoken[1]));
    expect(`${name}: the note says its language`, langs[1] === "fr", `language=${langs[1]}`);
    const player = await page.locator(".voice-note audio").boundingBox();
    expect(`${name}: the player is usable`, player && player.width >= 220 && player.x >= 0 && player.x + player.width <= opts.viewport.width, `${player?.width}px wide`);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(`${name}: no sideways scroll`, over <= 0, `${over}px`);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/open-${name}.png` });
    await page.context().close();
  }
} finally { await cockpit.stop(); }
if (failures.length) { console.error(`\n${failures.length} failed\n${cockpit.log.slice(-1500)}`); process.exit(1); }
