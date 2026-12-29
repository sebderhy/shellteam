// SHE-252: a voice note's audio is kept, so a replay is free; never for a private chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

async function speakBody(payload) {
  process.env.SHELLTEAM_AI_TOKEN ||= "test-token";
  const { handleSpeak } = await import("../../shared/media-handlers.mjs");
  const realFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, init) => { sent = JSON.parse(init.body); return new Response("mp3", { status: 200 }); };
  const req = Readable.from([Buffer.from(JSON.stringify(payload))]);
  try { await handleSpeak(req, { writeHead() { return this; }, setHeader() {}, end() {} }); }
  finally { globalThis.fetch = realFetch; }
  return sent;
}

test("the cockpit passes on a request to keep the audio, and only an explicit one", async () => {
  assert.equal((await speakBody({ text: "Hello there.", keep: true })).keep, true);
  assert.equal("keep" in (await speakBody({ text: "Hello there." })), false);
  assert.equal("keep" in (await speakBody({ text: "Hello there.", keep: "yes" })), false);
});

test("the page asks to keep a voice note, except in a private chat", async () => {
  const fetchSpeech = read("../public/chat.js").match(/    async fetchSpeech\([\s\S]*?\n    \},\n/)[0];
  const bodies = [];
  const chat = new Function("fetch", `return ({ ${fetchSpeech} });`)(async (_u, init) => { bodies.push(JSON.parse(init.body)); return { status: 204 }; });
  await chat.fetchSpeech("x", "fr", { keep: true });
  await chat.fetchSpeech("x", "fr", { keep: false });
  await chat.fetchSpeech("x");
  assert.deepEqual(bodies.map((b) => b.keep), [true, undefined, undefined]);
  assert.match(read("../public/app.js"), /const slot = sessionSlots\.find\(s => s\.id === activeSlotId\);[^]{0,300}keep: !!slot && !slot\.private/);
});

test("the cockpit passes on that the backup voice read it, and its format (SHE-253)", async () => {
  process.env.SHELLTEAM_AI_TOKEN ||= "test-token";
  const { handleSpeak } = await import("../../shared/media-handlers.mjs");
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("wav", { status: 200, headers: { "Content-Type": "audio/wav", "X-Speech-Backup": "1" } });
  let headers;
  try { await handleSpeak(Readable.from([Buffer.from('{"text":"Hello there."}')]), { writeHead(_s, h) { headers = h; return this; }, end() {} }); }
  finally { globalThis.fetch = realFetch; }
  assert.equal(headers["Content-Type"], "audio/wav");
  assert.equal(headers["X-Speech-Backup"], "1");
});
