import { MaterialProgress } from './material/controls.jsx';
import { useEffect, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useStore } from './store/index.js';
import { api } from './utils/api.js';
import { applyTheme, getInitialTheme } from './themes.js';
import { applyFontSet, effectiveFontSet } from './fonts.js'; // still used for the instant localStorage apply on mount
import { applyLayout } from './layouts.js';
import LoginPage from './components/LoginPage.jsx';
import MailApp from './components/MailApp.jsx';
import LockScreen from './components/LockScreen.jsx';
import AndroidAuthorization from './components/AndroidAuthorization.jsx';
import { pendingAndroidLogin, takeSecurityRequest } from './utils/androidLogin.js';

export default function App() {
  const { t } = useTranslation();
  const { user, setUser, loadPreferences, isLocked, setLocked, lockScreen } = useStore();
  const [checking, setChecking] = useState(true);
  const [android, setAndroid] = useState(pendingAndroidLogin);
  const appDisplayName = useStore(state => state.appDisplayName);
  useEffect(() => {
    if (checking || android || isLocked || !user?.id || !takeSecurityRequest(user.id)) return;
    const store = useStore.getState();
    store.setAdminTab('security');
    store.setShowAdmin(true);
  }, [checking, android, user?.id, isLocked]);
  useEffect(() => {
    let active = true;
    api.getRegistrationStatus().then(data => {
      if (active) useStore.getState().setAppDisplayName(data.displayName);
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    document.title = appDisplayName;
    document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', appDisplayName);
  }, [appDisplayName]);


  useEffect(() => {
    if (!user?.id || isLocked) return;
    const refresh = () => {
      if (document.visibilityState !== 'hidden') useStore.getState().refreshAppearance();
    };
    const flush = () => { if (document.visibilityState === 'hidden') useStore.getState().flushAppearance(); };
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', refresh);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', refresh);
      document.removeEventListener('visibilitychange', flush);
    };
  }, [user?.id, isLocked]);

  // The worker keeps the UI's translated action labels even while the app is closed.
  // The SW itself does nothing until the user explicitly grants push permission.
  const readLabel = t('contextMenu.markRead');
  const archiveLabel = t('message.archive');
  const noArchiveTitle = t('message.archived.noFolderTitle');
  const noArchiveBody = t('message.archived.noFolderBody');
  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker) return;
    const labels = new URLSearchParams({
      read: readLabel, archive: archiveLabel, noArchiveTitle, noArchiveBody,
      build: import.meta.env.VITE_BUILD_SHA || 'dev',
    });
    let registration;
    let checking = false;
    let stopped = false;
    async function checkForUpdate() {
      if (checking) return;
      checking = true;
      try {
        registration ??= await worker.register(`/sw.js?${labels}`, { updateViaCache: 'none' });
        if (!stopped && registration.active) await registration.update();
      } catch (err) {
        console.warn('Service worker update failed:', err);
      } finally {
        checking = false;
      }
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void checkForUpdate();
    };
    void checkForUpdate();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [readLabel, archiveLabel, noArchiveTitle, noArchiveBody]);

  useEffect(() => {
    const onExpired = () => { setUser(null); setLocked(false); };
    const onLocked = () => setLocked(true);
    window.addEventListener('mailflow:session_expired', onExpired);
    window.addEventListener('mailflow:locked', onLocked);
    return () => {
      window.removeEventListener('mailflow:session_expired', onExpired);
      window.removeEventListener('mailflow:locked', onLocked);
    };
  }, [setUser, setLocked]);

  useLayoutEffect(() => {
    // Apply localStorage immediately so there's no flash while we check auth
    const bootTheme = localStorage.getItem('mailflow_material_theme') || getInitialTheme();
    applyTheme(bootTheme, localStorage.getItem('mailflow_material_palette') || 'purple');
    applyFontSet(effectiveFontSet(bootTheme, localStorage.getItem('mailflow_font') || 'default'));
    const savedListWidth = Number(localStorage.getItem('mailflow_list_width')) || undefined;
    applyLayout(localStorage.getItem('mailflow_layout') || 'comfortable', savedListWidth);
  }, []);

  useEffect(() => {
    // Handle OAuth popup callback
    const params = new URLSearchParams(window.location.search);
    const oauthSuccess = params.get('oauth_success');
    const oauthError = params.get('oauth_error');
    if ((oauthSuccess || oauthError) && window.opener) {
      const opener = window.opener;
      // The details (how the first connection went, or which address was signed in instead)
      // are kept in the session rather than the URL; fetch them once and hand them over.
      const details = params.get('oauth_result') ? api.oauthResult().catch(() => null) : Promise.resolve(null);
      details.then((result) => {
        if (oauthSuccess) {
          opener.postMessage({
            type: 'oauth_success', provider: oauthSuccess,
            accountId: result?.accountId, email: result?.email,
            connection: result?.connection, code: result?.code, detail: result?.error,
          }, window.location.origin);
        } else {
          opener.postMessage({
            type: 'oauth_error', error: oauthError, signedInAs: result?.signedInAs, expected: result?.expected,
          }, window.location.origin);
        }
        window.close();
      });
      return;
    }

    api.me()
      .then(async (data) => {
        setUser(data.user);
        // Skip loading prefs while locked: the API is 423'd until unlock (#235).
        if (data.user?.locked) {
          setLocked(true);
          return;
        }
        // Locked in this browser but not on the server: the lock request never got there
        // (the network was still down when auto-lock fired, or the backend was restarting).
        // Send it again rather than let a reload lift the lock without the PIN.
        if (localStorage.getItem('mailflow_locked') === '1') {
          lockScreen();
          return;
        }
        // Load server preferences after confirming auth — overwrites localStorage so
        // settings survive cache clears and stay consistent across devices.
        await loadPreferences();
      })
      .catch((err) => {
        const params = new URLSearchParams(window.location.search);
        const m = params.get('m');
        if (m) sessionStorage.setItem('mailflow_deep_link_id', m);
        const resetToken = params.get('reset_token');
        if (resetToken) sessionStorage.setItem('mailflow_reset_token', resetToken);
        setUser(null);
        // Clear any stale client lock so a locked session that has since expired
        // doesn't strand the user back on the lock screen after they re-login (#235).
        // Only a 401 means that: a 5xx or a network error says nothing about the lock,
        // and clearing it then would let the next load in without the PIN.
        if (err?.status === 401) setLocked(false);
      })
      .finally(() => setChecking(false));
  }, [loadPreferences, setUser, setLocked, lockScreen]);

  if (checking) {
    return (
      <div style={{
        height: 'var(--app-height, 100svh)', display: 'grid', placeItems: 'center',
        background: 'var(--bg-primary)',
      }}>
        <MaterialProgress />
      </div>
    );
  }

  if (android && user && !isLocked) {
    return <AndroidAuthorization user={user} request={android} close={() => setAndroid(null)} />;
  }

  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route path="/register" element={user ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route path="/*" element={user ? (isLocked ? <LockScreen /> : <MailApp />) : <Navigate to="/login" replace />} />
    </Routes>
  );
}
