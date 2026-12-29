import { beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import https from 'https';

vi.mock('./db.js', () => ({ query: vi.fn() }));
vi.mock('./hostValidation.js', () => ({ resolveForConnection: vi.fn() }));
vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() } }));

import { query } from './db.js';
import { resolveForConnection } from './hostValidation.js';
import webPush from 'web-push';
import {
  ANDROID_PUSH_MAX_IDS,
  androidMessageDetails,
  buildAndroidPushPayload,
  hashAndroidSession,
  isValidAndroidKeys,
  sendAndroidTestPush,
} from './androidWebPush.js';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = 'user-1';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-a';
const NONCE = '11111111-1111-4111-8111-111111111111';

function androidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
}

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
  resolveForConnection.mockReset().mockResolvedValue({ lookup: vi.fn() });
  webPush.sendNotification.mockReset().mockResolvedValue({ statusCode: 201 });
});

describe('Android Web Push keys and session binding', () => {
  it('accepts a P-256 public key and 16-byte auth secret, and rejects malformed keys', () => {
    const keys = androidKeys();
    expect(isValidAndroidKeys(keys)).toBe(true);
    expect(isValidAndroidKeys({ ...keys, p256dh: keys.p256dh.slice(0, -2) })).toBe(false);
    const badPrefix = Buffer.concat([Buffer.from([5]), Buffer.from(keys.p256dh, 'base64url').subarray(1)]);
    expect(isValidAndroidKeys({ ...keys, p256dh: badPrefix.toString('base64url') })).toBe(false);
    expect(isValidAndroidKeys({ ...keys, auth: crypto.randomBytes(15).toString('base64url') })).toBe(false);
    expect(isValidAndroidKeys({ ...keys, auth: `${keys.auth}=` })).toBe(false);
    expect(isValidAndroidKeys({ ...keys, p256dh: 'not base64!' })).toBe(false);
    expect(isValidAndroidKeys({ ...keys, auth: crypto.randomBytes(17).toString('base64url') })).toBe(false);
    expect(isValidAndroidKeys(null)).toBe(false);
  });

  it('hashes the session id instead of retaining or returning the raw id', () => {
    const sessionId = 'session-secret-value';
    const hash = hashAndroidSession(sessionId);
    expect(hash).toBe(crypto.createHash('sha256').update(sessionId).digest('hex'));
    expect(hash).not.toContain(sessionId);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashAndroidSession('')).toBeNull();
  });
});

describe('minimal Android payloads', () => {
  it('sends only opaque ids, unread count and internal flags for new mail', () => {
    const payload = buildAndroidPushPayload({
      title: 'Alice', body: 'Private subject', url: `/?m=${uuid(1)}`, messageId: uuid(1),
      messages: [{ id: uuid(1), folder: 'INBOX' }], avatarMessageId: uuid(1),
      pushMessageIds: [uuid(1)], unreadCount: 4, icon: '/icon.png', badge: '/badge.png',
    });
    expect(payload).toEqual({
      type: 'mailflow_android',
      ids: [uuid(1)],
      unreadCount: 4,
    });
    expect(JSON.stringify(payload)).not.toMatch(/Alice|Private subject|icon|badge|INBOX/);
  });

  it('keeps the newest 50 valid ids last and marks clipped or dropped batches incomplete', () => {
    const ids = Array.from({ length: ANDROID_PUSH_MAX_IDS + 5 }, (_, i) => uuid(i + 1));
    const truncated = buildAndroidPushPayload({ pushMessageIds: ids });
    expect(truncated).toEqual({
      type: 'mailflow_android',
      ids: ids.slice(-ANDROID_PUSH_MAX_IDS),
      incomplete: true,
    });
    expect(truncated.ids.at(-1)).toBe(ids.at(-1));
    expect(truncated.ids.at(0)).toBe(ids[5]);

    const dropped = buildAndroidPushPayload({ pushMessageIds: ['not-a-uuid', uuid(1), undefined] });
    expect(dropped).toEqual({ type: 'mailflow_android', ids: [uuid(1)], incomplete: true });

    expect(buildAndroidPushPayload({ pushMessageIds: [uuid(1)], incomplete: true }).incomplete).toBe(true);
  });

  it('turns scheduled status into a validated scheduled id without title or body', () => {
    const scheduledId = uuid(9);
    expect(buildAndroidPushPayload({
      title: 'Subject', body: 'Not sent: reason', tag: `scheduled-${scheduledId}`,
      url: `/?scheduled=${scheduledId}`,
    })).toEqual({ type: 'mailflow_scheduled', scheduledId });
    expect(buildAndroidPushPayload({ title: 'Subject', tag: 'scheduled-not-a-uuid' }))
      .toEqual({ type: 'mailflow_android', ids: [] });
  });

  it('does not leak extras into read notices or emit invalid counters and duplicate references', () => {
    const id = uuid(5);
    expect(buildAndroidPushPayload({ type: 'mailflow_read', title: 'Private', readMessageIds: [id] }))
      .toEqual({ type: 'mailflow_read', readMessageIds: [id] });
    expect(buildAndroidPushPayload({ pushMessageIds: [id, id], unreadCount: -2 }))
      .toEqual({ type: 'mailflow_android', ids: [id] });
  });

  it('leaves the read push type unchanged', () => {
    expect(buildAndroidPushPayload({ type: 'mailflow_read', readMessageIds: [uuid(1)] }, [uuid(2)]))
      .toEqual({ type: 'mailflow_read', readMessageIds: [uuid(2)] });
    expect(buildAndroidPushPayload({ type: 'mailflow_read' })).toEqual({ type: 'mailflow_read' });
  });
});

describe('Android message details', () => {
  it("reads only the owner's unread, non-deleted, enabled-account messages and preserves request order", async () => {
    const first = uuid(1), second = uuid(2);
    query.mockResolvedValueOnce({
      rows: [
        { id: second, folder: 'INBOX', fromName: 'Bob', fromEmail: 'bob@example.com', subject: 'Second', category: 'primary' },
        { id: first, folder: 'Receipts', fromName: 'Ann', fromEmail: 'ann@example.com', subject: 'First', category: 'promotion' },
      ],
    });
    const messages = await androidMessageDetails(USER, [second, first, second]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toEqual([USER, [second, first]]);
    expect(query.mock.calls[0][0]).toContain('a.user_id = $1');
    expect(query.mock.calls[0][0]).toContain('a.enabled = true');
    expect(query.mock.calls[0][0]).toContain('m.is_read = false');
    expect(query.mock.calls[0][0]).toContain('m.is_deleted = false');
    expect(messages).toEqual([
      { id: second, folder: 'INBOX', fromName: 'Bob', fromEmail: 'bob@example.com', subject: 'Second', category: 'primary' },
      { id: first, folder: 'Receipts', fromName: 'Ann', fromEmail: 'ann@example.com', subject: 'First', category: 'promotion' },
    ]);
    expect(await androidMessageDetails(USER, [])).toEqual([]);
  });
});

describe('Android test push delivery', () => {
  const sessionId = 'session-secret-value';
  const sessionHash = hashAndroidSession(sessionId);
  const row = { id: 7, endpoint: ENDPOINT, p256dh: 'key', auth: 'auth' };

  it('sends only the test nonce to this session subscription with TTL 60', async () => {
    query.mockResolvedValueOnce({ rows: [row] });
    const result = await sendAndroidTestPush({ userId: USER, sessionHash, endpoint: ENDPOINT, nonce: NONCE });
    expect(result).toEqual({ found: true, sent: true });
    expect(query.mock.calls[0][1]).toEqual([USER, ENDPOINT, sessionHash]);
    expect(query.mock.calls[0][1]).not.toContain(sessionId);
    expect(query.mock.calls[0][0]).toContain('p.android_session_hash = $3');
    expect(query.mock.calls[0][0]).toContain("s.sess->>'userId' = s.user_id");
    expect(query.mock.calls[0][0]).toContain("COALESCE(s.sess->>'locked', 'false') = 'false'");
    expect(query.mock.calls[0][0]).toContain('s.expires_at > now()');
    expect(webPush.sendNotification).toHaveBeenCalledTimes(1);
    const [subscription, body, options] = webPush.sendNotification.mock.calls[0];
    expect(subscription).toEqual({ endpoint: ENDPOINT, keys: { p256dh: 'key', auth: 'auth' } });
    expect(JSON.parse(body)).toEqual({ type: 'mailflow_test', nonce: NONCE });
    expect(options.TTL).toBe(60);
    expect(options.agent).toBeInstanceOf(https.Agent);
  });

  it('answers not found when the endpoint is not this session Android subscription', async () => {
    const result = await sendAndroidTestPush({ userId: USER, sessionHash, endpoint: ENDPOINT, nonce: NONCE });
    expect(result).toEqual({ found: false, sent: false });
    expect(webPush.sendNotification).not.toHaveBeenCalled();
  });

  it('prunes a stale subscription only if its stored slot has not been refreshed', async () => {
    query.mockResolvedValueOnce({ rows: [row] });
    webPush.sendNotification.mockRejectedValueOnce({ statusCode: 410 });
    const result = await sendAndroidTestPush({ userId: USER, sessionHash, endpoint: ENDPOINT, nonce: NONCE });
    expect(result).toEqual({ found: true, sent: false, stale: true });
    expect(query.mock.calls[1][0]).toContain('p256dh = $4 AND auth = $5');
    expect(query.mock.calls[1][1]).toEqual([row.id, USER, sessionHash, row.p256dh, row.auth]);
  });

  it('does not send or prune when the endpoint is refused by the SSRF check', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      query.mockResolvedValueOnce({ rows: [row] });
      resolveForConnection.mockRejectedValueOnce(new Error('private address'));
      const result = await sendAndroidTestPush({ userId: USER, sessionHash, endpoint: ENDPOINT, nonce: NONCE });
      expect(result).toEqual({ found: true, sent: false });
      expect(webPush.sendNotification).not.toHaveBeenCalled();
      expect(query).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).not.toContain(ENDPOINT);
    } finally { warn.mockRestore(); }
  });
});
