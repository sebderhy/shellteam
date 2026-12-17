/**
 * Importer: native/cockpit session → CSF.
 *
 * There is ONE importer path. The cockpit's history.mjs:readSessionForReplay
 * already normalizes every family into a uniform protocol-message stream:
 *  - Claude: parses the native ~/.claude/projects JSONL.
 *  - Codex/Gemini/Pi: parse the cockpit-owned protocol JSONL in
 *    CODEX_HISTORY_DIR (written by SessionManager as those turns happen).
 * So CSF is built once, from that stream, rather than parsing four native
 * schemas — DRY and reusing proven code. See the decision doc for why this
 * beats N native importers.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { findSessionFile, readSessionForReplay } from "../history.mjs";
import { protocolToCsf, deriveTitle, CSF_VERSION, CSF_DIR, uuid4 } from "./csf.mjs";

/**
 * Import a source session (identified by its native/cockpit session id) into a
 * CSF document.
 *
 * @param {object} opts
 * @param {string} opts.sessionId  the source session id
 * @param {string} opts.family     the source agent family (claude|codex|gemini|pi)
 * @param {string} opts.model      the source model (labels assistant messages)
 * @param {string} opts.cwd        the slot workspace
 * @param {string} [opts.cliVersion]
 * @returns {{csf:object, stats:{events:number, messages:number, toolCalls:number}}}
 * @throws if the source session file cannot be located (no silent fallback).
 */
export function importSession({ sessionId, family, model, cwd, cliVersion = null }) {
  const sessionFile = findSessionFile(sessionId);
  if (!sessionFile || !existsSync(sessionFile)) {
    // The CLI deleted it (Claude Code's 30-day cleanup, SHE-219). A past
    // handoff that carried the chat INTO this session saved the conversation
    // as it stood then: better than nothing, and the caller says its date.
    const saved = savedCopyOf(sessionId);
    if (saved) {
      console.warn(`[portable] ${family} session ${sessionId} is gone from disk; recovered the copy saved on ${new Date(saved.at).toISOString()} (${saved.path})`);
      const csf = { ...saved.csf, session: { ...saved.csf.session, id: `csf_${uuid4()}`, lineage: [...saved.csf.session.lineage] } };
      return { csf, stats: statsOf(csf.events), sourceFile: saved.path, recoveredFrom: saved.at };
    }
    const err = new Error(
      `Cannot locate the source session file for ${family} session ${sessionId}, and no saved copy of it: nothing to translate.`,
    );
    err.code = "SESSION_GONE";
    throw err;
  }

  const messages = readSessionForReplay(sessionFile);
  const events = protocolToCsf(messages, { defaultModel: model });

  const now = Date.now();
  const csf = {
    csf: CSF_VERSION,
    session: {
      id: `csf_${uuid4()}`,
      cwd,
      title: deriveTitle(events),
      createdAt: now,
      source: { family, model, nativeSessionId: sessionId, cliVersion },
      lineage: [{ family, nativeSessionId: sessionId, switchedAt: now }],
    },
    events,
  };

  return { csf, stats: statsOf(events), sourceFile: sessionFile };
}

function statsOf(events) {
  return {
    events: events.length,
    messages: events.filter((e) => e.type === "message").length,
    toolCalls: events.reduce(
      (n, e) =>
        n + (e.type === "message" ? (e.parts || []).filter((p) => p.type === "tool_call").length : 0),
      0,
    ),
  };
}

/**
 * The latest saved CSF whose lineage carried a conversation INTO `sessionId`
 * (its content as of that switch), or null. `at` is when it was carried.
 */
function savedCopyOf(sessionId) {
  let names;
  try { names = readdirSync(CSF_DIR).filter((n) => n.endsWith(".json")); } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
  let best = null;
  for (const name of names) {
    const path = join(CSF_DIR, name);
    let csf;
    try { csf = JSON.parse(readFileSync(path, "utf8")); } catch (err) {
      console.warn(`[portable] skipping unreadable saved session ${path}: ${err.message}`);
      continue;
    }
    const hop = (csf.session?.lineage || []).find((l) => l.nativeSessionId === sessionId);
    if (hop && (!best || hop.switchedAt > best.at)) best = { csf, path, at: hop.switchedAt };
  }
  return best;
}
