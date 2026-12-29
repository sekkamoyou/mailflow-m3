import crypto from 'crypto';
import https from 'https';
import { isIP } from 'net';
import webPush from 'web-push';
import { query } from './db.js';
import { resolveForConnection } from './hostValidation.js';
import { UUID_RE } from '../utils/uuid.js';

export const ANDROID_PUSH_MAX_IDS = 50;

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const TEST_PUSH_TTL_SECONDS = 60;

function decodeBase64Url(value) {
  if (typeof value !== 'string' || !value || value.length > 512 || !BASE64URL_RE.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.toString('base64url') === value ? bytes : null;
}

// Web Push subscriptions from a native client carry the same P-256 public key and
// authentication secret a browser subscription does. Reject malformed keys at subscribe
// time rather than failing every later delivery.
export function isValidAndroidKeys(keys) {
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) return false;
  const p256dh = decodeBase64Url(keys.p256dh);
  const auth = decodeBase64Url(keys.auth);
  return !!p256dh && p256dh.length === 65 && p256dh[0] === 4 &&
    !!auth && auth.length === 16;
}

// The database never stores the raw session id. androidAlerts.js derives its lease key with
// the same PostgreSQL expression, so SQL can compare a session's sid without reading it out.
export function hashAndroidSession(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  return crypto.createHash('sha256').update(sessionId, 'utf8').digest('hex');
}

// The connection for one send. The endpoint was checked when the device subscribed
// (POST /api/auth/push/subscribe), but its name is looked up again for every send, and a name
// that pointed at a public address then can point at an internal one now (DNS rebinding,
// GHSA-rwg5-8jvj-cpr8). So it is checked again here, and the request may connect only to the
// addresses this check approved. Throws when the endpoint must not be sent to.
export async function pushAgentFor(endpoint) {
  const { hostname } = new URL(endpoint);
  const target = await resolveForConnection(hostname);
  if (target.lookup) return new https.Agent({ lookup: target.lookup });
  // A public IP literal (resolveForConnection refused a private one): nothing to look up.
  if (isIP(hostname.replace(/^\[|\]$/g, ''))) return undefined;
  // The name did not resolve here, so it may not be connected to: the request would look it up
  // again on its own, unchecked.
  throw new Error('Push endpoint host did not resolve');
}

// Android receives only opaque references or status, never the browser notification's sender,
// subject or body. Those come from POST /api/auth/push/android-details once the app is awake.
export function buildAndroidPushPayload(payload, readMessageIds) {
  if (!payload || typeof payload !== 'object') return { type: 'mailflow_android', ids: [] };
  if (payload.type === 'mailflow_read') {
    const ids = readMessageIds ?? payload.readMessageIds;
    return Array.isArray(ids) ? { type: 'mailflow_read', readMessageIds: ids } : { type: 'mailflow_read' };
  }
  const match = typeof payload.tag === 'string' ? /^scheduled-(.+)$/.exec(payload.tag) : null;
  if (match && UUID_RE.test(match[1])) return { type: 'mailflow_scheduled', scheduledId: match[1] };

  const rawIds = Array.isArray(payload.pushMessageIds) ? payload.pushMessageIds : [];
  const ids = [];
  const seen = new Set();
  let dropped = false;
  for (const id of rawIds) {
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      dropped = true;
      continue;
    }
    if (seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    ids.push(id);
  }
  const truncated = ids.length > ANDROID_PUSH_MAX_IDS;
  const result = { type: 'mailflow_android', ids: ids.slice(-ANDROID_PUSH_MAX_IDS) };
  if (Number.isSafeInteger(payload.unreadCount) && payload.unreadCount >= 0) {
    result.unreadCount = payload.unreadCount;
  }
  if (payload.incomplete === true || dropped || truncated) result.incomplete = true;
  return result;
}

// Details for the messages named by a push, for the owning user's enabled accounts only, and
// only while they are still unread and not deleted. The order follows the request so the app
// can merge it straight into the notification's ids.
export async function androidMessageDetails(userId, ids) {
  const unique = [];
  const seen = new Set();
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id !== 'string') continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(key);
  }
  if (!unique.length) return [];
  const result = await query(
    `SELECT m.id, m.folder, m.category,
            left(m.from_name, 160) AS "fromName",
            left(m.from_email, 320) AS "fromEmail",
            left(m.subject, 320) AS subject
       FROM messages m
       JOIN email_accounts a ON a.id = m.account_id
      WHERE a.user_id = $1
        AND a.enabled = true
        AND m.id = ANY($2::uuid[])
        AND m.is_read = false
        AND m.is_deleted = false`,
    [userId, unique]
  );
  const byId = new Map(result.rows.map(row => [String(row.id).toLowerCase(), row]));
  return unique.filter(id => byId.has(id)).map(id => {
    const row = byId.get(id);
    return {
      id: row.id,
      folder: row.folder,
      fromName: row.fromName ?? null,
      fromEmail: row.fromEmail ?? null,
      subject: row.subject ?? null,
      category: row.category ?? null,
    };
  });
}

// A test push may only reach the Android subscription registered by the current session, and
// only while that session is still signed in, unlocked and unexpired.
export async function sendAndroidTestPush({ userId, sessionHash, endpoint, nonce }) {
  const result = await query(
    `SELECT p.id, p.endpoint, p.p256dh, p.auth
       FROM push_subscriptions p
       JOIN sessions s ON s.user_id = p.user_id::text
        AND s.sess->>'userId' = s.user_id
        AND encode(sha256(convert_to(s.sid, 'UTF8')), 'hex') = p.android_session_hash
      WHERE p.user_id = $1
        AND p.endpoint = $2
        AND p.android_session_hash = $3
        AND s.expires_at > now()
        AND COALESCE(s.sess->>'locked', 'false') = 'false'
      LIMIT 1`,
    [userId, endpoint, sessionHash]
  );
  const row = result.rows[0];
  if (!row) return { found: false, sent: false };

  let agent;
  try {
    agent = await pushAgentFor(row.endpoint);
  } catch (err) {
    console.warn(`Android test push not sent for user ${userId}:`, err?.code || err?.name || 'endpoint refused');
    return { found: true, sent: false };
  }
  try {
    await webPush.sendNotification(
      { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
      JSON.stringify({ type: 'mailflow_test', nonce }),
      { TTL: TEST_PUSH_TTL_SECONDS, ...(agent ? { agent } : {}) }
    );
    return { found: true, sent: true };
  } catch (err) {
    if (err.statusCode === 410 || err.statusCode === 404) {
      await query(
        `DELETE FROM push_subscriptions
          WHERE id = $1 AND user_id = $2 AND android_session_hash = $3 AND p256dh = $4 AND auth = $5`,
        [row.id, userId, sessionHash, row.p256dh, row.auth]
      ).catch(deleteErr => console.error('Failed to prune stale Android push subscription:', deleteErr.message));
      return { found: true, sent: false, stale: true };
    }
    console.warn(`Android test push failed for user ${userId}:`,
      err?.statusCode ? `status ${err.statusCode}` : (err?.code || err?.name || 'delivery failed'));
    return { found: true, sent: false };
  }
}
