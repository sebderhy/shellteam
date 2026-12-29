/**
 * On a box opened by name on a private network (install.sh --lan-host), a
 * report must open in the side panel: that is where Comment and Edit live. The
 * check took "this box" from the parent domain of the cockpit's host, so a
 * short name matched nothing, and a full name matched the whole company network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

function panelAt(hostname, BOX = { appDomain: "devbox", apiPort: 8080, direct: true }) {
  const base = app.match(/function fileBaseUrl\(\) \{[\s\S]*?\n\}/)[0];
  const start = app.indexOf("const ReportPanel = {");
  const panel = app.slice(start, app.indexOf("\n};", start) + 3);
  const posted = [];
  const window = { parent: { postMessage: (m) => posted.push(m) } };
  const ctx = { URL, console, window, BOX, location: new URL(`http://${hostname}:3456/`) };
  vm.createContext(ctx);
  return { rp: vm.runInContext(`${base}\n${panel}\nReportPanel;`, ctx), posted };
}

test("a report opens in the panel on a short name and on a full name", () => {
  assert.equal(panelAt("devbox").rp.isBoxReport("http://devbox:8080/reports/a.html"), true);
  assert.equal(panelAt("devbox.corp.example").rp.isBoxReport("http://devbox.corp.example:8080/reports/a.html"), true);
});

test("the panel loads it from the address the owner is signed in on", () => {
  // The agent writes the box's main name; the sign-in belongs to the name in use.
  // Links written before SHE-248 are https without a port, where nothing answers.
  for (const [here, href] of [
    ["devbox.corp.example", "http://devbox:8080/reports/a.html?x=1#s"],
    ["devbox.corp.example", "https://devbox/reports/a.html?x=1#s"],
    ["devbox", "https://devbox/reports/a.html?x=1#s"],
  ]) {
    const { rp, posted } = panelAt(here);
    assert.equal(rp.isBoxReport(href), true, href);
    rp.show(href);
    assert.equal(posted[0].url, `http://${here}:8080/reports/a.html?x=1#s`);
  }
});

test("other machines, other ports and other files stay out of the panel", () => {
  for (const here of ["devbox", "devbox.corp.example"]) {
    const { rp } = panelAt(here);
    for (const href of [
      "http://otherbox:8080/reports/a.html",
      "http://wiki.corp.example/page.html",
      "http://wiki.corp.example/",
      `http://${here}:3000/index.html`,
      `http://${here}:3456/`,
      `http://${here}:8080/reports/a.md`,
    ]) assert.equal(rp.isBoxReport(href), false, `${href} from ${here}`);
  }
});
