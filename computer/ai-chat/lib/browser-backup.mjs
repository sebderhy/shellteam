/**
 * The backup browser (SHE-232): a chat whose site refused the box's browser
 * can switch to a Browser Use cloud browser, and back.
 *
 * The cockpit never holds the Browser Use key: the control plane starts and
 * stops the browser (/internal/ai/browser-backup) and hands back its address,
 * which the gate uses as that chat's upstream. The address is a credential
 * (whoever has it drives the browser), so it is never sent to an agent, a
 * chat or a log. The owner's live view is sent to the owner's own pages only.
 *
 * A backup browser lives until the agent switches back, or until the time
 * limit the control plane set when it started it (Browser Use stops it then,
 * whatever happens here).
 */
import { INTERNAL_API_BASE, internalAiAuthHeaders } from "../../shared/media-handlers.mjs";

export const BACKUP_ON =
  "This chat now browses in the backup browser (Browser Use, a cloud browser). " +
  "Your next browser command may fail once with \"Target page, context or browser has been closed\": " +
  "repeat it, and it runs in the backup. You are not signed in to anything there: do not sign in, " +
  "and never type a password, a code or card details (ask the owner with `shellteam-browser ask`). " +
  "When you are done with the refused site, run `shellteam-browser backup off`.";

export const BACKUP_OFF =
  "This chat is back on this computer's own browser, where the owner's sign-ins are. " +
  "Your next browser command may fail once with \"closed\": repeat it.";

const NO_BACKUP_HINT =
  " Ask the owner instead: `shellteam-browser ask \"<what you need>\"`, then end your turn.";

export function createBrowserBackups({ fetchImpl = fetch, now = Date.now, maxMinutes = Number(process.env.BROWSER_BACKUP_MAX_MINUTES || 30) } = {}) {
  const byChat = new Map(); // chat -> { id, ws, liveUrl, until }

  const live = (chat) => {
    const b = byChat.get(chat);
    if (!b) return null;
    if (now() > b.until) {
      byChat.delete(chat);
      console.log(`[browser-backup] chat ${chat}: backup ${b.id} reached its time limit`);
      return null;
    }
    return b;
  };

  async function call(path) {
    const headers = internalAiAuthHeaders();
    if (!headers) throw new Error("SHELLTEAM_AI_TOKEN is not set: the cockpit cannot reach the control plane");
    const resp = await fetchImpl(`${INTERNAL_API_BASE}/internal/ai/${path}`, {
      method: "POST", headers, signal: AbortSignal.timeout(45_000),
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) throw Object.assign(new Error(body.detail || `HTTP ${resp.status}`), { status: resp.status });
    return body;
  }

  return {
    wsFor: (chat) => live(chat)?.ws || null,
    liveUrlFor: (chat) => live(chat)?.liveUrl || null,
    active: () => [...byChat.keys()].filter((c) => live(c)),

    /** Switch a chat to its backup browser (starting one if needed). */
    async on(chat) {
      if (live(chat)) return { ok: true, message: BACKUP_ON };
      try {
        const b = await call("browser-backup");
        byChat.set(chat, { id: b.id, ws: b.ws, liveUrl: b.live_url, until: now() + maxMinutes * 60_000 });
        console.log(`[browser-backup] chat ${chat}: backup browser ${b.id} on`);
        return { ok: true, message: BACKUP_ON };
      } catch (e) {
        console.warn(`[browser-backup] chat ${chat}: could not start a backup browser: ${e.message}`);
        return { ok: false, message: `No backup browser: ${e.message}${NO_BACKUP_HINT}` };
      }
    },

    /** Back to the box's browser; the backup is stopped (it bills while it runs). */
    async off(chat) {
      const b = byChat.get(chat);
      byChat.delete(chat);
      if (b) {
        try {
          const { cost_usd } = await call(`browser-backup/${b.id}/stop`);
          console.log(`[browser-backup] chat ${chat}: backup browser ${b.id} stopped ($${cost_usd})`);
        } catch (e) {
          console.error(`[browser-backup] chat ${chat}: stopping backup ${b.id} failed (${e.message}); it stops on its own at its time limit`);
        }
      }
      return { ok: true, message: BACKUP_OFF };
    },

    /** The cockpit is shutting down: stop every backup (they bill while they run). */
    async offAll() { await Promise.all([...byChat.keys()].map((c) => this.off(c))); },
  };
}
