import { query } from './db.js';
import { isUuid } from '../utils/uuid.js';
import { MAX_RECONCILE_MESSAGES, reconcileRequest } from './notificationReconcile.js';

// A bounded mailbox of references for each Android session that opted in. The key
// is derived from the session id without retaining that id outside sessions.
// Read the current owner, lock and expiry from the database even for an open socket.
// Both operations run in one statement and never touch the session's lifetime.
const key = sid => `'android-alerts:' || encode(sha256(convert_to(${sid}, 'UTF8')), 'hex')`;
const live = `s.user_id = $1 AND s.sess->>'userId' = s.user_id AND s.expires_at > now()
              AND COALESCE(s.sess->>'locked', 'false') = 'false'`;
const cutoff = "extract(epoch FROM now() - interval '24 hours')";

// Only notifyNewMail calls this, after inbox rules, spam filtering and account
// muting. One atomic append keeps concurrent deliveries from replacing each other.
// Store no subject, sender, message body, account credentials or device tokens.
export async function rememberAndroidAlerts(userId, alerts, notifyIds = new Set()) {
  const { ids, folders } = reconcileRequest(alerts.slice(-MAX_RECONCILE_MESSAGES));
  if (!ids.length) return;
  const items = ids.map((id, i) => ({ id, folder: folders[i], forced: notifyIds.has(id) }));
  await query(
    `UPDATE kv_store k SET value = jsonb_set(k.value::jsonb, '{items}', (
       SELECT COALESCE(jsonb_agg(entry ORDER BY pos), '[]'::jsonb) FROM (
         SELECT entry, pos
         FROM jsonb_array_elements((k.value::jsonb->'items') || (
           SELECT COALESCE(jsonb_agg(item || jsonb_build_object('at', extract(epoch FROM now()))
                                     ORDER BY n), '[]'::jsonb)
           FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS batch(item, n)
           JOIN messages m ON m.id = (item->>'id')::uuid AND m.folder = item->>'folder'
           JOIN email_accounts a ON a.id = m.account_id AND a.enabled AND a.user_id = $1::text::uuid
         )) WITH ORDINALITY AS q(entry, pos)
         WHERE (entry->>'at')::numeric > ${cutoff}
         ORDER BY pos DESC LIMIT ${MAX_RECONCILE_MESSAGES}
       ) recent
     ))::text
     FROM sessions s WHERE ${live} AND k.key = ${key('s.sid')} AND k.expires_at > now()`,
    [userId, JSON.stringify(items)]
  );
}

// An opt-in id is generated locally each time notifications are enabled. A first
// connection, re-enable or expired lease starts empty. Serializing this statement
// with appends avoids gaps between a snapshot and the already-open live stream.
export async function resumeAndroidAlerts(userId, sessionId, optIn) {
  if (!userId || !sessionId || !isUuid(optIn)) return null;
  const result = await query(
    `WITH lease AS (
       INSERT INTO kv_store AS k (key, value, expires_at)
       SELECT ${key('s.sid')}, jsonb_build_object('optIn', $3::text, 'items', '[]'::jsonb)::text, now() + interval '24 hours'
       FROM sessions s WHERE ${live} AND s.sid = $2
       ON CONFLICT (key) DO UPDATE SET expires_at = EXCLUDED.expires_at,
         value = CASE WHEN k.expires_at > now() AND k.value::jsonb->>'optIn' = $3
                      THEN k.value ELSE EXCLUDED.value END
       RETURNING value::jsonb->'items' AS items
     )
     SELECT p.id AS tracked, m.id, m.folder, m.category,
            left(m.from_name, 160) AS "fromName", left(m.from_email, 320) AS "fromEmail",
            left(m.subject, 320) AS subject
     FROM lease
     LEFT JOIN LATERAL jsonb_array_elements(lease.items) WITH ORDINALITY AS q(entry, pos) ON true
     LEFT JOIN LATERAL jsonb_to_record(q.entry)
         AS p(id uuid, folder text, forced boolean, "at" numeric) ON p."at" > ${cutoff}
     LEFT JOIN messages m ON m.id = p.id AND m.folder = p.folder AND NOT m.is_read AND NOT m.is_deleted
       AND EXISTS (
         SELECT 1 FROM email_accounts a WHERE a.id = m.account_id AND a.enabled AND a.user_id = $1::text::uuid
           AND (a.notifications_enabled OR p.forced)
       )
     ORDER BY q.pos`,
    [userId, sessionId, optIn]
  );
  if (!result.rows.length) return null;
  const tracked = [];
  const messages = [];
  for (const { tracked: id, ...message } of result.rows) {
    if (id) tracked.push(id);
    if (message.id) messages.push(message);
  }
  return { type: 'android_alerts', tracked, messages };
}

// A late disconnect from an old service cannot remove a later opt-in.
export async function forgetAndroidAlerts(sessionId, optIn) {
  if (!sessionId || !isUuid(optIn)) return;
  await query(`DELETE FROM kv_store WHERE key = ${key('$1')} AND value::jsonb->>'optIn' = $2`, [sessionId, optIn]);
}
