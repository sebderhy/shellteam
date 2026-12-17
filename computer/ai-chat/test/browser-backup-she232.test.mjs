// SHE-232: one chat can browse in a Browser Use browser (the backup) while
// every other chat, and the gate's rules, stay as they are.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { WebSocketServer } from "ws";
import { createBrowserBackups, BACKUP_ON, BACKUP_OFF } from "../lib/browser-backup.mjs";
import { createBrowserGate } from "../lib/browser-gate.mjs";

// The cockpit reaches the control plane with the box's internal key; a box
// has it in its environment, CI does not (v0.1.70 CI, SHE-247).
process.env.SHELLTEAM_AI_TOKEN = "qa-internal-key";

function fakeControlPlane({ startStatus = 200 } = {}) {
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, opts) => {
    calls.push({ url, method: opts.method });
    if (url.endsWith("/internal/ai/browser-backup")) {
      if (startStatus !== 200) return { ok: false, status: startStatus, json: async () => ({ detail: "No backup browser on this box: add a Browser Use key in Settings to turn it on." }) };
      n += 1;
      return { ok: true, status: 200, json: async () => ({ id: `b-${n}`, ws: `wss://b-${n}.example/devtools/browser/x`, live_url: `https://live.example?b=${n}` }) };
    }
    return { ok: true, status: 200, json: async () => ({ cost_usd: 0.004 }) };
  };
  return { calls, fetchImpl };
}

test("on: a chat gets its own backup browser, others keep the box's", async () => {
  const cp = fakeControlPlane();
  let t = 0;
  const b = createBrowserBackups({ fetchImpl: cp.fetchImpl, now: () => t, maxMinutes: 30 });
  const r = await b.on("3");
  assert.equal(r.ok, true);
  assert.equal(r.message, BACKUP_ON);
  assert.equal(b.wsFor("3"), "wss://b-1.example/devtools/browser/x");
  assert.equal(b.wsFor("4"), null);
  assert.equal(b.liveUrlFor("3"), "https://live.example?b=1");
  // Asking again keeps the same browser (and the same bill).
  await b.on("3");
  assert.equal(cp.calls.filter((c) => c.url.endsWith("/browser-backup")).length, 1);
});

test("off stops it and the chat is back on the box's browser", async () => {
  const cp = fakeControlPlane();
  const b = createBrowserBackups({ fetchImpl: cp.fetchImpl, now: () => 0, maxMinutes: 30 });
  await b.on("3");
  const r = await b.off("3");
  assert.equal(r.message, BACKUP_OFF);
  assert.ok(cp.calls.some((c) => c.url.endsWith("/browser-backup/b-1/stop")));
  assert.equal(b.wsFor("3"), null);
});

test("past its time limit the backup is gone, and says so", async () => {
  const cp = fakeControlPlane();
  let t = 0;
  const b = createBrowserBackups({ fetchImpl: cp.fetchImpl, now: () => t, maxMinutes: 30 });
  await b.on("3");
  t = 30 * 60 * 1000 + 1;
  assert.equal(b.wsFor("3"), null);
});

test("no key: the agent is told to ask the owner instead", async () => {
  const cp = fakeControlPlane({ startStatus: 409 });
  const b = createBrowserBackups({ fetchImpl: cp.fetchImpl, now: () => 0, maxMinutes: 30 });
  const r = await b.on("3");
  assert.equal(r.ok, false);
  assert.match(r.message, /Settings/);
  assert.match(r.message, /shellteam-browser ask/);
});

test("the agent never sees where the backup browser is", () => {
  assert.doesNotMatch(BACKUP_ON, /wss?:|https?:/);
});

test("the gate sends one chat to its backup and keeps refusing while the owner has control", async () => {
  // Two fake browsers that say which one they are.
  const browsers = await Promise.all(["box", "backup"].map((name) => new Promise((resolve) => {
    const srv = http.createServer();
    const wss = new WebSocketServer({ server: srv });
    wss.on("connection", (ws) => ws.on("message", (m) => { const { id } = JSON.parse(m); ws.send(JSON.stringify({ id, result: { browser: name } })); }));
    srv.listen(0, "127.0.0.1", () => resolve({ srv, wss, url: `ws://127.0.0.1:${srv.address().port}` }));
  })));
  const routes = { 7: `${browsers[1].url}/devtools/browser/abc` };
  const gate = createBrowserGate({ upstream: (chat) => routes[chat] || browsers[0].url, identify: () => chatNow });
  let chatNow = "7";
  const port = await gate.listen(0);
  const { WebSocket } = await import("ws");
  const ask = (id) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    ws.on("open", () => ws.send(JSON.stringify({ id, method: "Browser.getVersion" })));
    ws.on("message", (m) => { resolve(JSON.parse(m)); ws.close(); });
  });
  assert.equal((await ask(1)).result.browser, "backup");
  chatNow = "8";
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await ask(2)).result.browser, "box");
  chatNow = "7";
  gate.takeControl();
  assert.match((await ask(3)).error.message, /owner has taken control/);
  await gate.close();
  for (const b of browsers) { b.wss.close(); b.srv.close(); }
});

test("the server wires it: gate upstream per chat, the status carries the live view", () => {
  const src = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(src, /upstream: \(chat\) => browserBackups\.wsFor\(chat\) \|\| `ws:\/\/127\.0\.0\.1:\$\{STEEL_PORT\}`/);
  assert.match(src, /backup: chat \? browserBackups\.liveUrlFor\(chat\) : null/);
  const gate = readFileSync(new URL("../lib/browser-gate.mjs", import.meta.url), "utf8");
  assert.match(gate, /req\.url === "\/backup"/);
});
