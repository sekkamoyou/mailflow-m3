import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

const mocks = vi.hoisted(() => ({
  imapManager: { clearConnectCooldown: vi.fn(), connectAccount: vi.fn() },
  query: vi.fn(),
  withTransaction: vi.fn(),
  jwtVerify: vi.fn(),
}));

vi.mock('../index.js', () => ({ imapManager: mocks.imapManager }));
vi.mock('../services/db.js', () => ({ query: mocks.query, withTransaction: mocks.withTransaction }));
vi.mock('../services/encryption.js', () => ({ encrypt: (v) => v, decrypt: (v) => v }));
vi.mock('jose', () => ({ createRemoteJWKSet: vi.fn(() => ({})), jwtVerify: mocks.jwtVerify }));
vi.mock('../services/microsoftBuiltinApp.js', () => ({ MAILFLOW_MS_CLIENT_ID: 'builtin-app-id' }));

import express from 'express';
import oauthRoutes from './oauth.js';
import { androidOAuthResults, isAndroidOAuthReference } from '../services/androidOAuthResult.js';

const realFetch = globalThis.fetch;
const ENV_KEYS = ['MS_CLIENT_ID', 'MS_CLIENT_SECRET', 'MS_TENANT_ID', 'MS_REDIRECT_URI', 'MS_BUILTIN_APP',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'];

const GOOGLE_ID = '22222222-2222-4222-8222-222222222222';
const GOOGLE_ADD_ID = '33333333-3333-4333-8333-333333333333';
const MICROSOFT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNTS = {
  [GOOGLE_ID]: {
    id: GOOGLE_ID, user_id: 'user-1', email_address: 'maria@gmail.com',
    oauth_provider: 'google', imap_host: 'imap.gmail.com',
  },
  [GOOGLE_ADD_ID]: {
    id: GOOGLE_ADD_ID, user_id: 'user-1', email_address: 'maria.alt@gmail.com',
    oauth_provider: 'google', imap_host: 'imap.gmail.com',
  },
  [MICROSOFT_ID]: {
    id: MICROSOFT_ID, user_id: 'user-1', email_address: 'maria@outlook.com',
    oauth_provider: 'microsoft', imap_host: 'outlook.office365.com',
  },
};

function newSession(userId) {
  const session = { save: (cb) => cb() };
  if (userId) session.userId = userId;
  return session;
}

function ownerHint(provider, target, owner) {
  return createHash('sha256').update(`${provider}:${target}:${owner}`).digest('base64url');
}

function pick(sql, params) {
  const m = sql.match(/SELECT ([\w\s,*]+?) FROM email_accounts WHERE id = \$1 AND user_id = \$2/);
  if (!m) return null;
  const row = ACCOUNTS[params[0]];
  if (!row || row.user_id !== params[1]) return { rows: [] };
  const cols = m[1].split(',').map(c => c.trim());
  return { rows: [cols.includes('*') ? row : Object.fromEntries(cols.map(c => [c, row[c]]))] };
}

describe('Android browser OAuth one-time outcomes', () => {
  let server;
  let base;
  let sessions;
  let signedInAs;
  let statements;
  const savedEnv = {};

  beforeAll(async () => {
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const key = req.headers['x-test-session'] || 'app';
      req.session = sessions[key] || (sessions[key] = newSession());
      req.sessionID = key;
      req.apiToken = req.headers['x-api-token'] ? { id: 'token' } : null;
      next();
    });
    app.use('/oauth', oauthRoutes);
    await new Promise(resolve => { server = app.listen(0, resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  beforeEach(() => {
    for (const k of ENV_KEYS) delete process.env[k];
    ENV_KEYS.forEach((k, i) => {
      if (k.startsWith('GOOGLE_')) process.env[k] = `google-${i}`;
    });
    process.env.GOOGLE_REDIRECT_URI = 'https://mail.example/oauth/google/callback';
    androidOAuthResults.clear();
    sessions = {
      app: newSession('user-1'),
      appOther: newSession('user-1'),
      app2: newSession('user-2'),
      browser: newSession('user-1'),
      browser2: newSession('user-2'),
      locked: { ...newSession('user-1'), locked: true },
      anon: newSession(),
    };
    signedInAs = 'maria@gmail.com';
    statements = [];
    mocks.query.mockReset().mockImplementation(async (sql, params) => pick(sql, params) || { rows: [] });
    const client = {
      query: vi.fn(async (sql, params) => {
        statements.push(sql);
        if (/pg_advisory_xact_lock/.test(sql)) return { rows: [] };
        if (/UPDATE email_accounts/.test(sql)) return { rows: [], rowCount: 1 };
        if (/^SELECT \* FROM email_accounts WHERE id = \$1$/.test(sql)) {
          return { rows: ACCOUNTS[params[0]] ? [ACCOUNTS[params[0]]] : [] };
        }
        return pick(sql, params) || { rows: [] };
      }),
    };
    mocks.withTransaction.mockReset().mockImplementation(fn => fn(client));
    mocks.jwtVerify.mockReset().mockImplementation(async () => ({
      payload: { email: signedInAs, name: 'Maria', email_verified: true },
    }));
    mocks.imapManager.clearConnectCooldown.mockReset();
    mocks.imapManager.connectAccount.mockReset().mockResolvedValue(true);
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ access_token: 'at', refresh_token: 'rt', expires_in: 3600, id_token: 'idt' }),
    })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const post = (path, body, options = {}) => realFetch(`${base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/json',
      'x-test-session': options.session || 'app',
      ...(options.apiToken ? { 'x-api-token': '1' } : {}),
    },
    body: JSON.stringify(body),
  });
  const get = (path, options = {}) => realFetch(`${base}${path}`, {
    redirect: 'manual',
    headers: { 'x-test-session': options.session || 'browser' },
  });
  const startFlow = async (provider, accountId = undefined, session = 'app') => {
    const res = await post('/oauth/android/result/start', accountId ? { provider, accountId } : { provider }, { session });
    return { res, body: await res.json() };
  };
  const consume = async (reference, provider, accountId = undefined, session = 'app') =>
    (await post('/oauth/android/result/consume',
      accountId ? { reference, provider, accountId } : { reference, provider }, { session })).json();

  it('requires an authenticated, unlocked, non-token app session and validates the repair target', async () => {
    expect((await post('/oauth/android/result/start', { provider: 'google' }, { session: 'anon' })).status).toBe(401);
    expect((await post('/oauth/android/result/start', { provider: 'google' }, { session: 'locked' })).status).toBe(423);
    expect((await post('/oauth/android/result/start', { provider: 'google' }, { apiToken: true })).status).toBe(403);
    expect((await post('/oauth/android/result/start', { provider: 'yahoo' })).status).toBe(400);
    expect((await post('/oauth/android/result/start', { provider: 'google', accountId: 'nope' })).status).toBe(404);
    // user-2's session cannot name user-1's account (and learns nothing but 404).
    expect((await post('/oauth/android/result/start', { provider: 'google', accountId: GOOGLE_ID }, { session: 'app2' })).status).toBe(404);
    expect((await post('/oauth/android/result/start', { provider: 'microsoft', accountId: GOOGLE_ID })).status).toBe(404);
    expect(androidOAuthResults.size()).toBe(0);

    const { res, body } = await startFlow('google', GOOGLE_ID);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(isAndroidOAuthReference(body.reference)).toBe(true);
    expect(Object.keys(body).sort()).toEqual(['expiresIn', 'reference']);
    expect(JSON.stringify(body)).not.toMatch(/maria|@|gmail|user-1/);
    expect(await consume(body.reference, 'google', GOOGLE_ID)).toEqual({ status: 'pending' });

    // Wrong session, user, provider or repair target cannot read or delete the pending flow.
    expect(await consume(body.reference, 'google', GOOGLE_ID, 'appOther')).toEqual({ status: 'missing' });
    expect(await consume(body.reference, 'google', GOOGLE_ID, 'app2')).toEqual({ status: 'missing' });
    expect(await consume(body.reference, 'microsoft', GOOGLE_ID)).toEqual({ status: 'missing' });
    expect(await consume(body.reference, 'google')).toEqual({ status: 'missing' });
    expect(await consume(body.reference, 'google', GOOGLE_ADD_ID)).toEqual({ status: 'missing' });
    expect(await consume(body.reference, 'google', GOOGLE_ID)).toEqual({ status: 'pending' });

    // Consume has the same session/unlocked/token gates.
    expect((await post('/oauth/android/result/consume', { reference: body.reference, provider: 'google' }, { session: 'anon' })).status).toBe(401);
    expect((await post('/oauth/android/result/consume', { reference: body.reference, provider: 'google' }, { session: 'locked' })).status).toBe(423);
    expect((await post('/oauth/android/result/consume', { reference: body.reference, provider: 'google' }, { apiToken: true })).status).toBe(403);
  });

  it('binds the browser flow only for the matching browser user, provider and repair target', async () => {
    const { body } = await startFlow('google', GOOGLE_ID);
    const ref = body.reference;
    const query = (provider, accountId, owner, flow = ref) =>
      `provider=x&owner=${ownerHint(provider, accountId, owner)}&accountId=${accountId}&flow=${flow}`;

    expect((await get(`/oauth/android/google?${query('google', GOOGLE_ID, 'user-1', 'ref_000000000000000000000000')}`)).status).toBe(409);
    expect((await get(`/oauth/android/google?${query('google', GOOGLE_ID, 'user-2')}`, { session: 'browser2' })).status).toBe(409);
    expect((await get(`/oauth/android/microsoft?${query('microsoft', GOOGLE_ID, 'user-1')}`)).status).toBe(409);
    expect((await get(`/oauth/android/google?${query('google', GOOGLE_ADD_ID, 'user-1')}`)).status).toBe(409);
    expect(sessions.browser.oauthNonce).toBeUndefined();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(androidOAuthResults.size()).toBe(1);

    const start = await get(`/oauth/android/google?${query('google', GOOGLE_ID, 'user-1')}`);
    expect(start.status).toBe(302);
    const location = start.headers.get('location');
    expect(location).toMatch(/^https:\/\/accounts\.google\.com\//);
    expect(location).not.toContain(ref);
    expect(location).not.toContain('maria');
    expect(new URL(location).searchParams.has('flow')).toBe(false);
    expect(sessions.browser.androidFlow).toBe(ref);
    expect(sessions.browser.oauthNonce).toBeTruthy();
  });

  it('records wrong-account only after the browser state nonce succeeds and consumes it once for the app session', async () => {
    const { body } = await startFlow('google', GOOGLE_ID);
    const ref = body.reference;
    const start = await get(`/oauth/android/google?owner=${ownerHint('google', GOOGLE_ID, 'user-1')}&accountId=${GOOGLE_ID}&flow=${ref}`);
    expect(start.status).toBe(302);
    const nonce = sessions.browser.oauthNonce;

    // A callback without the matching state nonce is rejected and records nothing.
    signedInAs = 'other@gmail.com';
    const forged = await get(`/oauth/google/callback?code=c&state=wrong`, { session: 'browser' });
    expect(forged.headers.get('location')).toMatch(/^\/\?oauth_error=/);
    expect(await consume(ref, 'google', GOOGLE_ID)).toEqual({ status: 'pending' });
    expect(globalThis.fetch).not.toHaveBeenCalled();

    const callback = await get(`/oauth/google/callback?code=c&state=${nonce}`, { session: 'browser' });
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/?oauth_error=wrong_account&oauth_result=1');
    expect(statements.some(sql => /UPDATE email_accounts|INSERT INTO email_accounts/.test(sql))).toBe(false);

    // The web-only /oauth/result still sees its own browser-session outcome exactly once.
    const web = await get('/oauth/result', { session: 'browser' });
    expect(await web.json()).toEqual({
      result: { error: 'wrong_account', signedInAs: 'other@gmail.com', expected: 'maria@gmail.com' },
    });
    expect(await (await get('/oauth/result', { session: 'browser' })).json()).toEqual({ result: null });

    // Another app session cannot consume or delete the outcome; the starting app session gets it once.
    expect(await consume(ref, 'google', GOOGLE_ID, 'app2')).toEqual({ status: 'missing' });
    expect(await consume(ref, 'google', GOOGLE_ID, 'appOther')).toEqual({ status: 'missing' });
    expect(await consume(ref, 'google', GOOGLE_ID)).toEqual({
      status: 'done',
      result: { error: 'wrong_account', signedInAs: 'other@gmail.com', expected: 'maria@gmail.com' },
    });
    expect(await consume(ref, 'google', GOOGLE_ID)).toEqual({ status: 'missing' });
    expect(String(callback.headers.get('location'))).not.toContain('other@gmail.com');
  });

  it('records a successful repair outcome and consumes it once from the starting app session', async () => {
    const { body } = await startFlow('google', GOOGLE_ID);
    const ref = body.reference;
    const start = await get(`/oauth/android/google?owner=${ownerHint('google', GOOGLE_ID, 'user-1')}&accountId=${GOOGLE_ID}&flow=${ref}`);
    expect(start.status).toBe(302);
    const nonce = sessions.browser.oauthNonce;

    const callback = await get(`/oauth/google/callback?code=c&state=${nonce}`, { session: 'browser' });
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/?oauth_success=google&oauth_result=1');
    expect(String(callback.headers.get('location'))).not.toContain('maria@gmail.com');
    expect(sessions.browser.androidFlow).toBeUndefined();

    // Web-only /oauth/result still has its browser-session outcome.
    const web = await (await get('/oauth/result', { session: 'browser' })).json();
    expect(web.result).toMatchObject({
      provider: 'google', accountId: GOOGLE_ID, email: 'maria@gmail.com', connection: 'connected',
    });

    expect(await consume(ref, 'google', GOOGLE_ID, 'app2')).toEqual({ status: 'missing' });
    const outcome = await consume(ref, 'google', GOOGLE_ID);
    expect(outcome).toMatchObject({
      status: 'done',
      result: { provider: 'google', accountId: GOOGLE_ID, email: 'maria@gmail.com', connection: 'connected' },
    });
    expect(await consume(ref, 'google', GOOGLE_ID)).toEqual({ status: 'missing' });
  });

  it('records a provider error callback only when the browser state nonce matches', async () => {
    const { body } = await startFlow('google');
    const ref = body.reference;
    const start = await get(`/oauth/android/google?owner=${ownerHint('google', '', 'user-1')}&flow=${ref}`);
    expect(start.status).toBe(302);
    const nonce = sessions.browser.oauthNonce;

    const unsigned = await get('/oauth/google/callback?error=access_denied', { session: 'browser' });
    expect(unsigned.status).toBe(302);
    expect(await consume(ref, 'google')).toEqual({ status: 'pending' });

    const signed = await get(`/oauth/google/callback?error=access_denied&state=${nonce}`, { session: 'browser' });
    expect(signed.status).toBe(302);
    expect(await consume(ref, 'google')).toEqual({
      status: 'done', result: { provider: 'google', error: 'oauth_failed' },
    });
    expect(await consume(ref, 'google')).toEqual({ status: 'missing' });
  });
});
