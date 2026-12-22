/**
 * SHE-248: on a box reached by name on a private network (install.sh --lan-host),
 * there is no TLS proxy: the dashboard answers at http://<name>:<API_PORT>/.
 * File links the cockpit builds pointed at https://<name>/…, which leads nowhere.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { appDomainIsDirect } from "../lib/request-gate.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = readFileSync(join(root, "public/app.js"), "utf8");

function fileBaseUrlWith(BOX, location) {
  const src = app.match(/function fileBaseUrl\(\) \{[\s\S]*?\n\}/);
  assert.ok(src, "app.js defines fileBaseUrl");
  return new Function("BOX", "location", `${src[0]}\nreturn fileBaseUrl();`)(BOX, location);
}

test("a --lan-host name is reached directly; a domain is behind its TLS proxy", () => {
  const env = { APP_DOMAIN: "devbox", SIBLING_PORT_HOSTS: "devbox,devbox.corp.example" };
  assert.equal(appDomainIsDirect(env), true);
  assert.equal(appDomainIsDirect({ APP_DOMAIN: "localhost" }), true);
  assert.equal(appDomainIsDirect({}), true);
  assert.equal(appDomainIsDirect({ APP_DOMAIN: "box.example.com" }), false);
});

test("file links on a --lan-host box use plain HTTP and the dashboard's port", () => {
  const BOX = { appDomain: "devbox", apiPort: 8080, direct: true };
  assert.equal(fileBaseUrlWith(BOX, { protocol: "http:", hostname: "devbox" }), "http://devbox:8080");
  const domain = { appDomain: "box.example.com", apiPort: 8000, direct: false };
  assert.equal(fileBaseUrlWith(domain, { protocol: "https:", hostname: "owner-3456.box.example.com" }), "https://box.example.com");
});

test("/api/box tells the page whether the box is reached directly", () => {
  const server = readFileSync(join(root, "server.mjs"), "utf8");
  const box = server.slice(server.indexOf('if (req.url === "/api/box")'));
  assert.match(box.slice(0, 1200), /direct: appDomainIsDirect\(process\.env\)/);
});
