import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';

vi.mock('./db.js', () => ({ query: vi.fn() }));
vi.mock('./kvStore.js', () => ({ kv: { set: vi.fn() } }));
import { query } from './db.js';
import { kv } from './kvStore.js';
import { issueAndroidGrant, redeemAndroidGrant } from './androidLogin.js';

const digest = s => createHash('sha256').update(s).digest('base64url');
const verifier = randomBytes(32).toString('base64url');
const challenge = digest(verifier);
const request = () => ({ sessionID: 'web-session', session: { userId: '7' }, body: { ownerId: '7', challenge } });
const reply = () => ({ set: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() });
beforeEach(() => vi.clearAllMocks());

describe('Android app login', () => {
  it('binds a short-lived, single-use code to the active browser session and verifier', async () => {
    kv.set.mockResolvedValueOnce('OK');
    const res = reply();
    await issueAndroidGrant(request(), res);
    expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    const { code } = res.json.mock.calls[0][0];
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [key, value, options] = kv.set.mock.calls[0];
    expect(key).toBe('android_grant:' + digest(code));
    expect(JSON.parse(value)).toEqual({ sid: 'web-session', ownerId: '7', challenge });
    expect(options).toEqual({ EX: 60, NX: true });
    query.mockResolvedValueOnce({ rows: [{ id: '7' }] }).mockResolvedValueOnce({ rows: [] });
    expect(await redeemAndroidGrant(code, verifier)).toEqual({ id: '7' });
    expect(query.mock.calls[0][1]).toEqual([key, challenge]);
    expect(await redeemAndroidGrant(code, verifier)).toBeNull();
  });
  it('refuses a token, a locked or signed-out browser, another account and malformed challenges', async () => {
    for (const patch of [{ apiToken: {} }, { session: {} }, { session: { userId: '7', locked: true } },
      { session: { userId: '8' } }, { body: { ownerId: '7', challenge: ['bogus'] } }]) {
      const res = reply();
      await issueAndroidGrant({ ...request(), ...patch }, res);
      expect(res.status).toHaveBeenCalled();
    }
    expect(kv.set).not.toHaveBeenCalled();
    expect(await redeemAndroidGrant(null, verifier)).toBeNull();
    expect(await redeemAndroidGrant(verifier, 'wrong')).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });
});
