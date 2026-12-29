import { createHash, randomBytes } from 'node:crypto';
import { query } from './db.js';
import { kv } from './kvStore.js';

const valid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const digest = input => createHash('sha256').update(input).digest('base64url');
const key = code => 'android_grant:' + digest(code);

// The browser's signed-in session stays in the browser. The callback contains only a
// short-lived code that can be redeemed by the client holding the original PKCE verifier.
export async function issueAndroidGrant(req, res) {
  res.set('Cache-Control', 'no-store');
  const { challenge, ownerId } = req.body || {};
  if (!req.session?.userId || req.apiToken || req.session.locked ||
      String(req.session.userId) !== ownerId) {
    return res.status(403).json({ error: 'Sign in again before approving the app.' });
  }
  if (!valid(challenge)) return res.status(400).json({ error: 'Invalid app request' });
  const code = randomBytes(32).toString('base64url');
  const grant = JSON.stringify({ challenge, ownerId, sid: req.sessionID });
  const stored = await kv.set(key(code), grant, { EX: 60, NX: true });
  if (!stored) return res.status(503).json({ error: 'Please retry' });
  return res.json({ code });
}

export async function redeemAndroidGrant(code, verifier) {
  if (!valid(code) || !valid(verifier)) return null;
  // Only one concurrent exchange wins. Locked, expired or revoked source sessions
  // cannot grant access. The provider link is read for RP-initiated logout only;
  // browser reauthentication and pending sign-in state are never copied.
  const result = await query(
    `WITH consumed AS (
       DELETE FROM kv_store WHERE key = $1 AND expires_at > now() AND value::jsonb->>'challenge' = $2
       RETURNING value::jsonb AS grant_data
     ) SELECT u.id, u.username, u.is_admin,
              s.sess->>'oidcProviderId' AS oidc_provider_id,
              s.sess->>'oidcIdToken' AS oidc_id_token
       FROM consumed c JOIN sessions s ON s.sid = c.grant_data->>'sid' AND s.user_id = c.grant_data->>'ownerId'
       JOIN users u ON u.id::text = s.user_id
       WHERE s.expires_at > now() AND s.sess->>'userId' = s.user_id
         AND COALESCE(s.sess->>'locked','false') = 'false'`,
    [key(code), digest(verifier)]
  );
  return result.rows[0] || null;
}
