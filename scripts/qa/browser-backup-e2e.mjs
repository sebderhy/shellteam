// Release check (SHE-232): the backup browser, end to end, with a REAL Browser
// Use browser. Run through scripts/qa/browser-backup-e2e.sh (it starts an
// isolated control plane holding the key). Costs well under a cent.
//
// Steps: a site refuses the stand-in for the box's browser; `backup on`; the
// same site opens on the backup; the owner takes control and the agent is
// refused; `backup off`; the agent is back on the box's browser.
import { spawn } from "node:child_process";
const { createBrowserGate } = await import(new URL("../../computer/ai-chat/lib/browser-gate.mjs", import.meta.url));
const { createBrowserBackups } = await import(new URL("../../computer/ai-chat/lib/browser-backup.mjs", import.meta.url));
const boxWs = process.env.BOX_WS;
const backups = createBrowserBackups();
const gate = createBrowserGate({
  upstream: (chat) => backups.wsFor(chat) || boxWs,
  identify: () => "1",
  backup: (chat, on) => (on ? backups.on(chat) : backups.off(chat)),
});
const gport = await gate.listen(0);
const mcp = spawn(process.env.PW_MCP, ["--cdp-endpoint", `ws://127.0.0.1:${gport}`], { stdio: ["pipe", "pipe", "ignore"] });
let buf = "", id = 0; const waiting = new Map();
mcp.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l); waiting.get(m.id)?.(m); } catch {} } });
const rpc = (method, params) => new Promise((r) => { const i = ++id; waiting.set(i, r); mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n"); });
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
const title = async (url) => {
  let r = await rpc("tools/call", { name: "browser_navigate", arguments: { url } });
  let t = r.result?.content?.[0]?.text || "";
  if (/has been closed/.test(t)) { console.log("   (first command after the switch failed once, as the agent is told; repeating)"); r = await rpc("tools/call", { name: "browser_navigate", arguments: { url } }); t = r.result?.content?.[0]?.text || ""; }
  await new Promise((res) => setTimeout(res, 8000));
  const e = await rpc("tools/call", { name: "browser_evaluate", arguments: { function: "() => document.title + ' | UA ' + navigator.userAgent.slice(13, 60)" } });
  return (e.result?.content?.[0]?.text || "").split("\n").find((l) => l.startsWith('"')) || t.slice(0, 120);
};
const cli = (on) => fetch(`http://127.0.0.1:${gport}/backup`, { method: "POST", body: JSON.stringify({ on }) }).then(async (r) => `${r.status} ${JSON.stringify(await r.json()).slice(0, 110)}`);
console.log("1. OpenTable on the box's browser:   ", await title("https://www.opentable.com/"));
console.log("2. backup on:                       ", await cli(true));
console.log("   live view for the owner:          ", backups.liveUrlFor("1") ? backups.liveUrlFor("1").replace(/\?.*/, "?…") : null);
const onBackup = await title("https://www.opentable.com/");
console.log("3. OpenTable on the backup browser:  ", onBackup);
gate.takeControl();
const refused = await rpc("tools/call", { name: "browser_navigate", arguments: { url: "https://example.com/" } });
const refusedText = (refused.result?.content?.[0]?.text || "").match(/owner has taken control[^.]*/)?.[0];
console.log("4. owner took control, agent tries:  ", refusedText);
gate.handBack();
console.log("5. backup off:                      ", await cli(false));
const back = await title("https://example.com/");
console.log("6. back on the box's browser:        ", back);
const ok = /OpenTable/.test(onBackup) && /owner has taken control/.test(String(refusedText)) && /Example Domain/.test(back);
console.log(ok ? "Backup browser works." : "FAILED");
mcp.kill(); await gate.close(); process.exit(ok ? 0 : 1);
