#!/usr/bin/env node
// Release-QA gate (SHE-255): on a box opened by name on a private network
// (install.sh --lan-host), a report the agent links opens in the side panel, a
// comment on it lands in the message box, and an edit reaches the file.
// Real isolated stack (file server, control plane, cockpit) and real page; the
// agent's reply is played into the socket: no model, no paid call.
//
// Usage: PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs node scripts/qa/lan-host-reports-e2e.mjs
//   CHROME: a Chromium binary. SHOTS: a folder for screenshots.
//   NGINX_BIN, NGINX_MIME: as for install.sh, on a machine without root.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const failures = [];
const expect = (name, ok, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ": " + detail : ""}`); if (!ok) failures.push(name); };

const W = mkdtempSync(join(tmpdir(), "lan-reports-"));
const H = join(W, "home"), state = join(W, "state"), sock = join(W, "files.sock");
for (const d of ["body", "proxy", "fastcgi", "uwsgi", "scgi"]) mkdirSync(join(state, d), { recursive: true });
mkdirSync(join(H, "reports"), { recursive: true });
const report = join(H, "reports/plan.html");
writeFileSync(report, "<!doctype html><meta charset=utf-8><title>Plan</title><h1 id=t>The plan</h1><p id=p>First words</p>");
const [API, CP, GATE, STEEL] = await Promise.all([freePort(), freePort(), freePort(), freePort()]);
const TOKEN = "qa-owner-token-0123456789abcdef0123456789";
writeFileSync(join(W, "nginx.conf"), readFileSync(join(ROOT, "deploy/nginx/shellteam.conf"), "utf8")
  .replaceAll("@HOME@", H).replaceAll("@STATE@", state).replaceAll("@MIME@", process.env.NGINX_MIME || "/etc/nginx/mime.types")
  .replaceAll("@FILES_SOCKET@", sock).replace(/^daemon .*/m, "daemon off;"));
writeFileSync(join(W, "env"), "");
// The control plane fills anything unset from the repo's .env: blank every key,
// so this copy never borrows a real one.
const blank = existsSync(join(ROOT, ".env"))
  ? Object.fromEntries([...readFileSync(join(ROOT, ".env"), "utf8").matchAll(/^([A-Z_]+)=(?!\d+$)/gm)].map((m) => [m[1], ""])) : {};
const env = { ...blank, PATH: process.env.PATH, HOME: H, SHELLTEAM_HOME: H, DATA_DIR: join(W, "data"), SHELLTEAM_ENV_FILE: join(W, "env"),
  SHELLTEAM_SECRETS_FILE: join(W, "secrets.json"), SHELLTEAM_STATE_DIR: state, OWNER_TOKEN: TOKEN,
  SHELLTEAM_AI_TOKEN: "qa-internal-secret-0123456789abcdef", APP_DOMAIN: "devbox", SIBLING_PORT_HOSTS: "devbox,devbox.corp.example",
  OWNER_ID: "owner", OWNER_USERNAME: "owner", API_PORT: String(API), AI_CHAT_PORT: String(CP), BROWSER_GATE_PORT: String(GATE),
  STEEL_PORT: String(STEEL), SHELLTEAM_FILES_SOCKET: sock, MODULES: "", ANTHROPIC_API_KEY: "sk-" + "ant-qa-not-a-real-key" };
let log = "";
const run = (cmd, args, cwd, extra = {}) => {
  const p = spawn(cmd, args, { cwd, env: { ...env, ...extra }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  p.stdout.on("data", (d) => { log += d; }); p.stderr.on("data", (d) => { log += d; });
  return p;
};
const procs = [
  run(process.env.NGINX_BIN || (existsSync("/usr/sbin/nginx") ? "/usr/sbin/nginx" : "nginx"), ["-c", join(W, "nginx.conf")], W),
  run("uv", ["run", "--no-sync", "uvicorn", "api.main:app", "--host", "127.0.0.1", "--port", String(API)], ROOT),
  run(process.execPath, ["server.mjs"], join(ROOT, "computer/ai-chat"), { PORT: String(CP) }),
];
let browser;
try {
  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    up = await Promise.all([fetch(`http://127.0.0.1:${API}/health`), fetch(`http://127.0.0.1:${CP}/healthz`)]).then((r) => r.every((x) => x.ok), () => false);
    if (!up) await sleep(500);
  }
  if (!up) throw new Error(`the isolated stack did not start:\n${log.slice(-3000)}`);
  const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");
  browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}),
    args: ["--host-resolver-rules=MAP devbox 127.0.0.1, MAP devbox.corp.example 127.0.0.1"] });
  for (const [host, width] of [["devbox", 1280], ["devbox.corp.example", 1280], ["devbox", 390]]) {
    const at = `${host} ${width}px`;
    writeFileSync(report, readFileSync(report, "utf8").replace(/<p id=p>.*<\/p>/, "<p id=p>First words</p>"));
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    const page = await context.newPage();
    let toPage;
    await page.routeWebSocket(/\/ws$/, (ws) => {
      const up = ws.connectToServer();
      toPage = ws;
      ws.onMessage((m) => up.send(m));
      up.onMessage((m) => ws.send(m));
    });
    await page.goto(`http://${host}:${API}/health`);
    const status = await page.evaluate(async (token) => (await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) })).status, TOKEN);
    expect(`${at}: signed in`, status === 200, String(status));
    await page.goto(`http://${host}:${API}/#agents`);
    const chat = page.frameLocator("#agents-iframe");
    await chat.locator("#input").waitFor({ timeout: 20000 });
    await sleep(1500);
    const cockpit = page.frames().find((f) => f.url().includes(`:${CP}/`));
    const slot = await cockpit.evaluate(() => activeSlotId);
    const text = `Done: [the plan](http://devbox:${API}/reports/plan.html)`;
    for (const m of [{ type: "text_delta", text }, { type: "text_done", text }, { type: "turn_done" }]) toPage.send(JSON.stringify({ ...m, slot }));
    await sleep(500);
    const tabs = context.pages().length;
    if (!await page.locator("#reportPanel").isVisible()) await chat.locator('#messages a[href*="plan.html"]').first().click({ timeout: 5000 });
    await sleep(1500);
    expect(`${at}: the report opens in the panel, no new tab`, await page.locator("#reportPanel").isVisible() && context.pages().length === tabs);
    const doc = page.frameLocator("#reportFrame");
    expect(`${at}: it shows the report`, await doc.locator("#t").textContent({ timeout: 5000 }).catch(() => "") === "The plan");
    const comment = page.locator("#reportCommentBtn"), edit = page.locator("#reportEditBtn");
    expect(`${at}: Comment and Edit are offered`, await comment.isVisible() && await edit.isVisible());
    if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `lan-${host}-${width}.png`) });
    if (await edit.isVisible()) {
      await edit.click();
      await doc.locator("#p").click();
      await page.keyboard.press("Control+A");
      await page.keyboard.type("Better words");
      await page.keyboard.press("Control+S");
      await sleep(1000);
      expect(`${at}: an edit reaches the file`, readFileSync(report, "utf8").includes("Better words"));
      await comment.click();
      await doc.locator("#t").click();
      await sleep(800);
      expect(`${at}: a comment lands in the chat`, (await chat.locator("body").innerText()).includes("The plan") && await chat.locator('[class*="quote"]:visible').count() > 0);
      if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `lan-${host}-${width}-comment.png`) });
    }
    await context.close();
  }
} finally {
  await browser?.close();
  for (const p of procs) { try { process.kill(-p.pid, "SIGTERM"); } catch (e) { if (e.code !== "ESRCH") throw e; } }
  await sleep(500);
  rmSync(W, { recursive: true, force: true });
}
if (failures.length) { console.log(log.slice(-3000)); process.exit(1); }
console.log("All ok.");
