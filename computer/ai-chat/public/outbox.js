/**
 * outbox.js — a sent message is kept until the box confirms it (SHE-233),
 * and is never sent more than MAX_TRIES times (SHE-234).
 *
 * The phone drops its connection to the box many times an hour. A message
 * written to a closed, still-opening or silently dead connection used to
 * vanish while its bubble said it was sent. Now every message carries an id,
 * stays here (and in localStorage, so a reload keeps it) until the box answers
 * `send_ack` with that id, and is sent again on reconnect. The box ignores a
 * second copy with an id it has already taken (lib/send-receipts.mjs).
 *
 * Every resend costs a turn of a paid model, so the policy lives HERE, in one
 * place a test drives directly (test/send-outbox-she233.test.mjs):
 *   - to a cockpit that does not say it confirms (`confirms` false, e.g. a
 *     server not yet restarted onto this page's version), a message is sent
 *     once and forgotten, as before SHE-233. SHE-234: a new page against an
 *     old server read every missing confirmation as a dead socket and sent
 *     one message 13 times.
 *   - to one that confirms, at most MAX_TRIES sends in total, whatever happens;
 *   - a message older than STALE_MS, or out of tries, is never sent again on
 *     its own: it goes back to the owner's message box.
 */
const Outbox = (() => {
    const KEY = 'shellteam.outbox';
    const STALE_MS = 15 * 60 * 1000;
    const MAX_TRIES = 3;

    function create({ storage, now = () => Date.now(), newId }) {
        const load = () => {
            try { return JSON.parse(storage.getItem(KEY) || '[]'); }
            catch (err) { console.warn('[outbox] unreadable outbox dropped:', err.message); return []; }
        };
        let items = load();
        const save = () => storage.setItem(KEY, JSON.stringify(items));

        return {
            /** Keep a message; returns its id. `display` is what its bubble shows. */
            add(frame, display) {
                const id = newId();
                items.push({ id, at: now(), tries: 0, frame: { ...frame, id }, display });
                save();
                return id;
            },
            /** The box took it. Returns whether it was still waiting. */
            ack(id) {
                const before = items.length;
                items = items.filter(m => m.id !== id);
                if (items.length !== before) { save(); return true; }
                return false;
            },
            /**
             * Take what to send on this connection now, counting each as a try.
             * `confirms`: the cockpit said it answers send_ack. Returns the
             * entries to send, and the ones handed back to the owner.
             */
            take(confirms) {
                const cutoff = now() - STALE_MS;
                const giveUp = m => m.at < cutoff || (m.tries || 0) >= MAX_TRIES;
                const stale = items.filter(giveUp);
                const send = items.filter(m => !giveUp(m));
                for (const m of send) m.tries = (m.tries || 0) + 1;
                // Unconfirmed protocol: sent once, then nothing more to wait for.
                items = confirms ? send : [];
                save();
                return { send, stale };
            },
            has(id) { return items.some(m => m.id === id); },
            get size() { return items.length; },
        };
    }

    return { create, STALE_MS, MAX_TRIES };
})();

if (typeof window !== 'undefined') window.Outbox = Outbox;
