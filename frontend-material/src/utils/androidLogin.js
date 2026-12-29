const storageKey = 'mailflow_android_request';
const valid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
let requestedProvider = null;
const securityKey = 'mailflow_android_security';

// Navigation only. The browser must complete its own login, reauthentication
// and any provider confirmation required by the existing Security settings.
export function takeSecurityRequest(userId) {
  try {
    const raw = window.sessionStorage.getItem(securityKey);
    if (!raw) return false;
    window.sessionStorage.removeItem(securityKey);
    const request = JSON.parse(raw);
    return request.expires > Date.now() && request.owner === String(userId);
  } catch { return false; }
}

export function captureAndroidLogin() {
  const hash = window.location.hash;
  if (hash.startsWith('#android-security?')) {
    const owner = new URLSearchParams(hash.slice('#android-security?'.length)).get('owner');
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    clearAndroidLogin();
    try {
      window.sessionStorage.removeItem(securityKey);
      if (/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(owner)) {
        window.sessionStorage.setItem(securityKey, JSON.stringify({ owner, expires: Date.now() + 600000 }));
      }
    } catch { /* The user can still open Security manually. */ }
    return;
  }
  if (!hash.startsWith('#android-signin?')) return;
  try { window.sessionStorage.removeItem(securityKey); } catch { /* Tab storage unavailable. */ }
  const params = new URLSearchParams(hash.slice('#android-signin?'.length));
  const challenge = params.get('challenge');
  const state = params.get('state');
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  clearAndroidLogin();
  if (valid(challenge) && valid(state)) {
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify({ challenge, state, expires: Date.now() + 600000 }));
    } catch { return; }
    // Keep the optional provider choice for this page load only. Never replay a
    // failed or cancelled redirect on a later visit, even in the same tab.
    const provider = params.get('provider');
    if (provider && /^[a-z0-9-]{1,128}$/.test(provider)) requestedProvider = { state, provider };
  }
}

export function takeAndroidProvider(providers) {
  const request = requestedProvider;
  requestedProvider = null;
  if (!request || request.state !== pendingAndroidLogin()?.state) return null;
  if (window.location.search || !Array.isArray(providers) ||
      !providers.some(provider => provider.slug === request.provider)) return null;
  return '/auth/oidc/' + request.provider + '/start';
}

export function pendingAndroidLogin() {
  try {
    const data = JSON.parse(window.sessionStorage.getItem(storageKey));
    if (valid(data?.challenge) && valid(data?.state) && data.expires > Date.now()) return data;
  } catch { /* No access to tab storage. */ }
  return null;
}

export function clearAndroidLogin() {
  requestedProvider = null;
  try { window.sessionStorage.removeItem(storageKey); } catch { /* No access to tab storage. */ }
}

export function androidCallback(code, state) {
  if (!valid(code) || !valid(state)) throw new Error('Invalid app response');
  return 'dev.mailflow.m3:/signin#' + new URLSearchParams({ code, state });
}
