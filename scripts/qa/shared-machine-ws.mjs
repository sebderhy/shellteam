// The shell socket half of scripts/qa/shared-machine.sh (SHE-226): a login
// shell must open for the owner and for nobody else.
import { createRequire } from "node:module";

const require = createRequire(new URL("../../computer/ai-chat/", import.meta.url));
const WebSocket = require("ws");
const { CP, SECRET, SESSION } = process.env;
let failed = false;

function knock(headers, label, wantShell) {
  return new Promise((done) => {
    const ws = new WebSocket(`ws://localhost:${CP}/ws/shell`, { headers });
    let out = "";
    let settled = false;
    const finish = (got) => {
      if (settled) return;
      settled = true;
      const ok = got === (wantShell ? "a working shell" : "refused 401");
      if (!ok) failed = true;
      console.log(`${ok ? "ok   " : "FAIL "} ${label}${ok ? "" : ` (got ${got})`}`);
      ws.terminate();
      done();
    };
    ws.on("unexpected-response", (_req, res) => finish(`refused ${res.statusCode}`));
    ws.on("error", (err) => finish(`error ${err.message}`));
    ws.on("message", (m) => {
      out += m.toString();
      if (out.includes("she226-42")) finish("a working shell");
    });
    ws.on("open", () => {
      ws.send(JSON.stringify({ type: "terminal_data", data: "echo she226-$((40+2))\r" }));
      setTimeout(() => finish(wantShell ? "an open socket but no shell output" : "an OPEN socket"), 5000);
    });
  });
}

await knock({}, "no credential", false);
await knock({ Origin: `http://localhost:${CP}` }, "the cockpit's own origin, no credential", false);
await knock({ cookie: SESSION, Origin: `http://localhost:${CP}` }, "a signed-in browser gets a shell", true);
await knock({ "x-shellteam-internal": SECRET }, "the control plane gets a shell", true);
process.exit(failed ? 1 : 0);
