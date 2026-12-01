// Render test for what a screen reader hears of notifications (design 5.4): each new one once,
// errors through role="alert" and the rest through role="status", and the snackbar
// themselves not live regions, so nothing is read twice.
//
// Mounted the way ScheduledList.render.test.js mounts the Scheduled view.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { transform } from 'sucrase';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('react-i18next/dist/es/index.js') || url.endsWith('/react-i18next')) {
      return { format: 'module', shortCircuit: true, source: [
        'const t = (k, o) => (o && typeof o === "object" && Object.keys(o).length ? `${k}:${JSON.stringify(o)}` : k);',
        'export const useTranslation = () => ({ t, i18n: { language: "en", changeLanguage: () => {} } });',
        'export const initReactI18next = { type: "3rdParty", init: () => {} };',
        'export const Trans = ({ children }) => children ?? null;',
        'export const I18nextProvider = ({ children }) => children ?? null;',
        'export default { useTranslation, initReactI18next };',
      ].join('\n') };
    }
    if (url.endsWith('.json')) {
      return { format: 'module', shortCircuit: true, source: `export default ${readFileSync(new URL(url), 'utf8')}` };
    }
    const shimViteEnv = (code) => code.replaceAll('import.meta.env', 'globalThis.__VITE_ENV__');
    if (url.endsWith('.jsx')) {
      const out = transform(readFileSync(new URL(url), 'utf8'), { transforms: ['jsx'], jsxRuntime: 'automatic', filePath: url });
      return { format: 'module', shortCircuit: true, source: shimViteEnv(out.code) };
    }
    if (url.startsWith('file:') && url.endsWith('.js')) {
      const code = readFileSync(new URL(url), 'utf8');
      if (code.includes('import.meta.env')) return { format: 'module', shortCircuit: true, source: shimViteEnv(code) };
    }
    return nextLoad(url, context);
  },
});

const dom = new JSDOM('<div id="root"></div>', { url: 'https://mail.example.invalid', pretendToBeVisual: true });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document,
  localStorage: dom.window.localStorage, CustomEvent: dom.window.CustomEvent,
  Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
  getComputedStyle: dom.window.getComputedStyle, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  IS_REACT_ACT_ENVIRONMENT: true,
});
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
dom.window.Element.prototype.scrollIntoView = () => {};
globalThis.__VITE_ENV__ = { MODE: 'test', DEV: false, PROD: true };
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' });

const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { useStore } = await import('../store/index.js');
const NotificationToasts = (await import('./NotificationToasts.jsx')).default;

let root = null;
async function mount({ mobile = false } = {}) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: mobile ? 375 : 1280 });
  useStore.setState({ notifications: [] });
  root = createRoot(document.getElementById('root'));
  await React.act(async () => { root.render(React.createElement(NotificationToasts)); });
}
afterEach(async () => {
  if (root) await React.act(async () => root.unmount());
  root = null;
});
const add = n => React.act(async () => { useStore.getState().addNotification(n); });
const region = kind => document.querySelector(`[data-announce="${kind}"]`);
const said = kind => [...region(kind).children].map(el => el.textContent);

test('the live regions are there before anything is said', async () => {
  await mount();
  assert.equal(region('status').getAttribute('role'), 'status');
  assert.equal(region('alert').getAttribute('role'), 'alert');
  assert.deepEqual(said('status'), []);
  assert.deepEqual(said('alert'), []);
});

test('a notice is said politely, an error assertively, each once, with its body', async () => {
  await mount();
  await add({ title: 'Scheduled for Tomorrow 8:00 AM', body: 'Q4 numbers' });
  await add({ type: 'error', title: 'Q4 numbers', body: 'The mail server refused it.' });
  assert.deepEqual(said('status'), ['Scheduled for Tomorrow 8:00 AM. Q4 numbers']);
  assert.deepEqual(said('alert'), ['Q4 numbers. The mail server refused it.']);
  // Another change to the list (one dismissed) says nothing again.
  await React.act(async () => { useStore.getState().removeNotification(useStore.getState().notifications[0].id); });
  assert.deepEqual(said('status'), ['Scheduled for Tomorrow 8:00 AM. Q4 numbers']);
  assert.equal(said('alert').length, 1);
  // The same words again are a new element, so they are said again.
  await add({ title: 'Scheduled for Tomorrow 8:00 AM', body: 'Q4 numbers' });
  assert.equal(said('status').length, 2);
});

test('an Undo notice is said once and the snackbar is not a live region', async () => {
  await mount();
  await add({ title: 'Sending "Q4 numbers"', onUndo: () => {}, undoMs: 10_000 });
  assert.deepEqual(said('status'), ['Sending "Q4 numbers"']);
  const live = [...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')];
  assert.deepEqual(live.map(el => el.dataset.announce), ['status', 'alert'], 'only the two regions');

});

test('on a phone notices use the same live regions', async () => {
  await mount({ mobile: true });
  await add({ title: 'Deleted', onUndo: () => {} });
  await add({ type: 'error', title: 'Could not restore it' });
  assert.deepEqual(said('status'), ['Deleted']);
  assert.deepEqual(said('alert'), ['Could not restore it']);
  assert.deepEqual([...document.querySelectorAll('[role="status"], [role="alert"]')].map(el => el.dataset.announce), ['status', 'alert']);
});

const snackbar = () => document.querySelector('.material-snackbar');
const action = () => snackbar().querySelector('.md-snackbar-action');
const dismiss = () => snackbar().querySelector('.md-snackbar-close');

test('plain notices time out but action notices stay until used or dismissed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await mount();
  await add({ title: 'Saved' });
  assert.ok(!dismiss(), 'A plain notice has no close button');
  await React.act(async () => t.mock.timers.tick(4999));
  assert.ok(snackbar());
  await React.act(async () => t.mock.timers.tick(1));
  assert.ok(!snackbar(), 'A plain notice expires after five seconds');

  let viewed = 0;
  const sent = { title: 'Sent', onAction: () => viewed++ };
  await add(sent);
  await React.act(async () => t.mock.timers.tick(20_000));
  assert.ok(snackbar(), 'A View notice stays visible past the old timeout');
  assert.equal(action().textContent, 'common.view');
  await React.act(async () => action().click());
  assert.equal(viewed, 1);
  assert.ok(!snackbar());

  await add(sent);
  await React.act(async () => dismiss().click());
  assert.equal(viewed, 1);
  assert.ok(!snackbar());
});

test('touch and its compatibility mouse events do not pause a plain notice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await mount({ mobile: true });
  await add({ title: 'Saved' });
  const pointer = (type, pointerType) => snackbar().dispatchEvent(
    Object.assign(new window.MouseEvent(type, { bubbles: true }), { pointerType }),
  );
  await React.act(async () => {
    pointer('pointerover', 'touch');
    pointer('pointerdown', 'touch');
    pointer('pointerup', 'touch');
    snackbar().dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }));
    t.mock.timers.tick(5000);
  });
  assert.equal(snackbar(), null);

  await add({ title: 'Saved again' });
  await React.act(async () => pointer('pointerover', 'mouse'));
  await React.act(async () => t.mock.timers.tick(6000));
  assert.ok(snackbar(), 'Pointer hover pauses auto-dismiss for a mouse');
  await React.act(async () => pointer('pointerout', 'mouse'));
  await React.act(async () => t.mock.timers.tick(5000));
  assert.equal(snackbar(), null);
});

function mockExitAnimation(t) {
  const animations = [];
  const prototype = window.HTMLElement.prototype;
  Object.defineProperty(prototype, 'animate', {
    configurable: true,
    value(frames, options) {
      let finish;
      const finished = new Promise(resolve => { finish = resolve; });
      animations.push({ finish, frames, options });
      return { finished, cancel() {} };
    },
  });
  t.after(() => delete prototype.animate);
  return animations;
}

test('auto and manual dismissal fade the old toast before displaying the next one', async t => {
  const animations = mockExitAnimation(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await mount();
  await add({ title: 'Saved' });
  await add({ title: 'Sent', onAction: () => assert.fail('dismiss ran View') });
  await React.act(async () => t.mock.timers.tick(5000));
  assert.equal(useStore.getState().notifications.length, 1);
  assert.equal(snackbar().textContent, 'Saved');
  assert.equal(snackbar().inert, true);
  assert.deepEqual(animations[0].frames.at(-1), { opacity: 0 });
  assert.equal(animations[0].options.duration, 100);
  await React.act(async () => animations[0].finish());

  assert.equal(action().textContent, 'common.view');
  await React.act(async () => dismiss().click());
  assert.equal(useStore.getState().notifications.length, 0);
  assert.equal(snackbar().inert, true);
  await React.act(async () => action().click());
  await React.act(async () => animations[1].finish());
  assert.ok(!snackbar());
});

test('Undo expires on its original deadline while the visual toast fades', async t => {
  const animations = mockExitAnimation(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 });
  await mount();
  await add({ title: 'Deleted', onUndo: () => assert.fail('expired Undo ran') });
  await React.act(async () => t.mock.timers.tick(4499));
  assert.equal(snackbar().inert, undefined);
  await React.act(async () => t.mock.timers.tick(1));
  assert.equal(useStore.getState().notifications.length, 0);
  assert.equal(snackbar().inert, true);
  await React.act(async () => action().click());
  await React.act(async () => animations[0].finish());
  assert.ok(!snackbar());
});

test('reduced motion dismisses without starting a fade', async t => {
  const animations = mockExitAnimation(t);
  t.mock.method(window, 'matchMedia', () => ({ matches: true }));
  await mount();
  await add({ title: 'Sent', onAction: () => {} });
  await React.act(async () => dismiss().click());
  assert.equal(animations.length, 0);
  assert.ok(!snackbar());
});

test('one snackbar shows at a time, keeping the earlier Undo available within its original window', async () => {
  await mount({ mobile: true });
  let undone = 0;
  await add({ title: 'Important', persistent: true, onAction: () => {}, actionLabel: 'Retry' });
  await add({ title: 'Moved', onUndo: () => undone++ });
  const firstExpiry = useStore.getState().notifications[0].undoExpiresAt;
  await add({ title: 'Archived', onUndo: () => {} });
  assert.equal(document.querySelectorAll('.material-snackbar').length, 1);
  assert.equal(snackbar().querySelector('.md-snackbar-copy').textContent, 'Archived');
  await React.act(async () => dismiss().click());
  assert.equal(snackbar().querySelector('.md-snackbar-copy').textContent, 'Moved');
  assert.equal(useStore.getState().notifications[0].undoExpiresAt, firstExpiry);
  await React.act(async () => action().click());
  assert.equal(undone, 1);
  assert.equal(action().textContent, 'Retry');
});

test('undo deadlines use the standard window and preserve an explicit hold', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 });
  await mount();
  await add({ title: 'Standard', onUndo: () => {} });
  await add({ title: 'Held send', onUndo: () => {}, undoMs: 9876 });
  assert.deepEqual(useStore.getState().notifications.map(n => n.undoExpiresAt), [9976, 4600]);
});

test('expired Undo offers View without announcing the same notice again', async () => {
  await mount();
  let views = 0;
  await add({ title: 'Scheduled', body: 'Q4 numbers', onUndo: () => assert.fail('stale undo'), onAction: () => views++ });
  assert.equal(action().textContent, 'common.undo');
  await React.act(async () => {
    useStore.setState(state => ({ notifications: state.notifications.map(n => ({ ...n, undoExpiresAt: Date.now() - 1 })) }));
  });
  await React.act(async () => new Promise(resolve => setTimeout(resolve, 5)));
  assert.equal(snackbar().querySelector('.md-snackbar-copy').textContent, 'ScheduledQ4 numbers');
  assert.equal(action().textContent, 'common.view');
  assert.deepEqual(said('status'), ['Scheduled. Q4 numbers']);
  await React.act(async () => action().click());
  assert.equal(views, 1);
  assert.equal(snackbar(), null);
});
