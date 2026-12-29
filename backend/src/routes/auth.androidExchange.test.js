import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/db.js', () => ({ query: vi.fn(), pool: {} }));
vi.mock('../index.js', () => ({
  imapManager: { connectAllForUser: vi.fn(), disconnectUser: vi.fn(), closeSockets: vi.fn() },
}));
vi.mock('../services/encryption.js', () => ({ decrypt: value => value, encrypt: value => value }));
vi.mock('../services/pushNotifications.js', () => ({ pushConfigured: false }));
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
vi.mock('../services/kvStore.js', () => ({ kv: { set: vi.fn() } }));
vi.mock('../services/rateLimiter.js', () => ({ consume: vi.fn(async () => ({ limited: false })), reset: vi.fn() }));
vi.mock('../services/androidLogin.js', () => ({
  issueAndroidGrant: vi.fn(),
  redeemAndroidGrant: vi.fn(),
}));

import express from 'express';
import authRoutes from './auth.js';
import { redeemAndroidGrant } from '../services/androidLogin.js';
import { imapManager } from '../index.js';

describe('POST /api/auth/android/exchange provider session handoff', () => {
  let srv, base, current, saved, regenerated;

  function makeSession(initial = {}) {
    const session = { ...initial };
    session.save = cb => { saved = true; cb(); };
    session.regenerate = cb => {
      regenerated = true;
      const next = makeSession();
      for (const key of Object.keys(session)) delete session[key];
      Object.assign(session, next);
      cb();
    };
    return session;
  }

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.session = current; next(); });
    app.use('/api/auth', authRoutes);
    await new Promise(resolve => { srv = app.listen(0, resolve); });
    base = `http://127.0.0.1:${srv.address().port}`;
  });
  afterAll(async () => { await new Promise(resolve => srv.close(resolve)); });
  beforeEach(() => {
    current = makeSession();
    saved = false;
    regenerated = false;
    redeemAndroidGrant.mockReset();
    imapManager.connectAllForUser.mockReset();
  });

  const exchange = async body => {
    const res = await fetch(`${base}/api/auth/android/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };

  it('carries only the provider logout link into the regenerated app session', async () => {
    redeemAndroidGrant.mockResolvedValueOnce({
      id: 'user-7', username: 'maria', is_admin: false,
      oidc_provider_id: 'provider-1', oidc_id_token: 'id-token-1',
      locked: true, reauthPassword: 'must-not-copy', oidcPending: { state: 'x' },
    });

    const res = await exchange({ code: 'c'.repeat(43), verifier: 'v'.repeat(43) });

    expect(res).toEqual({ status: 200, json: { ok: true } });
    expect(regenerated).toBe(true);
    expect(saved).toBe(true);
    expect(current.userId).toBe('user-7');
    expect(current.username).toBe('maria');
    expect(current.isAdmin).toBe(false);
    expect(current.oidcProviderId).toBe('provider-1');
    expect(current.oidcIdToken).toBe('id-token-1');
    expect(current.locked).toBeUndefined();
    expect(current.reauthPassword).toBeUndefined();
    expect(current.oidcPending).toBeUndefined();
    expect(imapManager.connectAllForUser).toHaveBeenCalledWith('user-7');
    expect(redeemAndroidGrant).toHaveBeenCalledWith('c'.repeat(43), 'v'.repeat(43));
  });

  it('leaves provider fields absent for a password session and ignores non-string values', async () => {
    redeemAndroidGrant.mockResolvedValueOnce({
      id: 'user-8', username: 'sam', is_admin: true,
      oidc_provider_id: '', oidc_id_token: { token: 'not-a-string' },
    });

    const res = await exchange({ code: 'c'.repeat(43), verifier: 'v'.repeat(43) });

    expect(res).toEqual({ status: 200, json: { ok: true } });
    expect(current.userId).toBe('user-8');
    expect(current.isAdmin).toBe(true);
    expect(current).not.toHaveProperty('oidcProviderId');
    expect(current).not.toHaveProperty('oidcIdToken');
  });

  it('refuses an already signed-in session and an expired grant', async () => {
    current = makeSession({ userId: 'existing' });
    expect((await exchange({ code: 'c'.repeat(43), verifier: 'v'.repeat(43) })).status).toBe(403);
    expect(redeemAndroidGrant).not.toHaveBeenCalled();

    current = makeSession();
    redeemAndroidGrant.mockResolvedValueOnce(null);
    expect((await exchange({ code: 'c'.repeat(43), verifier: 'v'.repeat(43) })).status).toBe(401);
    expect(regenerated).toBe(false);
  });
});
