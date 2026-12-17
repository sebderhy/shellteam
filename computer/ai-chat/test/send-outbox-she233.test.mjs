/**
 * SHE-233 — a message sent while the phone's connection is down was lost.
 *
 * The phone drops its connection to the box many times an hour. The page wrote
 * a message to whatever socket it had and showed it as sent: on a closed,
 * still-opening or silently dead socket the message vanished. On 24 Nov the
 * owner's question to an agent never reached the box, and nothing told him.
 *
 * Pinned here, against the REAL cockpit server over a real WebSocket:
 *   - the box confirms every message it takes (`send_ack` with its id);
 *   - a resend of the same id (the page resends on every reconnect until it is
 *     confirmed) is confirmed again and lands in the chat once, not twice.
 * And for the page's outbox (public/outbox.js):
 *   - a message stays kept until confirmed, across a reload (storage);
 *   - an old one is never sent on its own: it goes back to the owner.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import WebSocket from "ws";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, "..", "server.mjs");

let HOME, port, child, logBuf = "";

const freePort = () => new Promise((res) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); });
});

function open(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      const inbox = [];
      ws.on("message", (d) => { try { inbox.push(JSON.parse(d)); } catch {} });
      ws.once("open", () => resolve({ ws, inbox }));
      ws.once("error", () => {
        ws.terminate();
        if (Date.now() > deadline) reject(new Error(`server never accepted a socket\n${logBuf}`));
        else setTimeout(tryOnce, 150);
      });
    };
    tryOnce();
  });
}

async function waitFor(inbox, pred, what, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = inbox.find(pred);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`no ${what} within ${ms} ms; got ${inbox.map((m) => m.type).join(",")}\n${logBuf}`);
}

before(async () => {
  HOME = mkdtempSync(join(tmpdir(), "st-she233-"));
  port = await freePort();
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, HOME, PORT: String(port), AI_CHAT_HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => { logBuf += d; });
  child.stderr.on("data", (d) => { logBuf += d; });
});

after(() => {
  if (child) child.kill("SIGKILL");
  if (HOME) rmSync(HOME, { recursive: true, force: true });
});

test("the box confirms a message, and a resend of it lands once", async () => {
  const a = await open();
  const status = await waitFor(a.inbox, (m) => m.type === "status" && m.slots?.length, "status with a chat");
  const slot = status.slots[0].id;
  const id = "she233-0001-abcdef";
  const text = "Do not deploy to prod (she233)";

  a.ws.send(JSON.stringify({ type: "send", id, slot, content: text }));
  await waitFor(a.inbox, (m) => m.type === "send_ack" && m.id === id, "send_ack");

  // The confirmation was lost with the connection: the page resends on reconnect.
  a.ws.terminate();
  const b = await open();
  b.ws.send(JSON.stringify({ type: "send", id, slot, content: text }));
  await waitFor(b.inbox, (m) => m.type === "send_ack" && m.id === id, "send_ack for the resend");
  b.ws.terminate();

  const c = await open();
  const hist = await waitFor(c.inbox, (m) => m.type === "history" && m.slot === slot, "history");
  const copies = hist.messages.filter((m) => m.type === "user_message" && m.content === text);
  assert.equal(copies.length, 1, "the resent message must land in the chat exactly once");
  c.ws.terminate();
});

test("a message for a closed chat is answered with its id, so the page stops resending it", async () => {
  const a = await open();
  await waitFor(a.inbox, (m) => m.type === "status", "status");
  const id = "she233-0002-abcdef";
  a.ws.send(JSON.stringify({ type: "send", id, slot: 987654, content: "for a closed chat" }));
  const gone = await waitFor(a.inbox, (m) => m.type === "slot_gone", "slot_gone");
  assert.equal(gone.id, id);
  a.ws.terminate();
});

// --- the page's outbox --------------------------------------------------------

function loadOutbox() {
  const ctx = {};
  vm.runInNewContext(readFileSync(join(HERE, "..", "public", "outbox.js"), "utf8") + "\nthis.Outbox = Outbox;", ctx);
  return ctx.Outbox;
}

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

test("a message stays kept until confirmed, also across a reload", () => {
  const Outbox = loadOutbox();
  const storage = memoryStorage();
  let n = 0;
  const box = Outbox.create({ storage, now: () => 1000, newId: () => `id-${++n}-xxxxxxxx` });
  const id = box.add({ type: "send", slot: 3, content: "hello" }, "hello");
  assert.equal(box.take(true).send[0].frame.id, id, "the frame carries its id");

  const reloaded = Outbox.create({ storage, now: () => 2000, newId: () => "unused-xxxxxxxx" });
  assert.equal(reloaded.size, 1, "a reload keeps it");
  assert.equal(reloaded.ack(id), true);
  assert.equal(reloaded.size, 0);
  assert.equal(Outbox.create({ storage, newId: () => "x" }).size, 0, "a confirmed message is gone for good");
});

test("an old message is never sent on its own: it goes back to the owner", () => {
  const Outbox = loadOutbox();
  let t = 0;
  const box = Outbox.create({ storage: memoryStorage(), now: () => t, newId: () => "old-xxxxxxxx" });
  box.add({ type: "send", slot: 1, content: "Vas-y déploie" }, "Vas-y déploie");
  t = Outbox.STALE_MS + 1;
  const { send, stale } = box.take(true);
  assert.equal(send.length, 0);
  assert.equal(stale[0].display, "Vas-y déploie");
  assert.equal(box.size, 0);
});

// SHE-234: the page was newer than the cockpit (pushed, not yet restarted).
// The old cockpit never confirms; the page reconnected every ~12 s and sent
// one message 13 times. Every reconnect is a take(); count what goes out.
function sendsOverReconnects(confirms, reconnects = 60) {
  const Outbox = loadOutbox();
  let t = 0;
  const box = Outbox.create({ storage: memoryStorage(), now: () => t, newId: () => "loop-xxxxxxxx" });
  box.add({ type: "send", slot: 1, content: "x" }, "x");
  let sent = 0, handedBack = 0;
  for (let i = 0; i < reconnects; i++) {
    const { send, stale } = box.take(confirms); // nobody ever acks
    sent += send.length;
    handedBack += stale.length;
    t += 12_000;
  }
  return { sent, handedBack, Outbox };
}

test("SHE-234: to a cockpit that does not confirm, a message is sent exactly once", () => {
  const { sent, handedBack } = sendsOverReconnects(false);
  assert.equal(sent, 1);
  assert.equal(handedBack, 0, "nothing to hand back: it was sent the old way");
});

test("SHE-234: to a cockpit that confirms but never answers, at most MAX_TRIES sends, then back to the owner", () => {
  const { sent, handedBack, Outbox } = sendsOverReconnects(true);
  assert.equal(Outbox.MAX_TRIES, 3);
  assert.equal(sent, 3);
  assert.equal(handedBack, 1);
});

test("SHE-234: the cockpit says it confirms, and remembers what it took across a restart", async () => {
  const a = await open();
  const status = await waitFor(a.inbox, (m) => m.type === "status" && m.slots?.length, "status");
  assert.equal(status.confirmsSends, true);
  const slot = status.slots[0].id;
  const id = "she234-restart-abcdef";
  const text = "taken just before a restart (she234)";
  a.ws.send(JSON.stringify({ type: "send", id, slot, content: text }));
  await waitFor(a.inbox, (m) => m.type === "send_ack" && m.id === id, "send_ack");
  a.ws.terminate();

  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, HOME, PORT: String(port), AI_CHAT_HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => { logBuf += d; });
  child.stderr.on("data", (d) => { logBuf += d; });

  // A chat with no agent run keeps no history across a restart, so the proof
  // is the cockpit's own word: the resend was recognised, not taken again.
  const logBefore = logBuf.length;
  const b = await open();
  await waitFor(b.inbox, (m) => m.type === "status", "status after restart");
  b.ws.send(JSON.stringify({ type: "send", id, slot, content: text }));
  await waitFor(b.inbox, (m) => m.type === "send_ack" && m.id === id, "send_ack after restart");
  b.ws.terminate();
  assert.match(logBuf.slice(logBefore), new RegExp(`send ${id} for slot ${slot} already taken`));
});

test("SHE-234: the page never assumes the cockpit confirms, and sends only through the outbox's count", () => {
  const app = readFileSync(join(HERE, "..", "public", "app.js"), "utf8");
  assert.match(app, /S\.serverConfirms = msg\.confirmsSends === true/, "only the cockpit's own word turns resending on");
  assert.match(app, /outbox\.take\(confirms\)/, "every send of a kept message goes through the counted take()");
  assert.equal((app.match(/JSON\.stringify\(entry\.frame\)/g) || []).length, 1, "one place sends a kept message");
});

test("the page sends through the outbox, not straight to the socket", () => {
  const app = readFileSync(join(HERE, "..", "public", "app.js"), "utf8");
  assert.doesNotMatch(app, /S\.ws\?\.send\(JSON\.stringify\(\{ type: 'send'/, "a raw send can still vanish");
  const html = readFileSync(join(HERE, "..", "public", "index.html"), "utf8");
  assert.match(html, /<script src="\/outbox\.js"><\/script>[\s\S]*<script src="\/app\.js">/);
});
