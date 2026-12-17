import { createHash, timingSafeEqual } from "node:crypto";

/**
 * The cockpit's own door (SHE-226).
 *
 * The cockpit used to check where a request came from and never who sent it:
 * the proxy in front authenticated, and "it listens on loopback" was the rest.
 * Loopback is per machine, not per user. On a machine other people can log in
 * to (a shared server, a company VDI), any account could open `/ws/shell` and
 * get a login shell as the owner. So every request and every socket presents
 * one of:
 *
 *  1. The box's internal secret in `x-shellteam-internal`. The control plane
 *     adds it to what it forwards here after authenticating the browser
 *     itself, and strips it from whatever a client sent.
 *  2. A sign-in the control plane confirms: the session cookie or a Bearer
 *     token, as a browser sends when it reaches this port directly (localhost,
 *     a tailnet address, a host without wildcard DNS). Cookies ignore ports,
 *     so the dashboard's session cookie arrives here on its own; nobody signs
 *     in twice. The cockpit never learns to judge a session itself: it asks
 *     `/api/auth/session`, the one place that does.
 *
 * With no OWNER_TOKEN the box is in localhost-trust mode and the control
 * plane lets everything through; the cockpit does the same.
 *
 * A confirmed sign-in is remembered for 30 seconds (the chat page loads dozens
 * of files), so a revoked session stops working here within that time. A
 * refusal is never remembered.
 */
export const INTERNAL_HEADER = "x-shellteam-internal";
const REMEMBER_MS = 30_000;

function sameSecret(presented, expected) {
  if (typeof presented !== "string" || !expected) return false;
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createOwnerGate({ ownerTokenSet, internalSecret, apiPort, fetchImpl = fetch, now = Date.now }) {
  const confirmed = new Map(); // sha256(credential headers) -> expiry

  async function check(req) {
    if (!ownerTokenSet) return { ok: true };
    if (sameSecret(req.headers[INTERNAL_HEADER], internalSecret)) return { ok: true };

    const cookie = req.headers.cookie || "";
    const authorization = req.headers.authorization || "";
    if (!cookie.includes("shellteam_token=") && !authorization.startsWith("Bearer ")) {
      return { ok: false, status: 401 };
    }
    const key = createHash("sha256").update(`${cookie}\n${authorization}`).digest("hex");
    const until = confirmed.get(key);
    if (until && until > now()) return { ok: true };
    confirmed.delete(key);

    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (authorization) headers.authorization = authorization;
    let status;
    try {
      ({ status } = await fetchImpl(`http://127.0.0.1:${apiPort}/api/auth/session`, { headers }));
    } catch (err) {
      console.error(`[ai-chat] owner gate: the control plane on :${apiPort} did not answer (${err.message}); refusing the request.`);
      return { ok: false, status: 503 };
    }
    if (status !== 200) return { ok: false, status: 401 };
    for (const [k, exp] of confirmed) if (exp <= now()) confirmed.delete(k);
    confirmed.set(key, now() + REMEMBER_MS);
    return { ok: true };
  }

  /** True only for the control plane itself: the secret, never a mere sign-in. */
  const isControlPlane = (req) => sameSecret(req.headers[INTERNAL_HEADER], internalSecret);

  return { check, isControlPlane };
}

/** Built once at boot, BEFORE the master token is scrubbed from the environment. */
export function ownerGateFromEnv(env = process.env) {
  const ownerTokenSet = Boolean(env.OWNER_TOKEN);
  if (!ownerTokenSet && env.SIBLING_PORT_HOSTS) {
    // Other machines reach this cockpit by name: never without a token.
    throw new Error(`OWNER_TOKEN is empty but this box is reached from other machines (SIBLING_PORT_HOSTS=${env.SIBLING_PORT_HOSTS}). Set a strong OWNER_TOKEN in .env (./install.sh generates one).`);
  }
  if (ownerTokenSet && !env.SHELLTEAM_AI_TOKEN) {
    console.error("[ai-chat] owner gate: OWNER_TOKEN is set but SHELLTEAM_AI_TOKEN is not, so the control plane cannot reach the cockpit. Re-run ./install.sh to generate it.");
  }
  return createOwnerGate({
    ownerTokenSet,
    internalSecret: env.SHELLTEAM_AI_TOKEN || "",
    apiPort: Number(env.API_PORT || 8000),
  });
}
