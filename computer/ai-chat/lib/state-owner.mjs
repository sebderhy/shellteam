import { readFileSync, writeFileSync, statSync, unlinkSync } from "node:fs";
import { hostname } from "node:os";

/**
 * Which machine holds the cockpit's state (SHE-227).
 *
 * Everything the cockpit remembers lives under $HOME: the tab list, each
 * chat's running background tasks, the agents' transcripts. On a company
 * network one home folder is often mounted on several machines (NFS). A
 * cockpit started on a second machine then read the first one's tab list,
 * concluded that its running tasks had "died with the restart", and resumed
 * those agents on the wrong machine, while both cockpits overwrote one file.
 *
 * Two rules:
 *  1. One machine holds the state at a time. The holder writes
 *     `<tabs file>.owner` and touches it every 30 seconds. A cockpit on
 *     another machine that finds a fresh claim does not start (exit 78, which
 *     the unit does not restart on). A claim nobody touched for 2 minutes is
 *     left over (a crash, a home moved to a new machine, a VPS restored from a
 *     snapshot) and is taken over.
 *  2. A background-task record names the machine it ran on, and only that
 *     machine resumes it. After a takeover the other machine's tasks are
 *     dropped, with a log line: they ran against that machine's services and
 *     files.
 *
 * On a box with one machine none of this is ever visible.
 */
export const HOST = hostname();
export const EXIT_STATE_HELD = 78; // EX_CONFIG
const HEARTBEAT_MS = 30_000;
const STALE_MS = 120_000;

const ownerPath = (tabsFile) => `${tabsFile}.owner`;

function readClaim(tabsFile) {
  try {
    const claim = JSON.parse(readFileSync(ownerPath(tabsFile), "utf8"));
    return { ...claim, touchedAt: statSync(ownerPath(tabsFile)).mtimeMs };
  } catch (err) {
    if (err.code === "ENOENT" || err instanceof SyntaxError) return null;
    throw err;
  }
}

/**
 * "Now" by the clock that stamps this directory. On NFS that is the file
 * server's clock, the same one that stamped the other machine's claim, so two
 * machines whose own clocks disagree still agree on its age.
 */
function nowOnThatDisk(tabsFile) {
  const probe = `${ownerPath(tabsFile)}.${process.pid}.probe`;
  writeFileSync(probe, "");
  try {
    return statSync(probe).mtimeMs;
  } finally {
    unlinkSync(probe);
  }
}

const writeClaim = (tabsFile, host) => writeFileSync(ownerPath(tabsFile), JSON.stringify({ host, pid: process.pid }));

/** Claim the state for `host`. `{held: false}`, or `{held: true, by, seenSecondsAgo}`. */
export function claimState(tabsFile, host = HOST) {
  const claim = readClaim(tabsFile);
  if (claim && claim.host !== host) {
    const age = nowOnThatDisk(tabsFile) - claim.touchedAt;
    if (age < STALE_MS) return { held: true, by: claim.host, seenSecondsAgo: Math.max(0, Math.round(age / 1000)) };
    console.warn(`[ai-chat] Taking over the cockpit state last held by machine "${claim.host}" (no sign of it for ${Math.round(age / 1000)}s).`);
  }
  writeClaim(tabsFile, host);
  return { held: false };
}

/** Keep the claim fresh while this cockpit runs. */
export function keepState(tabsFile, host = HOST) {
  setInterval(() => {
    try {
      writeClaim(tabsFile, host);
    } catch (err) {
      console.error(`[ai-chat] Could not refresh the state claim ${ownerPath(tabsFile)}: ${err.message}`);
    }
  }, HEARTBEAT_MS).unref();
}

/** A clean stop frees the state at once, for this machine's claim only. */
export function releaseState(tabsFile, host = HOST) {
  if (readClaim(tabsFile)?.host === host) unlinkSync(ownerPath(tabsFile));
}

/** The background tasks of a saved tab that this machine may resume. */
export function tasksToResume(saved, host = HOST) {
  const tasks = Array.isArray(saved.bgTasks) ? saved.bgTasks : [];
  if (!tasks.length || !saved.bgHost || saved.bgHost === host) return tasks;
  console.warn(`[session-mgr] Tab ${saved.id}: ${tasks.length} background task(s) ran on machine "${saved.bgHost}", not here ("${host}"); not resuming them on this machine.`);
  return [];
}
