// SHE-227: a home folder shared by two machines (NFS) made a second cockpit
// resume the first machine's running tasks on the wrong machine, and both
// rewrote one tab list. One machine holds the cockpit's state at a time, and a
// task record says which machine it ran on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimState, releaseState, EXIT_STATE_HELD, tasksToResume } from "../lib/state-owner.mjs";

const dir = () => mkdtempSync(join(tmpdir(), "she227-"));
const ownerFile = (d) => join(d, "tabs.json.owner");
const hold = (d, host, ageSeconds = 0) => {
  writeFileSync(ownerFile(d), JSON.stringify({ host, pid: 4242 }));
  const t = Date.now() / 1000 - ageSeconds;
  utimesSync(ownerFile(d), t, t);
};

test("a fresh state is claimed for this machine", () => {
  const d = dir();
  assert.deepEqual(claimState(join(d, "tabs.json"), "alpha"), { held: false });
  assert.equal(JSON.parse(readFileSync(ownerFile(d), "utf8")).host, "alpha");
});

test("this machine takes its own state back after a crash", () => {
  const d = dir();
  hold(d, "alpha");
  assert.deepEqual(claimState(join(d, "tabs.json"), "alpha"), { held: false });
});

test("state another machine is using right now is refused", () => {
  const d = dir();
  hold(d, "alpha", 20);
  const claim = claimState(join(d, "tabs.json"), "beta");
  assert.equal(claim.held, true);
  assert.equal(claim.by, "alpha");
  assert.equal(JSON.parse(readFileSync(ownerFile(d), "utf8")).host, "alpha", "the holder's claim is untouched");
});

test("state another machine left behind is taken over", () => {
  // A crashed machine, a home moved to a new VDI, a VPS restored from a snapshot.
  const d = dir();
  hold(d, "alpha", 600);
  assert.deepEqual(claimState(join(d, "tabs.json"), "beta"), { held: false });
  assert.equal(JSON.parse(readFileSync(ownerFile(d), "utf8")).host, "beta");
});

test("a clean stop releases the state, but never another machine's claim", () => {
  const d = dir();
  claimState(join(d, "tabs.json"), "alpha");
  releaseState(join(d, "tabs.json"), "beta");
  assert.ok(existsSync(ownerFile(d)));
  releaseState(join(d, "tabs.json"), "alpha");
  assert.ok(!existsSync(ownerFile(d)));
});

test("only this machine's tasks are resumed", () => {
  const tasks = [{ id: "bash_1" }];
  assert.deepEqual(tasksToResume({ bgTasks: tasks, bgHost: "alpha" }, "alpha"), tasks);
  assert.deepEqual(tasksToResume({ bgTasks: tasks, bgHost: "alpha" }, "beta"), []);
  // A record from before the stamp existed is this machine's (single-machine boxes).
  assert.deepEqual(tasksToResume({ bgTasks: tasks }, "beta"), tasks);
  assert.deepEqual(tasksToResume({}, "beta"), []);
});

test("the exit code is one systemd is told not to restart on", () => {
  assert.equal(EXIT_STATE_HELD, 78);
  const unit = readFileSync(new URL("../../../deploy/systemd/shellteam-ai-chat.service", import.meta.url), "utf8");
  assert.match(unit, /^RestartPreventExitStatus=78$/m);
});

test("the session manager stamps and filters by machine, the server claims before restoring", () => {
  const mgr = readFileSync(new URL("../lib/session-manager.mjs", import.meta.url), "utf8");
  assert.match(mgr, /bgTasks: s\.bgTasks, bgHost: HOST/);
  assert.match(mgr, /slot\.bgTasks = tasksToResume\(s, HOST\)/);
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.ok(server.indexOf("claimState(TABS_FILE") < server.indexOf("restoreSlots();"));
  assert.match(server, /releaseState\(TABS_FILE/);
});
