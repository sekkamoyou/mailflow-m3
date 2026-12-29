import { randomBytes } from 'node:crypto';

// A browser OAuth sign-in started from Android completes in the system browser's
// MailFlow session, while the app polls/consumes with its own session. This store
// carries only the final, bounded outcome between those two sessions:
//   - started and consumed under an authenticated, unlocked app session
//   - browser start/callback must validate owner, state nonce and flow binding
//   - the reference is a random opaque token (never e-mail or credentials)
//   - one-time consumption and short TTL keep stale results from piling up
export const ANDROID_OAUTH_RESULT_TTL_MS = 10 * 60 * 1000;
export const ANDROID_OAUTH_RESULT_MAX = 1000;
const REFERENCE_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
const PROVIDERS = new Set(['google', 'microsoft']);

export function isAndroidOAuthReference(value) {
  return typeof value === 'string' && REFERENCE_PATTERN.test(value);
}

export function createAndroidOAuthResults({
  ttlMs = ANDROID_OAUTH_RESULT_TTL_MS,
  maxEntries = ANDROID_OAUTH_RESULT_MAX,
  now = () => Date.now(),
  randomReference = () => randomBytes(32).toString('base64url'),
} = {}) {
  const flows = new Map();

  function pruneExpired(at) {
    for (const [reference, flow] of flows) {
      if (flow.expiresAt <= at) flows.delete(reference);
    }
  }

  function makeRoom() {
    // Map preserves insertion order; bound outstanding flows even under repeated starts.
    while (flows.size >= Math.max(1, maxEntries)) {
      const oldest = flows.keys().next().value;
      if (oldest === undefined) break;
      flows.delete(oldest);
    }
  }

  function active(reference, at) {
    pruneExpired(at);
    if (!isAndroidOAuthReference(reference)) return null;
    return flows.get(reference) || null;
  }

  function matches(flow, { userId, provider, repairAccountId = null }) {
    return flow.userId === userId &&
      flow.provider === provider &&
      (flow.repairAccountId ?? null) === (repairAccountId ?? null);
  }

  return {
    start({ userId, sessionId, provider, repairAccountId = null }) {
      if (typeof userId !== 'string' || !userId || typeof sessionId !== 'string' || !sessionId) {
        throw new TypeError('An authenticated user session is required');
      }
      if (!PROVIDERS.has(provider)) throw new TypeError('Unsupported provider');
      if (repairAccountId !== null && typeof repairAccountId !== 'string') {
        throw new TypeError('Invalid repair account');
      }
      const at = now();
      pruneExpired(at);
      makeRoom();
      let reference = randomReference();
      // Extremely unlikely collision: never overwrite a live flow.
      while (flows.has(reference)) reference = randomReference();
      flows.set(reference, {
        userId,
        sessionId,
        provider,
        repairAccountId: repairAccountId ?? null,
        createdAt: at,
        expiresAt: at + ttlMs,
        result: null,
      });
      return { reference, expiresIn: Math.ceil(ttlMs / 1000) };
    },

    // The browser start route calls this after checkAndroidOwner. It must match the
    // user signed into the browser, the provider and the repair target exactly.
    bind(reference, { userId, provider, repairAccountId = null }) {
      const flow = active(reference, now());
      if (!flow || !matches(flow, { userId, provider, repairAccountId })) return null;
      return { expiresAt: flow.expiresAt };
    },

    // Called only after the browser callback has verified its OAuth state nonce and user.
    complete(reference, result, { userId, provider, repairAccountId = null }) {
      if (!result || typeof result !== 'object') return false;
      const flow = active(reference, now());
      if (!flow || !matches(flow, { userId, provider, repairAccountId })) return false;
      if (flow.result !== null) return false; // first completed outcome wins
      flow.result = result;
      return true;
    },

    // Consume from the app session that started the flow. A mismatched session/user,
    // provider or repair target gets "missing" without leaking or deleting the flow.
    consume(reference, { userId, sessionId, provider, repairAccountId = null }) {
      const at = now();
      pruneExpired(at);
      if (!isAndroidOAuthReference(reference)) return { status: 'missing' };
      const flow = flows.get(reference);
      if (!flow) return { status: 'missing' };
      if (flow.sessionId !== sessionId || !matches(flow, { userId, provider, repairAccountId })) {
        return { status: 'missing' };
      }
      if (flow.result === null) return { status: 'pending' };
      flows.delete(reference); // one-time consumption
      return { status: 'done', result: flow.result };
    },

    // Test/diagnostic helpers; not exposed over HTTP.
    size() { return flows.size; },
    clear() { flows.clear(); },
  };
}

export const androidOAuthResults = createAndroidOAuthResults();
