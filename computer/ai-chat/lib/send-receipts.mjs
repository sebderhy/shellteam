// The ids of messages the cockpit has taken (SHE-233). The page resends a
// message it has no confirmation for; a resend of one already taken is
// confirmed again and not given to the agent twice.
//
// Kept in a file, not only in memory (SHE-234): the page keeps unconfirmed
// messages across a cockpit restart, so a message taken just before a restart
// whose confirmation was lost must still be recognised after it.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { SEND_RECEIPTS_FILE } from "./constants.mjs";

const MAX_IDS = 2000;
const VALID_ID = /^[A-Za-z0-9-]{8,64}$/;

function load() {
  let raw;
  try { raw = readFileSync(SEND_RECEIPTS_FILE, "utf8"); }
  catch (err) {
    if (err.code === "ENOENT") return new Set();
    throw err;
  }
  try { return new Set(JSON.parse(raw).filter((id) => VALID_ID.test(id))); }
  catch (err) {
    console.warn(`[send-receipts] ${SEND_RECEIPTS_FILE} unreadable (${err.message}); starting empty`);
    return new Set();
  }
}

const taken = load();

/** A client-chosen id this module will track, or null. */
export function sendId(raw) {
  return typeof raw === "string" && VALID_ID.test(raw) ? raw : null;
}

export function alreadyTaken(id) {
  return taken.has(id);
}

export function markTaken(id) {
  taken.add(id);
  while (taken.size > MAX_IDS) taken.delete(taken.values().next().value);
  mkdirSync(dirname(SEND_RECEIPTS_FILE), { recursive: true });
  const tmp = `${SEND_RECEIPTS_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify([...taken]));
  renameSync(tmp, SEND_RECEIPTS_FILE);
}
