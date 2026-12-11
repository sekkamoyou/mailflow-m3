import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from './api.js';

test('an unconfirmed bulk read rejects and reloads the server state after optimistic rollback', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const events = [];
  const window = new EventTarget();
  window.addEventListener('mailflow:refresh', () => events.push('messages'));
  window.addEventListener('mailflow:counts_refresh', () => events.push('counts'));
  window.addEventListener('mailflow:read_unconfirmed', () => events.push('read failure'));

  try {
    globalThis.window = window;
    globalThis.fetch = async () => ({
      ok: false, status: 502,
      json: async () => ({ ok: false, code: 'IMAP_READ_UNCONFIRMED', updated: ['confirmed'], failed: ['unconfirmed'] }),
    });
    await assert.rejects(api.bulkRead(['confirmed', 'unconfirmed'], true), error => {
      assert.equal(error.status, 502);
      assert.equal(error.code, 'IMAP_READ_UNCONFIRMED');
      assert.deepEqual(error.updated, ['confirmed']);
      return true;
    });
    assert.deepEqual(events, [], 'the caller gets the failure before reloading');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(events, ['messages', 'counts', 'read failure']);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
});
