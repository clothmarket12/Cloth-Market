import { useState } from 'react';
import { api, saveSession } from '../lib/api';
import { useI18n } from '../lib/i18n';

// dash-01: the real sign-in screen, rendered outside the owner shell.
// OTP (+TOTP when 2FA is enrolled) is exchanged for an access+refresh pair via
// POST /auth/otp/verify; the session is persisted and the app flips to the shell.
export default function LoginScreen({ onAuthed, notice }: { onAuthed: () => void; notice?: string }) {
  const { t } = useI18n();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [totp, setTotp] = useState('');
  const [devCode, setDevCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const errText = (e: unknown, fallback: string): string => {
    const err = e as Error & { code?: string; status?: number };
    return err.code ? err.code + ' — ' + err.message : err.message || fallback;
  };

  const requestOtp = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await api<{ expiresIn: number; devCode?: string }>('/auth/otp/request', 'POST', {
        phone,
        purpose: 'login'
      });
      if (import.meta.env.DEV) setDevCode(res.devCode ?? '');
      setCodeSent(true);
    } catch (e) {
      setError(errText(e, t('login.otpFailed')));
    } finally {
      setBusy(false);
    }
  };

  const signIn = async () => {
    setError('');
    setBusy(true);
    try {
      const body: Record<string, string> = { phone, purpose: 'login', code };
      if (totp) body.totp = totp;
      const res = await api<{ access_token: string; refresh_token?: string }>(
        '/auth/otp/verify',
        'POST',
        body
      );
      saveSession(res.access_token, res.refresh_token ?? null);
      onAuthed();
    } catch (e) {
      setError(errText(e, t('login.signInFailed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20
      }}
    >
      <div className="card" style={{ width: 380, maxWidth: '100%' }}>
        <h3>{t('login.title')}</h3>
        <p className="muted" style={{ marginTop: 4 }}>
          {t('login.subtitle')}
        </p>
        {notice && (
          <p className="error" style={{ marginTop: 8 }}>
            {notice}
          </p>
        )}
        <div className="form" style={{ marginTop: 12 }}>
          <label>
            {t('security.accountPhone')}
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder={t('login.phonePlaceholder')}
              autoComplete="tel"
            />
          </label>
          <button className="btn" disabled={!phone.trim() || busy} onClick={() => void requestOtp()}>
            {busy ? t('login.sending') : t('login.sendCode')}
          </button>
          {codeSent && (
            <p className="ok" style={{ marginTop: 8 }}>
              {t('login.codeSent')}
            </p>
          )}
          {import.meta.env.DEV && devCode && (
            <span className="badge">{t('login.devCode', { code: devCode })}</span>
          )}
          <label>
            {t('login.codeLabel')}
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="123456"
              maxLength={6}
              inputMode="numeric"
              autoComplete="one-time-code"
            />
          </label>
          <label>
            {t('login.totpLabel')}
            <input
              value={totp}
              onChange={(e) => setTotp(e.target.value)}
              placeholder="123456"
              maxLength={6}
              inputMode="numeric"
              autoComplete="one-time-code"
            />
          </label>
          <button
            className="btn big"
            disabled={!phone.trim() || code.length !== 6 || busy}
            onClick={() => void signIn()}
          >
            {busy ? t('login.signingIn') : t('login.signIn')}
          </button>
        </div>
        {error && (
          <p className="error" style={{ marginTop: 10 }}>
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
