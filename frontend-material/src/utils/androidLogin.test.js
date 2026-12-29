import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { androidCallback, captureAndroidLogin, clearAndroidLogin, pendingAndroidLogin, takeAndroidProvider, takeSecurityRequest } from './androidLogin.js';

test('security links only open settings for the matching signed-in account once', () => {
  const owner = '00000000-0000-4000-8000-000000000009';
  const dom = new JSDOM('', { url: 'https://example.invalid/' });
  globalThis.window = dom.window;
  try {
    const navigate = () => {
      window.history.replaceState(null, '', '/#android-security?owner=' + owner);
      captureAndroidLogin();
      assert.equal(window.location.hash, '');
      assert.equal(pendingAndroidLogin(), null);
    };
    navigate();
    assert.equal(takeSecurityRequest('another-user'), false);
    assert.equal(takeSecurityRequest(owner), false);
    navigate();
    assert.equal(takeSecurityRequest(owner), true);
    assert.equal(takeSecurityRequest(owner), false);
  } finally {
    delete globalThis.window;
    dom.window.close();
  }
});

test('a requested Android provider must be enabled and can start only once per app request', () => {
  const hash = '#android-signin?challenge=' + 'a'.repeat(43) + '&state=' + 'b'.repeat(43) + '&provider=';
  const dom = new JSDOM('', { url: 'https://example.invalid/' });
  globalThis.window = dom.window;
  const request = (name, path = '/login') => {
    window.history.replaceState(null, '', path + hash + encodeURIComponent(name));
    captureAndroidLogin();
  };
  const enabled = [{ slug: 'work-sso' }];
  try {
    request('work-sso');
    assert.equal(takeAndroidProvider(enabled), '/auth/oidc/work-sso/start');
    assert.equal(takeAndroidProvider(enabled), null);
    assert.equal(pendingAndroidLogin().state, 'b'.repeat(43));
    request('unknown');
    assert.equal(takeAndroidProvider(enabled), null);
    assert.equal(takeAndroidProvider([{ slug: 'unknown' }]), null);
    for (const slug of ['../logout', 'https://example.invalid', 'a/b', 'x?redirect=y']) {
      request(slug);
      assert.equal(takeAndroidProvider([{ slug }]), null);
    }
    request('work-sso', '/login?oidc_mfa=1');
    assert.equal(takeAndroidProvider(enabled), null);
    request('work-sso');
    clearAndroidLogin();
    assert.equal(takeAndroidProvider(enabled), null);
  } finally {
    delete globalThis.window;
    dom.window.close();
  }
});

test('Android grant survives a login redirect in the same tab and has only a fixed callback', () => {
  const challenge = 'a'.repeat(43), state = 'b'.repeat(43);
  const dom = new JSDOM('', { url: 'https://example.invalid/#android-signin?challenge=' + challenge + '&state=' + state });
  globalThis.window = dom.window;
  try {
    captureAndroidLogin();
    assert.equal(window.location.hash, '');
    window.history.replaceState(null, '', '/login');
    assert.equal(pendingAndroidLogin().state, state);
    assert.equal(pendingAndroidLogin().challenge, challenge);
    assert.equal(androidCallback(challenge, state), 'dev.mailflow.m3:/signin#code=' + challenge + '&state=' + state);
    assert.throws(() => androidCallback('https://example.org/', state));
    clearAndroidLogin();
    assert.equal(pendingAndroidLogin(), null);
    window.location.hash = '#android-signin?challenge=bad&state=' + state;
    captureAndroidLogin();
    assert.equal(pendingAndroidLogin(), null);
  } finally {
    delete globalThis.window;
    dom.window.close();
  }
});
