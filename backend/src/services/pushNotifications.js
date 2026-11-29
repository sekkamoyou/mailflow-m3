import webPush from 'web-push';
import { query } from './db.js';
import { notificationAvatarUrl } from './notificationAvatar.js';
import { selectPushUrgency } from './pushPriorities.js';
import { UUID_RE } from '../utils/uuid.js';

const vapidPublicKey  = process.env.VAPID_PUBLIC_KEY;
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
// subject must be either a mailto: or an https: URL identifying the sender
const vapidSubject =
  process.env.VAPID_SUBJECT ||
  (process.env.APP_URL ? process.env.APP_URL : 'mailto:admin@mailflow.local');

// shortcut: recent notification receipts live in this process; after a restart,
// background dismissal resumes when the updated worker displays another arrival.
const displayedMail = new Map();
const RECEIPT_TTL = 24 * 60 * 60 * 1000;

export function recordMailNotification(userId, { endpoint, notificationId, messageIds }) {
  if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 2048 ||
      typeof notificationId !== 'string' || !UUID_RE.test(notificationId) ||
      !Array.isArray(messageIds) || messageIds.length > 25 ||
      !messageIds.every(id => typeof id === 'string' && UUID_RE.test(id))) return false;
  const key = userId + '\n' + endpoint;
  if (!messageIds.length) {
    if (displayedMail.get(key)?.notificationId === notificationId) displayedMail.delete(key);
    return true;
  }
  displayedMail.delete(key);
  displayedMail.set(key, { userId, endpoint, notificationId, pending: new Set(messageIds), expires: Date.now() + RECEIPT_TTL });
  if (displayedMail.size > 1024) displayedMail.delete(displayedMail.keys().next().value);
  return true;
}

export async function sendReadPush(userId, messageIds) {
  if (!pushConfigured || !displayedMail.size) return;
  const read = new Set(messageIds);
  const byEndpoint = new Map();
  const now = Date.now();
  for (const [key, receipt] of displayedMail) {
    if (receipt.expires <= now) {
      displayedMail.delete(key);
      continue;
    }
    if (receipt.userId !== userId) continue;
    const affected = [...receipt.pending].filter(id => read.has(id));
    if (!affected.length) continue;
    byEndpoint.set(receipt.endpoint, affected);
    for (const id of affected) receipt.pending.delete(id);
  }
  if (byEndpoint.size) await sendPushToUser(userId, { type: 'mailflow_read' }, byEndpoint);
}

export const pushConfigured = !!(vapidPublicKey && vapidPrivateKey);

if (pushConfigured) {
  webPush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
} else {
  console.log('Push notifications disabled: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY not set.');
}

/**
 * Send a Web Push notification to every subscribed device for a user.
 * Stale subscriptions (410 / 404 from the push service) are pruned automatically.
 * Errors from individual devices never throw — they are logged and skipped so
 * one bad subscription can't block delivery to the rest.
 */
export async function sendPushToUser(userId, payload, readByEndpoint) {
  if (!pushConfigured) return;

  const result = await query(
    `SELECT p.id, p.endpoint, p.p256dh, p.auth, u.preferences->'pushPriorities' AS push_priorities
     FROM push_subscriptions p JOIN users u ON u.id = p.user_id WHERE p.user_id = $1
     ${readByEndpoint ? 'AND p.endpoint = ANY($2::text[])' : ''}`,
    readByEndpoint ? [userId, [...readByEndpoint.keys()]] : [userId]
  );
  if (result.rows.length === 0) return;

  const { avatarMessageId, pushMessageIds, ...notification } = payload;
  const ids = Array.isArray(pushMessageIds) ? pushMessageIds.filter(id => typeof id === 'string' && UUID_RE.test(id)) : [];
  let urgency = 'high';
  if (ids.length) {
    try {
      const categories = await query(
        `SELECT m.category FROM messages m JOIN email_accounts a ON a.id = m.account_id
         WHERE m.id = ANY($1::uuid[]) AND a.user_id = $2 AND m.is_deleted = false`,
        [ids, userId]
      );
      urgency = selectPushUrgency(result.rows[0].push_priorities, categories.rows.map(row => row.category));
    } catch {
      // A classification lookup failure must not drop a new-mail notification.
      console.warn('Push priority lookup failed; sending with high urgency');
    }
  }
  const staleIds = [];

  await Promise.allSettled(result.rows.map(async (row) => {
    const subscription = {
      endpoint: row.endpoint,
      keys: { p256dh: row.p256dh, auth: row.auth },
    };
    try {
      const avatar = notificationAvatarUrl(row.id, avatarMessageId);
      const body = JSON.stringify(readByEndpoint
        ? { ...notification, readMessageIds: readByEndpoint.get(row.endpoint) }
        : { ...notification, ...(avatar ? { avatar } : {}) });
      await webPush.sendNotification(subscription, body, {
        // TTL: how long (seconds) the push service should retain an undelivered message.
        // 24 hours is reasonable for email notifications — if the device is offline
        // longer than that, the notification is no longer timely.
        TTL: readByEndpoint ? 90 : 86400,
        urgency,
      });
    } catch (err) {
      if (err.statusCode === 410 || err.statusCode === 404) {
        // Push service has invalidated this subscription — remove it.
        staleIds.push(row.id);
      } else {
        console.warn(`Push send failed for user ${userId} endpoint ${row.endpoint.slice(0, 40)}…:`, err.message);
      }
    }
  }));

  if (staleIds.length > 0) {
    await query('DELETE FROM push_subscriptions WHERE id = ANY($1)', [staleIds])
      .catch(err => console.error('Failed to prune stale push subscriptions:', err.message));
  }
}
