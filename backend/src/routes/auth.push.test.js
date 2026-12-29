import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import https from 'https';

vi.mock('../services/db.js', () => ({ query: vi.fn(), pool: {}, withTransaction: vi.fn() }));
vi.mock('../index.js', () => ({
  imapManager: {
    connectAllForUser: vi.fn(), disconnectUser: vi.fn(), closeSockets: vi.fn(), broadcast: vi.fn(),
    scheduleCountRefresh: vi.fn(),
  },
}));
vi.mock('../services/encryption.js', () => ({ decrypt: value => value, encrypt: value => value }));
vi.mock('../services/pushNotifications.js', () => ({ pushConfigured: true, recordMailNotification: vi.fn(() => true) }));
vi.mock('../services/hostValidation.js', () => ({ validateHost: vi.fn(), resolveForConnection: vi.fn() }));
vi.mock('../services/smtpTransport.js', () => ({ createSmtpTransport: vi.fn() }));
vi.mock('../services/connectionPolicy.js', () => ({ getConnectionPolicy: vi.fn() }));
vi.mock('../services/authLimiter.js', () => ({ authLimiterConfig: { maxRequests: 10, windowMs: 900000 } }));
vi.mock('../services/authEvents.js', () => ({ logAuthEvent: vi.fn() }));
vi.mock('../services/mailer.js', () => ({
  sendSystemEmail: vi.fn(),
  SystemEmailNotConfigured: class SystemEmailNotConfigured extends Error {},
}));
vi.mock('./oidc.js', () => ({ buildEndSessionUrl: vi.fn(async () => null) }));
vi.mock('../services/categorizer.js', () => ({ invalidateGlobalCategorizationCache: vi.fn() }));
vi.mock('../services/kvStore.js', () => ({ kv: {} }));
vi.mock('../services/rateLimiter.js', () => ({ consume: vi.fn(), reset: vi.fn() }));
vi.mock('../services/userSessions.js', () => ({ destroyUserSessions: vi.fn() }));
vi.mock('../services/androidLogin.js', () => ({ issueAndroidGrant: vi.fn(), redeemAndroidGrant: vi.fn() }));
vi.mock('../services/lastSeen.js', () => ({ touchLastSeen: vi.fn() }));
vi.mock('../services/userIdentities.js', () => ({ removeIdentitiesForPasswordReset: vi.fn() }));
vi.mock('../services/aiNewUsers.js', () => ({ aiEnabledForNewUser: vi.fn() }));
vi.mock('../services/firstUserRegistration.js', () => ({ firstUserRegistrationAllowed: vi.fn() }));
vi.mock('../services/secondFactor.js', () => ({
  beginSecondFactor: vi.fn(), completePendingLogin: vi.fn(), createTrustedDevice: vi.fn(),
  maskEmail: vi.fn(), pendingSignIn: vi.fn(), sendEmailOtpCode: vi.fn(),
}));
vi.mock('../services/apiTokenReauth.js', () => ({
  confirmReauth: vi.fn(), reauthFor: vi.fn(), reauthState: vi.fn(), userForReauth: vi.fn(),
}));
vi.mock('../services/sessionLifetime.js', () => ({
  DEFAULT_SESSION_DAYS: 30, parseSessionDays: vi.fn(), rememberSessionDays: vi.fn(), sessionLifetimeMs: vi.fn(),
}));
vi.mock('../services/accountRules.js', () => ({ passwordProblem: vi.fn(() => null) }));
vi.mock('../services/lockComposeStash.js', () => ({
  STASH_TOKEN_RE: /^x$/, putStash: vi.fn(), takeStash: vi.fn(), clearSessionStashes: vi.fn(),
}));
vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() } }));

import express from 'express';
import webPush from 'web-push';
import authRoutes from './auth.js';
import { query } from '../services/db.js';
import { validateHost, resolveForConnection } from '../services/hostValidation.js';
import { consume } from '../services/rateLimiter.js';

const USER = 'user-a';
const SESSION_ID = 'session-secret-value';
const SESSION_HASH = crypto.createHash('sha256').update(SESSION_ID, 'utf8').digest('hex');
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-a';
const NONCE = '11111111-1111-4111-8111-111111111111';
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function androidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
}

describe('push routes for browser and Android subscriptions', () => {
  let srv, base, currentSession, currentSessionId, currentApiToken, originalKey;

  beforeAll(async () => {
    originalKey = process.env.VAPID_PUBLIC_KEY;
    process.env.VAPID_PUBLIC_KEY = 'test-public-key';
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.session = currentSession;
      if (currentSessionId !== undefined) req.sessionID = currentSessionId;
      if (currentApiToken) req.apiToken = currentApiToken;
      next();
    });
    app.use('/api/auth', authRoutes);
    await new Promise(resolve => { srv = app.listen(0, resolve); });
    base = `http://127.0.0.1:${srv.address().port}`;
  });
  afterAll(async () => {
    if (originalKey === undefined) delete process.env.VAPID_PUBLIC_KEY;
    else process.env.VAPID_PUBLIC_KEY = originalKey;
    await new Promise(resolve => srv.close(resolve));
  });
  beforeEach(() => {
    currentSession = { userId: USER };
    currentSessionId = SESSION_ID;
    currentApiToken = undefined;
    query.mockReset().mockResolvedValue({ rows: [] });
    validateHost.mockReset().mockResolvedValue(null);
    resolveForConnection.mockReset().mockResolvedValue({ lookup: vi.fn() });
    consume.mockReset().mockResolvedValue({ limited: false, resetMs: 0 });
    webPush.sendNotification.mockReset().mockResolvedValue({ statusCode: 201 });
  });

  const get = async path => {
    const res = await fetch(`${base}${path}`);
    return { status: res.status, json: await res.json() };
  };
  const post = async (path, body) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* empty or non-JSON body */ }
    return { status: res.status, json, headers: res.headers };
  };

  it('advertises Android push support alongside the VAPID public key', async () => {
    expect(await get('/api/auth/push/vapid-key')).toEqual({
      status: 200, json: { publicKey: 'test-public-key', androidPush: 1 },
    });
  });

  it('preserves browser subscriptions with a nullable Android session hash', async () => {
    const res = await post('/api/auth/push/subscribe', {
      endpoint: ENDPOINT, keys: { p256dh: 'browser-key', auth: 'browser-auth' },
    });
    expect(res).toEqual({ status: 200, json: { ok: true }, headers: expect.any(Headers) });
    expect(validateHost).toHaveBeenCalledWith('fcm.googleapis.com');
    expect(query.mock.calls[0][0]).toContain('android_session_hash');
    expect(query.mock.calls[0][0]).toContain('ON CONFLICT (user_id, endpoint)');
    expect(query.mock.calls[0][1]).toEqual([USER, ENDPOINT, 'browser-key', 'browser-auth', null]);
  });

  it('stores Android keys bound to the hash of the current session id, never the raw id', async () => {
    const keys = androidKeys();
    const res = await post('/api/auth/push/subscribe', { endpoint: ENDPOINT, keys, android: true });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
    expect(validateHost).toHaveBeenCalledWith('fcm.googleapis.com');
    expect(query.mock.calls[0][1]).toEqual([USER, ENDPOINT, keys.p256dh, keys.auth, SESSION_HASH]);
    expect(query.mock.calls[0][1]).not.toContain(SESSION_ID);
    expect(query.mock.calls[0][0]).toContain('SET p256dh = $3, auth = $4, android_session_hash = $5');
  });

  it('rejects malformed Android keys, non-HTTPS endpoints, refused hosts and API tokens', async () => {
    const keys = androidKeys();
    const badPrefix = Buffer.concat([Buffer.from([5]), Buffer.from(keys.p256dh, 'base64url').subarray(1)]);
    const rejected = [
      [{ endpoint: ENDPOINT, keys: { ...keys, p256dh: keys.p256dh.slice(0, -2) }, android: true }, 400],
      [{ endpoint: ENDPOINT, keys: { ...keys, p256dh: badPrefix.toString('base64url') }, android: true }, 400],
      [{ endpoint: ENDPOINT, keys: { ...keys, auth: crypto.randomBytes(15).toString('base64url') }, android: true }, 400],
      [{ endpoint: ENDPOINT, keys: { ...keys, auth: `${keys.auth}=` }, android: true }, 400],
      [{ endpoint: 'http://fcm.googleapis.com/fcm/send/x', keys, android: true }, 400],
      [{ endpoint: 'not a url', keys, android: true }, 400],
    ];
    for (const [body, status] of rejected) {
      query.mockClear();
      const res = await post('/api/auth/push/subscribe', body);
      expect(res.status).toBe(status);
      expect(query).not.toHaveBeenCalled();
    }

    validateHost.mockResolvedValueOnce('Private address');
    expect((await post('/api/auth/push/subscribe', { endpoint: ENDPOINT, keys, android: true })).status).toBe(400);
    expect(query).not.toHaveBeenCalled();

    currentApiToken = { id: 'token-1' };
    expect((await post('/api/auth/push/subscribe', { endpoint: ENDPOINT, keys, android: true })).status).toBe(403);
    currentApiToken = undefined;
    currentSessionId = undefined;
    expect((await post('/api/auth/push/subscribe', { endpoint: ENDPOINT, keys, android: true })).status).toBe(401);
    currentSession = {};
    currentSessionId = SESSION_ID;
    expect((await post('/api/auth/push/subscribe', { endpoint: ENDPOINT, keys, android: true })).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it("returns details for the user's unread enabled-account messages in the requested order", async () => {
    const first = uuid(1), second = uuid(2);
    query.mockResolvedValueOnce({
      rows: [
        { id: second, folder: 'INBOX', fromName: 'Bob', fromEmail: 'bob@example.com', subject: 'Second', category: 'primary' },
        { id: first, folder: 'Receipts', fromName: 'Ann', fromEmail: 'ann@example.com', subject: 'First', category: 'promotion' },
      ],
    });
    const res = await post('/api/auth/push/android-details', { ids: [second, first, second] });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      messages: [
        { id: second, folder: 'INBOX', fromName: 'Bob', fromEmail: 'bob@example.com', subject: 'Second', category: 'primary' },
        { id: first, folder: 'Receipts', fromName: 'Ann', fromEmail: 'ann@example.com', subject: 'First', category: 'promotion' },
      ],
    });
    expect(query.mock.calls[0][1]).toEqual([USER, [second, first]]);
    expect(query.mock.calls[0][0]).toContain('a.user_id = $1');
    expect(query.mock.calls[0][0]).toContain('a.enabled = true');
    expect(query.mock.calls[0][0]).toContain('m.is_read = false');
    expect(query.mock.calls[0][0]).toContain('m.is_deleted = false');

    query.mockClear();
    expect((await post('/api/auth/push/android-details', { ids: [] })).json).toEqual({ messages: [] });
    expect(query).not.toHaveBeenCalled();
    expect((await post('/api/auth/push/android-details', { ids: Array.from({ length: 51 }, (_, i) => uuid(i)) })).status).toBe(400);
    expect((await post('/api/auth/push/android-details', { ids: ['bad'] })).status).toBe(400);
    currentApiToken = { id: 'token-1' };
    expect((await post('/api/auth/push/android-details', { ids: [first] })).status).toBe(403);
    expect(query).not.toHaveBeenCalled();
    currentApiToken = undefined;
    currentSession = {};
    expect((await post('/api/auth/push/android-details', { ids: [first] })).status).toBe(401);
  });

  it('sends a test push only to the current session Android subscription with TTL 60', async () => {
    const row = { id: 9, endpoint: ENDPOINT, p256dh: 'android-key', auth: 'android-auth' };
    query.mockResolvedValueOnce({ rows: [row] });
    const res = await post('/api/auth/push/test', { endpoint: ENDPOINT, nonce: NONCE });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
    expect(consume).toHaveBeenCalledWith(`push-test:${USER}`, 5, 60000);
    expect(query.mock.calls[0][1]).toEqual([USER, ENDPOINT, SESSION_HASH]);
    expect(query.mock.calls[0][1]).not.toContain(SESSION_ID);
    expect(query.mock.calls[0][0]).toContain('p.android_session_hash = $3');
    expect(query.mock.calls[0][0]).toContain("COALESCE(s.sess->>'locked', 'false') = 'false'");
    expect(webPush.sendNotification).toHaveBeenCalledTimes(1);
    const [subscription, body, options] = webPush.sendNotification.mock.calls[0];
    expect(subscription).toEqual({ endpoint: ENDPOINT, keys: { p256dh: 'android-key', auth: 'android-auth' } });
    expect(JSON.parse(body)).toEqual({ type: 'mailflow_test', nonce: NONCE });
    expect(options).toMatchObject({ TTL: 60 });
    expect(options.agent).toBeInstanceOf(https.Agent);
  });

  it('rate limits test pushes, validates input and only finds this session Android row', async () => {
    consume.mockResolvedValueOnce({ limited: true, resetMs: 30000 });
    const limited = await post('/api/auth/push/test', { endpoint: ENDPOINT, nonce: NONCE });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('30');
    expect(query).not.toHaveBeenCalled();
    expect(webPush.sendNotification).not.toHaveBeenCalled();

    consume.mockReset().mockResolvedValue({ limited: false, resetMs: 0 });
    expect((await post('/api/auth/push/test', { endpoint: ENDPOINT, nonce: 'bad' })).status).toBe(400);
    expect((await post('/api/auth/push/test', { endpoint: 'http://fcm.googleapis.com/x', nonce: NONCE })).status).toBe(400);
    expect(consume).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();

    expect((await post('/api/auth/push/test', { endpoint: ENDPOINT, nonce: NONCE })).status).toBe(404);
    currentApiToken = { id: 'token-1' };
    expect((await post('/api/auth/push/test', { endpoint: ENDPOINT, nonce: NONCE })).status).toBe(403);
  });

  it('prunes a stale test subscription only when its stored slot still matches', async () => {
    const row = { id: 9, endpoint: ENDPOINT, p256dh: 'android-key', auth: 'android-auth' };
    query.mockResolvedValueOnce({ rows: [row] });
    webPush.sendNotification.mockRejectedValueOnce({ statusCode: 410 });
    const res = await post('/api/auth/push/test', { endpoint: ENDPOINT, nonce: NONCE });
    expect(res.status).toBe(410);
    expect(query.mock.calls[1][0]).toContain('p256dh = $4 AND auth = $5');
    expect(query.mock.calls[1][1]).toEqual([row.id, USER, SESSION_HASH, row.p256dh, row.auth]);
  });

  it('does not send or prune when the test endpoint fails the SSRF check and hides its address', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      query.mockResolvedValueOnce({ rows: [{ id: 9, endpoint: ENDPOINT, p256dh: 'k', auth: 'a' }] });
      resolveForConnection.mockRejectedValueOnce(new Error('private address'));
      const res = await post('/api/auth/push/test', { endpoint: ENDPOINT, nonce: NONCE });
      expect(res.status).toBe(502);
      expect(webPush.sendNotification).not.toHaveBeenCalled();
      expect(query).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).not.toContain(ENDPOINT);
    } finally { warn.mockRestore(); }
  });
});
