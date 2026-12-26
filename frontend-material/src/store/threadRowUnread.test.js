import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.json') ? { format: 'module', source: `export default ${readFileSync(new URL(url), 'utf8')}`, shortCircuit: true } : nextLoad(url, context);
} });
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { useStore } = await import('./index.js');
globalThis.window = new EventTarget();

// updateMessage rebuilds a conversation row's unread state from the cached conversation whenever
// a message that is not itself a row changes. The WebSocket echo of the reader's own mark-read is
// one such change: the server reports every id it marked, and only the newest is the row. One
// email delivered to two of the reader's accounts is in that cache twice (#476).
const ROW = { id: 'a-new', thread_id: 't', account_id: 'a', is_read: true, unread_count: 0, message_count: 2 };
const CACHED = [
  { id: 'a-old', thread_id: 't', account_id: 'a', is_read: true },
  { id: 'a-new', thread_id: 't', account_id: 'a', is_read: true },
  { id: 'b-new', thread_id: 't', account_id: 'b', is_read: false },
];
const echo = (selectedAccountId) => {
  useStore.setState({ selectedAccountId, messages: [ROW], searchResults: [], threadMessages: { t: CACHED } });
  useStore.getState().updateMessage('a-old', { is_read: true });
  return useStore.getState().messages[0];
};

test('in one account\'s view the echo of its mark-read leaves the conversation row read', () => {
  // Marking A's row read took A's copies only and left B's unread, which is what the cache shows.
  const row = echo('a');
  assert.equal(row.unread_count, 0, 'B\'s unread copy is not counted against A\'s row');
  assert.equal(row.is_read, true);
});

test('in the unified inbox the row still counts every cached copy', () => {
  // A unified row stands for every unified account's copies, so B's unread copy is its own.
  const row = echo(null);
  assert.equal(row.unread_count, 1);
  assert.equal(row.is_read, false);
});

// A row's own is_read flip moves its unread_count by one when the update does not set the count
// itself. "Mark as unread" from the reading pane sent is_read alone and left a row opened (and so
// set to unread_count 0) at 0, so the context menu offered "Mark as unread" again (#683).
const flip = (row, updates) => {
  useStore.setState({ selectedAccountId: null, messages: [row], searchResults: [], threadMessages: {} });
  useStore.getState().updateMessage(row.id, updates);
  return useStore.getState().messages[0];
};

test('marking a row unread raises its unread_count with it (#683)', () => {
  const row = flip({ id: 'm', account_id: 'a', is_read: true, unread_count: 0 }, { is_read: false });
  assert.equal(row.unread_count, 1);
});

test('a conversation row counts the one message that changed (#683)', () => {
  assert.equal(flip({ ...ROW, is_read: true, unread_count: 2 }, { is_read: false }).unread_count, 3);
  assert.equal(flip({ ...ROW, is_read: false, unread_count: 3 }, { is_read: true }).unread_count, 2);
  assert.equal(flip({ ...ROW, is_read: false, unread_count: 0 }, { is_read: true }).unread_count, 0, 'never below zero');
});

test('an explicit unread_count, an unchanged flag and a row without a count are left alone (#683)', () => {
  assert.equal(flip({ ...ROW, is_read: true, unread_count: 0 }, { is_read: false, unread_count: 4 }).unread_count, 4);
  assert.equal(flip({ ...ROW, is_read: false, unread_count: 2 }, { is_read: false }).unread_count, 2);
  assert.equal('unread_count' in flip({ id: 'n', account_id: 'a', is_read: true }, { is_read: false }), false);
});

test('a batch updates the list, search hits and cached copies together, counting only the active account', () => {
  const row = { ...ROW, folder: 'INBOX' };
  const subs = CACHED.map(m => ({ ...m, folder: 'INBOX' }));
  const other = { id: 'other', thread_id: 'other-thread', is_read: true, unread_count: 0 };
  useStore.setState({ selectedAccountId: 'a', messages: [row, other], searchResults: [subs[0]],
    threadMessages: { t: subs, 'other-thread': [{ id: 'stale', is_read: false }] } });
  let writes = 0;
  const unsubscribe = useStore.subscribe(() => { writes++; });
  try {
    useStore.getState().updateMessages(new Map([
      ['a-old', { is_read: false, is_starred: true }],
      ['a-new', { is_read: false }],
      ['b-new', { is_starred: true }],
    ]));
    const { messages, searchResults, threadMessages } = useStore.getState();
    assert.equal(writes, 1);
    assert.equal(messages[0].unread_count, 2);
    assert.equal(messages[0].others_starred, true);
    assert.equal(messages[1], other, 'unrelated stale cached flags do not replace a row');
    assert.equal(searchResults[0].is_read, false);
    assert.equal(threadMessages.t[1].is_read, false);
    assert.equal(threadMessages.t[2].is_starred, true);
    useStore.getState().updateMessages(new Map([
      ['a-new', { is_read: true, unread_count: 0 }], ['a-old', { is_starred: false }],
    ]));
    assert.equal(useStore.getState().messages[0].others_starred, false);
    assert.equal(useStore.getState().messages[0].unread_count, 0);
    useStore.getState().updateMessages(new Map());
    assert.equal(writes, 2);
  } finally { unsubscribe(); }
});

test('metadata on a sub-message leaves the list’s optimistic read state alone', () => {
  useStore.setState({ selectedAccountId: null, messages: [ROW], searchResults: [], threadMessages: { t: CACHED } });
  useStore.getState().updateMessages(new Map([['a-old', { snippet: 'Preview' }], ['b-new', { folder_paths: ['Sent'] }]]));
  assert.equal(useStore.getState().messages[0], ROW);
  assert.equal(useStore.getState().threadMessages.t[0].snippet, 'Preview');
  assert.deepEqual(useStore.getState().threadMessages.t[2].folder_paths, ['Sent']);
});
