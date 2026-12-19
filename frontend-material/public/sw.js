// MailFlow Service Worker — handles Web Push and notification clicks.
// Intentionally minimal: no fetch interception, no caching strategy.
// The sole purpose of this SW is push delivery and notification click handling.

self.addEventListener('install', () => {
  // Force this SW to activate immediately, bypassing the waiting phase.
  // Safe here because this SW does no fetch interception or caching — there
  // is no state to hand off from the old version to the new one.
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  // Take control of all existing clients so push events reach this SW version.
  event.waitUntil(self.clients.claim());
});

function appImage(value, path) {
  try {
    const parsed = new URL(value, self.location.origin);
    if (parsed.origin === self.location.origin && parsed.pathname === path) return `${path}?v=material-2`;
    return value;
  } catch { return `${path}?v=material-2`; }
}

async function notificationIcon(avatar) {
  if (typeof avatar !== 'string') return null;
  let timer;
  try {
    const url = new URL(avatar, self.location.origin);
    if (url.origin !== self.location.origin || !url.pathname.startsWith('/api/notification-avatar/')) return null;
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), 1500);
    const response = await fetch(url.href, { credentials: 'omit', cache: 'no-store', signal: controller.signal });
    const valid = response.ok && response.headers.get('content-type')?.split(';')[0] === 'image/png';
    await response.body?.cancel();
    return valid ? url.href : null;
  } catch { return null; }
  finally { clearTimeout(timer); }
}

const labels = new URL(self.location.href || `${self.location.origin}/sw.js`).searchParams;
const workerBuild = 'dev';

const MESSAGE_ACTIONS = [
  { action: 'read', title: labels.get('read') || 'Mark as read' },
  { action: 'archive', title: labels.get('archive') || 'Archive' },
];

const NEW_MAIL_TAG = 'mailflow-new-mail';
const NOTIFICATION_ICON = '/icon-512.png';
const NOTIFICATION_BADGE = '/badge-96.png';
// The messages one card stands for (#865): those it announced, and those of the cards it replaced,
// since a new push replaces the card. Capped, oldest dropped first.
const MAX_PENDING = 50;

function isPendingMessage(m) {
  return !!m && typeof m.id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(m.id)
    && typeof m.folder === 'string' && m.folder.length > 0 && m.folder.length <= 1000;
}

function mergePending(older, newer) {
  const byId = new Map();
  for (const m of [...(older || []), ...(newer || [])]) {
    if (!isPendingMessage(m)) continue;
    byId.delete(m.id);
    byId.set(m.id, { id: m.id, folder: m.folder });
  }
  return [...byId.values()];
}

function currentNewMailCards() {
  try {
    if (typeof self.registration.getNotifications !== 'function') return Promise.resolve([]);
    return Promise.resolve(self.registration.getNotifications({ tag: NEW_MAIL_TAG })).catch(() => []);
  } catch (_) {
    return Promise.resolve([]);
  }
}

function setBadge(unreadCount) {
  try {
    if (!self.navigator || !('setAppBadge' in self.navigator) || unreadCount == null) return Promise.resolve();
    const p = unreadCount > 0 ? self.navigator.setAppBadge(unreadCount) : self.navigator.clearAppBadge();
    return p && typeof p.then === 'function' ? p.catch(() => {}) : Promise.resolve();
  } catch (_) {
    return Promise.resolve();
  }
}

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let data;
  try {
    data = event.data.json();
  } catch {
    return;
  }

  if (data.type === 'mailflow_read') {
    event.waitUntil(dismissFromReadPush(data.readMessageIds));
    return;
  }

  const {
    title       = 'MailFlow M3',
    body        = 'New message',
    badge       = '/badge-96.png?v=material-2',
    avatar,
    url         = '/',
    messageId,            // only for a push about one message: enables the action buttons
    messageIds,           // complete membership of a grouped notification, when provided
    unreadCount,          // intentionally no default — undefined means "don't touch badge"
    messages,             // [{ id, folder }] announced, for taking the card down once dealt with
  } = data;

  event.waitUntil(
    Promise.all([
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }),
      currentNewMailCards(),
    ])
      .then(([clients, cards]) => {
        const promises = [];

        // Update the home screen badge (iOS 17.4+, Android Chrome PWA).
        // Only runs when unreadCount is explicitly provided — a missing value
        // means the backend couldn't determine the count and should not clear it.
        // Uses self.navigator — bare `navigator` is not reliably exposed in iOS
        // Safari service worker scope.
        promises.push(setBadge(unreadCount));

        const replaced = cards.flatMap((card) => card.data?.messages || []);
        const announced = Array.isArray(messages) ? messages : [];
        const pending = mergePending(replaced, announced);
        // A clipped batch can never prove all of its mail was dealt with. Carry that
        // uncertainty across replacements, including the local history cap.
        const incomplete = data.incomplete || cards.some(card => card.data?.incomplete)
          || pending.length > MAX_PENDING || !announced.every(isPendingMessage)
          || (replaced.length > 0 && !announced.length);

        // iOS/WebKit requires showNotification() to be called for every push event.
        // Skipping it — even when a client is focused — causes WebKit to log a
        // user-visible-notification violation and will eventually revoke push permission.
        // The in-app WebSocket toast still fires independently via the open client.
        const ua = self.navigator?.userAgent || '';
        const reportReceipt = /Android.*Chrome\//.test(ua) && !/SamsungBrowser|EdgA|OPR|; wv/.test(ua);
        const ids = pending.length ? pending.map(m => m.id) : messageId ? [messageId] : messageIds;
        const notificationId = reportReceipt && !incomplete && ids?.length && ids.length <= 25
          ? crypto.randomUUID() : undefined;
        promises.push(
          notificationIcon(avatar).then(resolvedIcon => self.registration.showNotification(title, {
            body,
            ...(resolvedIcon ? { icon: resolvedIcon } : {}),
            badge: appImage(badge, '/badge-96.png'),
            data: {
              url, messageId, messageIds,
              ...(pending.length ? { messages: pending.slice(-MAX_PENDING) } : {}),
              ...(incomplete ? { incomplete: true } : {}),
              ...(notificationId ? { notificationId } : {}),
            },
            ...(messageId ? { actions: MESSAGE_ACTIONS } : {}),
            // Replace any existing MailFlow notification so rapid arrivals
            // don't stack unboundedly in the notification center.
            tag:      NEW_MAIL_TAG,
            renotify: true,
          })).then(() => {
            if (notificationId) return reportMailNotification(notificationId, ids);
          })
        );

        for (const client of clients) {
          try { client.postMessage({ type: 'mailflow_push' }); } catch { /* A tab may close during delivery. */ }
        }
        return Promise.all(promises);
      })
  );
});

// Take down a new-mail card once all its messages were dealt with (#865): read, archived, moved or
// deleted, here or on another device. The app asks whenever it opens, comes back to the foreground,
// or its unread count moves. A card from before messages were sent is left alone.
//
// A card with only some of its messages dealt with stays as it is. Rewriting it would mean showing
// it again, and iOS cannot do that quietly: WebKit gives every showNotification its own id, ignores
// the tag, and silent only drops the sound, so each rewrite was a new banner beside the old card,
// and the next recheck rewrote both. Only a push may show a card.
async function reconcileCard(card) {
  const pending = card.data?.messages;
  if (card.data?.incomplete || !Array.isArray(pending) || !pending.length || !pending.every(isPendingMessage)) return;
  try {
    const res = await apiRequest('POST', '/api/mail/messages/still-new', { messages: pending });
    if (!res.ok) return;
    const result = await res.json();
    if (!Array.isArray(result?.messages)) return;
    if (!result.messages.length) card.close();
    await setBadge(result.unreadCount);
  } catch { /* Signed out, locked or offline: leave the card as it is. */ }
}

self.addEventListener('message', (event) => {
  if (event.data?.type === 'mailflow_worker_version') {
    event.ports[0]?.postMessage({ build: workerBuild });
    return;
  }
  if (event.data?.type !== 'mailflow_reconcile_notifications') return;
  // Only MailFlow's own pages: a message from anywhere else is ignored.
  if (event.origin && event.origin !== self.location.origin) return;
  event.waitUntil(currentNewMailCards().then(cards => Promise.all(cards.map(reconcileCard))));
});

// Persist a deep-link target in IndexedDB so the page can consume it on focus or
// launch. This is the reliable channel on iOS: postMessage can be missed on a
// focus-with-reload, and iOS ignores the openWindow() URL on a cold launch — but a
// persisted target survives both. Fully guarded so a storage error never rejects
// the waitUntil. (Only reachable when the app is backgrounded — iOS does not fire
// notificationclick at all for a fully-terminated PWA.)
function storePendingDeepLink(url) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    try {
      const open = indexedDB.open('mailflow-nav', 1);
      open.onupgradeneeded = () => { try { open.result.createObjectStore('kv'); } catch { /* Another worker may have created the store. */ } };
      open.onerror = done;
      open.onblocked = done;
      open.onsuccess = () => {
        try {
          const db = open.result;
          const tx = db.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(url, 'pending_deeplink');
          tx.oncomplete = () => { db.close(); done(); };
          tx.onerror = () => { db.close(); done(); };
          tx.onabort = () => { db.close(); done(); };
        } catch { done(); }
      };
    } catch { done(); }
  });
}

// Open the app, at the deep link when there is one: focus a live client, or open a window.
function openApp(targetUrl) {
  const deepLink = !!targetUrl && targetUrl !== '/';
  return (deepLink ? storePendingDeepLink(targetUrl) : Promise.resolve())
    .then(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .then((clients) => {
      const existing = clients.find(
        (c) => new URL(c.url).origin === self.location.origin
      );
      if (existing) {
        // Nudge the live client to consume the persisted deep-link immediately
        // (no reload). Harmless if nothing is listening.
        if (deepLink) existing.postMessage({ type: 'mailflow_deeplink' });
        return existing.focus();
      }
      // Cold/killed: openWindow's URL is honored on Chromium and ignored on iOS,
      // but the persisted target above covers iOS on the next app launch.
      return self.clients.openWindow(targetUrl);
    });
}

function apiRequest(method, path, body) {
  return fetch(path, {
    method,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MailFlow' },
    body: JSON.stringify(body),
  });
}

async function reportMailNotification(notificationId, messageIds) {
  try {
    const subscription = await self.registration.pushManager.getSubscription();
    if (subscription) {
      await apiRequest('POST', '/api/auth/push/notification-receipt', {
        endpoint: subscription.endpoint, notificationId, messageIds,
      });
    }
  } catch { /* A receipt failure must not affect the visible new-mail alert. */ }
}

self.addEventListener('notificationclose', (event) => {
  const { notificationId } = event.notification.data || {};
  if (notificationId) event.waitUntil(reportMailNotification(notificationId, []));
});

async function dismissFromReadPush(readMessageIds) {
  if (!Array.isArray(readMessageIds) || !readMessageIds.length) return;
  const read = new Set(readMessageIds);
  const notifications = await self.registration.getNotifications({ tag: 'mailflow-new-mail' });
  await Promise.all(notifications.map(async (notification) => {
    const { messageId, messageIds, messages, incomplete } = notification.data || {};
    if (incomplete) return;
    if (Array.isArray(messages)) {
      if (messages.some(m => read.has(m.id))) await reconcileCard(notification);
      return;
    }
    // Cards created by an older worker only have ids.
    const members = messageId ? [messageId] : messageIds;
    if (!Array.isArray(members) || !members.length || !members.every(id => typeof id === 'string' && id)) return;
    if (!members.some(id => read.has(id))) return;
    try {
      const statuses = await Promise.all(members.map(async id => {
        const response = await apiRequest('GET', '/api/mail/messages/' + encodeURIComponent(id));
        return response.ok && (await response.json()).is_read === true;
      }));
      if (statuses.every(Boolean)) notification.close();
    } catch { /* An unavailable or signed-out session must not hide mail. */ }
  }));
}

// Run a notification button without opening the app. Resolves 'done', 'no-archive-folder', or
// 'open' when it could not run here: signed out (401), screen lock (423), offline, or a refusal.
// The app then opens at the message, as a plain tap would.
function runMessageAction(action, messageId) {
  const id = encodeURIComponent(messageId);
  const request = action === 'read'
    ? apiRequest('PATCH', `/api/mail/messages/${id}/read`, { read: true })
    : apiRequest('POST', '/api/mail/messages/bulk-archive', { ids: [messageId] });
  return request
    .then((res) => {
      if (!res.ok) return 'open';
      if (action === 'read') return 'done';
      return res.json().then((result) => {
        if (Array.isArray(result?.archived) && result.archived.includes(messageId)) return 'done';
        if (Array.isArray(result?.noArchiveFolder) && result.noArchiveFolder.length) return 'no-archive-folder';
        return 'open';
      });
    })
    .catch(() => 'open');
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  const messageId = event.notification.data?.messageId;

  if (messageId && (event.action === 'read' || event.action === 'archive')) {
    event.waitUntil(runMessageAction(event.action, messageId).then((outcome) => {
      if (outcome === 'done') return undefined;
      if (outcome === 'no-archive-folder') {
        return self.registration.showNotification(labels.get('noArchiveTitle') || 'Not archived', {
          body: labels.get('noArchiveBody') || 'This account has no Archive folder. Tap to open the message.',
          badge: appImage('/badge-96.png', '/badge-96.png'),
          data: { url: targetUrl },
          tag: 'mailflow-action-failed',
        });
      }
      return openApp(targetUrl);
    }));
    return;
  }

  event.waitUntil(openApp(targetUrl));
});
