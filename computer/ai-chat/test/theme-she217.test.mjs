// SHE-217: the light theme. One script, frontend/static/theme.js, runs first
// on every ShellTeam screen and sets <html data-theme>. The choice ("device",
// the default, "light" or "dark") is a cookie every ShellTeam address reads.
//
// Run: node --test computer/ai-chat/test/theme-she217.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, lstatSync, readlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = (rel) => fileURLToPath(new URL(`../../../${rel}`, import.meta.url));
const read = (rel) => readFileSync(root(rel), "utf8");
const SRC = read("frontend/static/theme.js");

/** Run theme.js in a stand-in page. Returns the page and its controls. */
function page({ cookie = "", deviceLight = false, hostname = "seb.example.com", protocol = "https:" } = {}) {
  const media = { matches: deviceLight, listeners: [], addEventListener(_, f) { this.listeners.push(f); } };
  const docListeners = {};
  const winListeners = {};
  const written = [];
  const root = { dataset: {}, style: {} };
  const document = {
    documentElement: root,
    hidden: false,
    get cookie() { return cookie; },
    set cookie(v) { written.push(v); cookie = v.split(";")[0]; },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(t, f) { (docListeners[t] ||= []).push(f); },
    dispatchEvent: () => true,
  };
  const window = {
    matchMedia: () => media,
    addEventListener(t, f) { (winListeners[t] ||= []).push(f); },
  };
  window.document = document;
  const ctx = { window, document, location: { hostname, protocol }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } } };
  vm.runInNewContext(SRC, ctx);
  return {
    theme: () => root.dataset.theme,
    api: window.ShellTeamTheme,
    written,
    setDevice(light) { media.matches = light; media.listeners.forEach((f) => f()); },
    message(data) { (winListeners.message || []).forEach((f) => f({ data })); },
    setCookieElsewhere(v) { cookie = v; },
  };
}

test("with no choice, the theme follows the device, live", () => {
  const p = page({ deviceLight: false });
  assert.equal(p.api.choice(), "device");
  assert.equal(p.theme(), "dark");
  p.setDevice(true);
  assert.equal(p.theme(), "light");
});

test("an explicit choice wins over the device", () => {
  const p = page({ cookie: "x=1; shellteam_theme=light", deviceLight: false });
  assert.equal(p.theme(), "light");
  p.setDevice(false);
  assert.equal(p.theme(), "light", "the device no longer decides");
  const d = page({ cookie: "shellteam_theme=dark", deviceLight: true });
  assert.equal(d.theme(), "dark");
});

test("an unknown cookie value means the default", () => {
  assert.equal(page({ cookie: "shellteam_theme=neon", deviceLight: true }).theme(), "light");
});

test("the choice is stored for the host and its subdomains (the cockpit, the files)", () => {
  const p = page({ hostname: "seb.example.com" });
  p.api.set("light");
  assert.match(p.written[0], /^shellteam_theme=light; Path=\/; Max-Age=31536000; SameSite=Lax; Secure; Domain=seb\.example\.com$/);
  assert.equal(p.theme(), "light");
});

test("a localhost or bare-IP box stores it host-only (cookies ignore ports)", () => {
  for (const hostname of ["localhost", "127.0.0.1", "203.0.113.7"]) {
    const p = page({ hostname, protocol: "http:" });
    p.api.set("dark");
    assert.doesNotMatch(p.written[0], /Domain=|Secure/, hostname);
  }
});

test("a framed screen looks again when the dashboard says the choice changed", () => {
  const p = page({ deviceLight: false });
  assert.equal(p.theme(), "dark");
  p.setCookieElsewhere("shellteam_theme=light");     // written by the dashboard
  p.message({ source: "someone-else", kind: "theme" });
  assert.equal(p.theme(), "dark", "only the dashboard's message counts");
  p.message({ source: "shellteam-dashboard", kind: "theme" });
  assert.equal(p.theme(), "light");
});

test("set() refuses a value that is not a choice", () => {
  assert.throws(() => page().api.set("neon"), /unknown theme/);
});

test("every ShellTeam screen loads theme.js first in its <head>", () => {
  const screens = {
    "frontend/dashboard.html": "/static/theme.js", "frontend/terminal.html": "/static/theme.js",
    "frontend/browser.html": "/static/theme.js", "frontend/reports.html": "/static/theme.js",
    "frontend/knowledge.html": "/static/theme.js", "frontend/apps.html": "/static/theme.js",
    "computer/ai-chat/public/index.html": "/theme.js", "computer/file-editor.html": "theme.js",
  };
  for (const [file, src] of Object.entries(screens)) {
    const html = read(file);
    const head = html.slice(html.indexOf("<head"), html.indexOf("</head>"));
    const at = head.indexOf(`<script src="${src}"></script>`);
    assert.ok(at > 0, `${file} loads ${src}`);
    const firstStyle = head.search(/<link rel="stylesheet"|<style/);
    assert.ok(firstStyle < 0 || at < firstStyle, `${file}: before any style, so the first paint has the theme`);
  }
  const link = root("computer/ai-chat/public/theme.js");
  assert.ok(lstatSync(link).isSymbolicLink(), "the cockpit serves the same file, not a copy");
  assert.equal(readlinkSync(link), "../../../frontend/static/theme.js");
  assert.match(read("install.sh"), /install -m 0644 "\$REPO\/frontend\/static\/theme\.js" "\$STATE\/file-editor\/theme\.js"/);
});

test("both palettes define the light theme, and amber text turns to ink there", () => {
  for (const [file, ink] of [["computer/ai-chat/public/styles.css", "--accent-text: #1c1915"], ["frontend/static/tokens.css", "--brand-text:      #1c1915"], ["computer/file-editor.html", "--accent-text: #1c1915"]]) {
    const css = read(file);
    assert.match(css, /:root\[data-theme="light"\]/, file);
    assert.ok(css.includes(ink), `${file}: amber text is ink in the light theme`);
  }
  // Amber is never used as text directly: always through the -text variable.
  for (const file of ["computer/ai-chat/public/styles.css", "computer/ai-chat/public/projects.css", "frontend/dashboard.html"]) {
    assert.doesNotMatch(read(file), /(^|[^-])color:\s*var\(--(accent|brand)(-hover)?\)/m, file);
  }
});

test("Settings offers the three choices", () => {
  const html = read("frontend/dashboard.html");
  for (const c of ["device", "light", "dark"]) assert.match(html, new RegExp(`data-theme-choice="${c}"`));
  assert.match(html, />Match my device</);
  assert.match(html, /window\.ShellTeamTheme\.set\(btn\.dataset\.themeChoice\)/);
});
