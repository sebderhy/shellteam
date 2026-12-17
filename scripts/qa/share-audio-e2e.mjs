#!/usr/bin/env node
// Release-QA gate (SHE-236): a recording shared from the phone is attached,
// uploaded ONCE, and a dropped upload keeps the file in the message box.
//
// On 29 Nov 2026 a long recording shared to ShellTeam failed: the page sent
// the whole file twice at once (attach + write it out), the phone dropped both,
// and the failed upload removed the file. The share was already cleared from
// the phone, so it was gone.
//
// The real page in a real Chromium, against an isolated cockpit. The share is
// handed to the page the way the dashboard hands it (attachShared); /upload is
// cut once, as the phone cut it, then let through. No model, no paid call.
//
// Usage: PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs node scripts/qa/share-audio-e2e.mjs
import { startIsolatedCockpit, openCockpit, sleep } from "./lib/isolated-cockpit.mjs";

const cockpit = await startIsolatedCockpit("share-audio-e2e");
const failures = [];
const expect = (name, ok, detail) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${detail}`); if (!ok) failures.push(name); };

try {
  const page = await cockpit.browser.newPage({ viewport: { width: 390, height: 844 } });
  const hits = { upload: 0, transcribe: 0 };
  let cutNext = true;
  await page.route(/\/(upload|transcribe)$/, async (route) => {
    const kind = route.request().url().endsWith("/upload") ? "upload" : "transcribe";
    hits[kind]++;
    if (kind === "upload" && cutNext) { cutNext = false; return route.abort("connectionreset"); }
    return route.continue();
  });
  await openCockpit(page, cockpit);

  await page.evaluate(() => {
    S.sttAvailable = true; // a box with a voice key: where the old page wrote the note out
    const bytes = new Uint8Array(64 * 1024).fill(7);
    attachShared({ files: [new File([bytes], "meeting.m4a", { type: "audio/mp4" })], text: "" });
  });
  await sleep(1500);
  if (process.env.SHOTS) for (const w of [390, 340]) {
    await page.setViewportSize({ width: w, height: 844 });
    await page.screenshot({ path: `${process.env.SHOTS}/share-retry-${w}.png` });
  }
  const afterCut = await page.$$eval("#imagePreviews .file-thumb", (els) => els.map((e) => ({ text: e.textContent, cls: e.className })));
  expect("cut upload keeps the file", afterCut.length === 1 && /failed/.test(afterCut[0].cls),
    `${afterCut.length} chip(s) after the phone cut the upload: ${JSON.stringify(afterCut)}`);

  // Sending now must refuse, not go without the recording.
  await page.locator("#input").fill("here is the recording");
  await page.locator("#input").press("Enter");
  await sleep(300);
  const stillThere = await page.locator("#input").inputValue();
  expect("send refused while not uploaded", stillThere === "here is the recording", `message box after Enter: ${JSON.stringify(stillThere)}`);

  await page.locator("#imagePreviews .file-thumb.failed span").click().catch(() => {});
  await sleep(1500);
  const afterRetry = await page.$$eval("#imagePreviews .file-thumb", (els) => els.map((e) => e.className));
  expect("tap retries and it uploads", afterRetry.length === 1 && !/failed|uploading/.test(afterRetry[0]),
    `chip after retry: ${JSON.stringify(afterRetry)}`);

  expect("uploaded once per try, never written out in the page", hits.transcribe === 0 && hits.upload === 2,
    `${hits.upload} upload(s) (cut + retry = 2), ${hits.transcribe} transcription(s) (must be 0)`);
  await page.close();
} finally {
  await cockpit.stop();
}
if (failures.length) { console.error(`\n${failures.length} failed\n--- cockpit log tail ---\n${cockpit.log.slice(-2000)}`); process.exit(1); }
