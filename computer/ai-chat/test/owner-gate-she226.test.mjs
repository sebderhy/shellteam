// SHE-226: on a machine other people can log in to, loopback is not private.
// The cockpit checks a credential on its own socket: the control plane's
// secret header, or a sign-in the control plane confirms.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createOwnerGate, ownerGateFromEnv } from "../lib/owner-gate.mjs";

const SECRET = "s".repeat(43);
const req = (headers = {}) => ({ headers });

function gate({ answers = {}, ownerTokenSet = true, secret = SECRET, clock = { t: 0 } } = {}) {
  const calls = [];
  const g = createOwnerGate({
    ownerTokenSet,
    internalSecret: secret,
    apiPort: 8000,
    now: () => clock.t,
    fetchImpl: async (url, { headers }) => {
      calls.push({ url, headers });
      const key = headers.cookie || headers.authorization || "";
      if (answers[key] === "down") throw new Error("ECONNREFUSED");
      return { status: answers[key] ?? 401 };
    },
  });
  return { g, calls, clock };
}

test("another local account with no credential is refused", async () => {
  const { g, calls } = gate();
  assert.deepEqual(await g.check(req()), { ok: false, status: 401 });
  assert.equal(calls.length, 0, "nothing to ask the control plane about");
});

test("the control plane's secret header opens the door, a wrong one does not", async () => {
  const { g, calls } = gate();
  assert.equal((await g.check(req({ "x-shellteam-internal": SECRET }))).ok, true);
  assert.equal((await g.check(req({ "x-shellteam-internal": "s".repeat(42) + "x" }))).ok, false);
  assert.equal((await g.check(req({ "x-shellteam-internal": "short" }))).ok, false);
  assert.equal(calls.length, 0);
});

test("a browser reaching the cockpit directly is checked by the control plane", async () => {
  const { g, calls } = gate({ answers: { "shellteam_token=live": 200 } });
  assert.equal((await g.check(req({ cookie: "shellteam_token=live" }))).ok, true);
  assert.equal(calls[0].url, "http://127.0.0.1:8000/api/auth/session");
  assert.deepEqual(await g.check(req({ cookie: "shellteam_token=stolen" })), { ok: false, status: 401 });
});

test("a Bearer token is checked the same way", async () => {
  const { g } = gate({ answers: { "Bearer master": 200 } });
  assert.equal((await g.check(req({ authorization: "Bearer master" }))).ok, true);
  assert.equal((await g.check(req({ authorization: "Bearer nope" }))).ok, false);
});

test("a confirmed sign-in is remembered briefly, a refusal never", async () => {
  const { g, calls, clock } = gate({ answers: { "shellteam_token=live": 200 } });
  await g.check(req({ cookie: "shellteam_token=live" }));
  await g.check(req({ cookie: "shellteam_token=live" }));
  assert.equal(calls.length, 1);
  clock.t += 31_000; // a revoked session stops working within half a minute
  await g.check(req({ cookie: "shellteam_token=live" }));
  assert.equal(calls.length, 2);
  await g.check(req({ cookie: "shellteam_token=bad" }));
  await g.check(req({ cookie: "shellteam_token=bad" }));
  assert.equal(calls.length, 4);
});

test("control plane unreachable: refused, and said so", async () => {
  const { g } = gate({ answers: { "shellteam_token=live": "down" } });
  assert.deepEqual(await g.check(req({ cookie: "shellteam_token=live" })), { ok: false, status: 503 });
});

test("no OWNER_TOKEN: localhost-trust mode, like the control plane", async () => {
  const { g } = gate({ ownerTokenSet: false });
  assert.equal((await g.check(req())).ok, true);
});

test("an empty secret never matches an empty header", async () => {
  const { g } = gate({ secret: "" });
  assert.equal((await g.check(req({ "x-shellteam-internal": "" }))).ok, false);
});

test("the server gates every request and every socket, before anything else", () => {
  const src = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  // The gate is built before the master token leaves the environment.
  assert.ok(src.indexOf("ownerGateFromEnv()") < src.indexOf("scrubMasterToken();"));
  const http = src.slice(src.indexOf("async function handleRequest("));
  assert.ok(http.indexOf("ownerGate.check(req)") < http.indexOf("proxyBrowserHttp(req, res)"));
  const up = src.slice(src.indexOf('server.on("upgrade"'));
  assert.ok(up.indexOf("ownerGate.check(req)") < up.indexOf("handleUpgrade("));
});

test("the file API takes the control plane's secret, never a mere sign-in", async () => {
  const { g } = gate({ answers: { "shellteam_token=live": 200 } });
  assert.equal(g.isControlPlane(req({ "x-shellteam-internal": SECRET })), true);
  assert.equal(g.isControlPlane(req({ cookie: "shellteam_token=live" })), false);
  const src = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  const api = src.slice(src.indexOf("function handleFileAPI("));
  assert.match(api, /x-forwarded-by"\] !== "control-plane" \|\| !ownerGate\.isControlPlane\(req\)/);
  assert.ok(!src.includes('"nginx"'), "the marker any loopback client could send is gone");
});

test("a box other machines reach by name never runs without a token (SHE-228)", () => {
  assert.throws(() => ownerGateFromEnv({ SIBLING_PORT_HOSTS: "devbox" }), /OWNER_TOKEN is empty/);
  assert.ok(ownerGateFromEnv({ SIBLING_PORT_HOSTS: "devbox", OWNER_TOKEN: "t".repeat(40), SHELLTEAM_AI_TOKEN: "s".repeat(40) }));
  assert.ok(ownerGateFromEnv({})); // a laptop with no token: localhost-trust, as before
});
