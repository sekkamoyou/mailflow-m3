import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MaterialButton, MaterialIcon } from '../material/controls.jsx';
import { api } from '../utils/api.js';
import { androidCallback, clearAndroidLogin, pendingAndroidLogin } from '../utils/androidLogin.js';

export default function AndroidAuthorization({ user, request, close }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { t } = useTranslation();
  const cancel = () => { clearAndroidLogin(); close(); };
  async function approve() {
    if (busy) return;
    if (pendingAndroidLogin()?.state !== request.state) return cancel();
    setBusy(true);
    try {
      const { code } = await api.post('/auth/android/authorize', {
        challenge: request.challenge, ownerId: String(user.id),
      });
      const url = androidCallback(code, request.state);
      cancel();
      window.location.assign(url);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <main style={{ minHeight: '100svh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <section style={{ maxWidth: 440, display: 'grid', gap: 20, padding: 24, borderRadius: 28, background: 'var(--md-sys-color-surface-container)' }}>
        <MaterialIcon name="android" size={36} />
        <h1>{t('androidSignIn.title')}</h1>
        <strong>{user.username}</strong>
        <p>{t('androidSignIn.notice')}</p>
        {error && <p role="alert">{error}</p>}
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 12 }}>
          <MaterialButton disabled={busy} onClick={cancel}>{t('common.cancel')}</MaterialButton>
          <MaterialButton variant="filled" disabled={busy} onClick={approve}>{t('androidSignIn.open')}</MaterialButton>
        </div>
      </section>
    </main>
  );
}
