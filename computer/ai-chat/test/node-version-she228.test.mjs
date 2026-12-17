// SHE-228: the required Node is declared once and checked at boot.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nodeIsRecentEnough, REQUIRED_NODE } from "../lib/node-version.mjs";

test("22.19 and newer pass, older ones do not", () => {
  assert.equal(nodeIsRecentEnough("22.19.0"), true);
  assert.equal(nodeIsRecentEnough("24.1.0"), true);
  assert.equal(nodeIsRecentEnough("22.18.9"), false);
  assert.equal(nodeIsRecentEnough("20.20.2"), false);
});

test("npm, the installer and the cockpit agree on the version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.engines.node, `>=${REQUIRED_NODE.join(".")}`);
  const install = readFileSync(new URL("../../../install.sh", import.meta.url), "utf8");
  assert.match(install, /a > 22 \|\| \(a === 22 && b >= 19\)/);
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.ok(server.startsWith('import "./lib/node-version.mjs";'), "checked before anything else loads");
});

test("the suite ignores a company gateway in the developer's own environment", () => {
  for (const name of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "OPENAI_BASE_URL"]) {
    assert.equal(process.env[name], undefined, name);
  }
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(pkg.scripts.test, /--import \.\/test\/hermetic-env\.mjs/);
});
