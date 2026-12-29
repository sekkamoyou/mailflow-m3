import { describe, expect, it } from 'vitest';
import { createAndroidOAuthResults, isAndroidOAuthReference } from './androidOAuthResult.js';

function setup(options = {}) {
  let clock = 1_000_000;
  let counter = 0;
  const store = createAndroidOAuthResults({
    ttlMs: 60_000,
    maxEntries: 2,
    now: () => clock,
    randomReference: () => `ref_${String(++counter).padStart(24, 'a')}`,
    ...options,
  });
  return {
    store,
    advance(ms) { clock += ms; },
  };
}

const base = {
  userId: 'user-1',
  sessionId: 'sid-1',
  provider: 'google',
  repairAccountId: '11111111-1111-4111-8111-111111111111',
};

describe('androidOAuthResults bounded one-time outcome store', () => {
  it('creates an opaque bounded reference bound to the app session, provider and repair target', () => {
    const { store } = setup();
    const first = store.start(base);
    expect(isAndroidOAuthReference(first.reference)).toBe(true);
    expect(first.reference).not.toContain('user-1');
    expect(first.reference).not.toMatch(/@/);
    expect(first.expiresIn).toBe(60);
    expect(JSON.stringify(first)).not.toMatch(/user-1|session|google|11111111/);
    expect(store.size()).toBe(1);
    expect(store.bind(first.reference, { userId: 'user-1', provider: 'google', repairAccountId: base.repairAccountId }))
      .toEqual({ expiresAt: 1_060_000 });
    expect(store.bind(first.reference, { userId: 'user-2', provider: 'google', repairAccountId: base.repairAccountId })).toBeNull();
    expect(store.bind(first.reference, { userId: 'user-1', provider: 'microsoft', repairAccountId: base.repairAccountId })).toBeNull();
    expect(store.bind(first.reference, { userId: 'user-1', provider: 'google', repairAccountId: null })).toBeNull();
  });

  it('stays pending until the browser callback completes, then consumes exactly once', () => {
    const { store } = setup();
    const { reference } = store.start(base);
    expect(store.consume(reference, { ...base })).toEqual({ status: 'pending' });

    const outcome = { error: 'wrong_account', signedInAs: 'other@gmail.com', expected: 'me@gmail.com' };
    expect(store.complete(reference, outcome, { ...base })).toBe(true);
    expect(store.complete(reference, { error: 'oauth_failed' }, { ...base })).toBe(false);
    expect(store.consume(reference, { ...base })).toEqual({ status: 'done', result: outcome });
    expect(store.consume(reference, { ...base })).toEqual({ status: 'missing' });
    expect(store.size()).toBe(0);
  });

  it('never lets another session, user, provider or repair target consume or delete a flow', () => {
    const { store } = setup();
    const { reference } = store.start(base);
    expect(store.consume(reference, { ...base, sessionId: 'sid-2' })).toEqual({ status: 'missing' });
    expect(store.consume(reference, { ...base, userId: 'user-2' })).toEqual({ status: 'missing' });
    expect(store.consume(reference, { ...base, provider: 'microsoft' })).toEqual({ status: 'missing' });
    expect(store.consume(reference, { ...base, repairAccountId: null })).toEqual({ status: 'missing' });
    expect(store.size()).toBe(1);
    expect(store.complete(reference, { error: 'oauth_failed' }, { ...base, sessionId: 'sid-2' })).toBe(true);
    expect(store.consume(reference, { ...base })).toEqual({
      status: 'done', result: { error: 'oauth_failed' },
    });
  });

  it('expires stale flows and never completes or consumes them', () => {
    const { store, advance } = setup();
    const { reference } = store.start(base);
    advance(60_000);
    expect(store.bind(reference, { ...base })).toBeNull();
    const second = store.start(base);
    expect(store.complete(second.reference, { error: 'oauth_failed' }, { ...base })).toBe(true);
    advance(60_001);
    expect(store.consume(second.reference, { ...base })).toEqual({ status: 'missing' });
    expect(store.size()).toBe(0);
  });

  it('bounds the map by evicting the oldest flow and ignoring expired ones', () => {
    const { store, advance } = setup();
    const a = store.start({ ...base, repairAccountId: null }).reference;
    const b = store.start({ ...base, repairAccountId: null }).reference;
    expect(store.size()).toBe(2);
    const c = store.start({ ...base, repairAccountId: null }).reference;
    expect(store.size()).toBe(2);
    expect(store.consume(a, { ...base, repairAccountId: null })).toEqual({ status: 'missing' });
    expect(store.consume(b, { ...base, repairAccountId: null })).toEqual({ status: 'pending' });
    expect(store.consume(c, { ...base, repairAccountId: null })).toEqual({ status: 'pending' });
    advance(60_000);
    const d = store.start({ ...base, repairAccountId: null });
    expect(store.size()).toBe(1);
    expect(store.consume(d.reference, { ...base, repairAccountId: null })).toEqual({ status: 'pending' });
  });

  it('rejects invalid starts and malformed references without storing anything', () => {
    const { store } = setup();
    expect(() => store.start({ ...base, userId: '' })).toThrow(TypeError);
    expect(() => store.start({ ...base, sessionId: '' })).toThrow(TypeError);
    expect(() => store.start({ ...base, provider: 'yahoo' })).toThrow(TypeError);
    expect(() => store.start({ ...base, repairAccountId: 42 })).toThrow(TypeError);
    expect(store.bind('short', base)).toBeNull();
    expect(store.complete('bad ref', {}, base)).toBe(false);
    expect(store.consume('bad ref', base)).toEqual({ status: 'missing' });
    expect(store.size()).toBe(0);
  });
});
