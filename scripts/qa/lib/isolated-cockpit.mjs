// An isolated cockpit and a real Chromium for page-level release gates.
//
// The cockpit runs on a free port with a throwaway HOME and every credential
// set EMPTY, so it never touches the owner's state. A fake Anthropic key opens
// the composer; any agent turn it starts fails at sign-in, so nothing is billed.
//
// PLAYWRIGHT_CORE: path to playwright-core's index.mjs (default: resolve it).
// CHROME: a Chromium binary (default: Playwright's own).
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EMPTY = ["OWNER_TOKEN", "SHELLTEAM_AI_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "FIREWORKS_API_KEY",
  "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "OPENAI_BASE_URL", "ELEVENLABS_API_KEY", "BROWSER_USE_API_KEY"];

export async function startIsolatedCockpit(name) {
  const port = await new Promise((r) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); });
  });
  const HOME = mkdtempSync(join(tmpdir(), `${name}-`));
  const cockpit = { port, HOME, log: "", url: `http://127.0.0.1:${port}/` };
  const server = spawn(process.execPath, [join(ROOT, "computer/ai-chat/server.mjs")], {
    env: { ...process.env, ...Object.fromEntries(EMPTY.map((k) => [k, ""])),
      ANTHROPIC_API_KEY: "sk-" + "ant-qa-not-a-real-key", HOME, PORT: String(port), AI_CHAT_HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => { cockpit.log += d; });
  server.stderr.on("data", (d) => { cockpit.log += d; });
  const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");
  cockpit.browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  cockpit.stop = async () => {
    await cockpit.browser.close();
    server.kill("SIGKILL");
    rmSync(HOME, { recursive: true, force: true });
  };
  await sleep(2500);
  return cockpit;
}

/** Open the cockpit page and wait until its composer is usable. */
export async function openCockpit(page, cockpit) {
  await page.goto(cockpit.url);
  await page.locator("#input").waitFor({ timeout: 20000 });
  await sleep(1500);
}
