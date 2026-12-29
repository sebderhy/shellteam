// SHE-249: the mic's recording is sent as dictation (hesitations left out), in a
// format this browser can record, and labelled as what it really is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";

const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../public/app.js"), "utf8");
const picker = app.match(/const RECORDING_TYPES = [\s\S]*?\nfunction recordingName\([\s\S]*?\n\}\n/);
assert.ok(picker, "app.js must define the recording format helpers");
const load = (supported) => new Function("MediaRecorder", `${picker[0]} return { recordingType, recordingName };`)(
  { isTypeSupported: (t) => supported.includes(t) });

test("webm where the browser records it, mp4 where it does not", () => {
  assert.equal(load(["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]).recordingType(), "audio/webm;codecs=opus");
  assert.equal(load(["audio/mp4"]).recordingType(), "audio/mp4");
  assert.equal(load([]).recordingType(), "", "no known format: the browser picks its own");
});

test("the file is named after what was recorded", () => {
  const { recordingName } = load([]);
  assert.equal(recordingName("audio/webm;codecs=opus"), "voice.webm");
  assert.equal(recordingName("audio/mp4"), "voice.mp4");
  assert.equal(recordingName("audio/ogg;codecs=opus"), "voice.ogg");
});

test("the cockpit tells the control plane it is dictation", async () => {
  process.env.SHELLTEAM_AI_TOKEN ||= "test-token";
  const { handleTranscribe } = await import("../../shared/media-handlers.mjs");
  const boundary = "XX";
  const req = Readable.from([Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.mp4"\r\nContent-Type: audio/mp4\r\n\r\nAUDIO\r\n--${boundary}--\r\n`)]);
  req.headers = { "content-type": `multipart/form-data; boundary=${boundary}` };
  let sent, status, answer;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent = await new Response(init.body, { headers: init.headers }).formData();
    return new Response(JSON.stringify({ text: "hi" }), { status: 200 });
  };
  try {
    await handleTranscribe(req, { writeHead(s) { status = s; return this; }, setHeader() {}, end(b) { answer = b; } });
  } finally { globalThis.fetch = realFetch; }
  assert.equal(status, 200);
  assert.equal(JSON.parse(answer).text, "hi");
  assert.equal(sent.get("dictation"), "true");
  assert.equal(sent.get("file").name, "voice.mp4");
  assert.equal(await sent.get("file").text(), "AUDIO");
});
