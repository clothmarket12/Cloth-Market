import { useState } from 'react';
import { api, getStoredUser, saveSession, switchTenant, type SessionUser } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { roleLabel } from '../lib/labels';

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
  // dash-21: a stored user from a previous session lets us render the shop
  // picker BEFORE the OTP round-trip and send the tenant_id hint on verify.
  const [knownUser] = useState<SessionUser | null>(() => getStoredUser());
  const [preTenant, setPreTenant] = useState<string>(() => getStoredUser()?.tenant_id ?? '');
  // Post-verify chooser: the OTP is already consumed, so a different pick is
  // materialized by rotating the fresh refresh token with the tenant hint.
  const [pending, setPending] = useState<{ access: string; refresh: string | null; user: SessionUser } | null>(null);
  const [chosen, setChosen] = useState('');
  const [switchErr, setSwitchErr] = useState('');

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
      // dash-21: hint the server when we already know the owner's shops, so
      // the minted token is scoped to the last-used shop on the first try.
      if (knownUser && knownUser.memberships.length > 1 && preTenant) body.tenant_id = preTenant;
      const res = await api<{ access_token: string; refresh_token?: string; user?: SessionUser }>(
        '/auth/otp/verify',
        'POST',
        body
      );
      const user = res.user ?? null;
      if (user && user.memberships.length > 1 && user.tenant_id !== preTenant) {
        // First login, or the stored hint was not honored (membership status
        // changed server-side). Nothing is persisted until a shop is chosen.
        setPending({ access: res.access_token, refresh: res.refresh_token ?? null, user });
        return;
      }
      saveSession(res.access_token, res.refresh_token ?? null, user);
      onAuthed();
    } catch (e) {
      setError(errText(e, t('login.signInFailed')));
    } finally {
      setBusy(false);
    }
  };

  const continueToShop = async () => {
    if (!pending || !chosen) return;
    setSwitchErr('');
    setBusy(true);
    try {
      if (chosen === pending.user.tenant_id) {
        saveSession(pending.access, pending.refresh, pending.user);
        onAuthed();
        return;
      }
      // dash-21 review fix: rotate the FRESH verify-issued refresh token
      // (nothing is persisted yet, so getStoredRefreshToken would be stale);
      // the server re-checks active membership, so this cannot cross tenants.
      if (await switchTenant(chosen, pending.refresh ?? undefined)) onAuthed();
      else setSwitchErr(t('login.switchFailed'));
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
      {pending ? (
        <div className="card" style={{ width: 380, maxWidth: '100%' }}>
          <h3>{t('login.chooseShopTitle')}</h3>
          <p className="muted" style={{ marginTop: 4 }}>{t('login.chooseShopHint')}</p>
          <div className="form" style={{ marginTop: 12 }}>
            {pending.user.memberships.map((m) => (
              <label key={m.tenantId} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="radio"
                  name="shop"
                  value={m.tenantId}
                  checked={chosen === m.tenantId}
                  onChange={() => setChosen(m.tenantId)}
                />
                <span>
                  <b>{m.tenantName ?? m.tenantSlug ?? m.tenantId}</b>
                  <span className="small"> {roleLabel(t, m.role)}</span>
                </span>
              </label>
            ))}
            <button className="btn big" disabled={!chosen || busy} onClick={() => void continueToShop()}>
              {busy ? t('login.signingIn') : t('login.continue')}
            </button>
            {switchErr && <p className="error" style={{ marginTop: 8 }}>{switchErr}</p>}
            <button
              className="btn small"
              onClick={() => {
                // dash-21 review note: returning to the form after a consumed
                // OTP means the old code can no longer be reused — the user
                // must request a fresh one (server returns PIN_INVALID).
                setPending(null);
                setChosen('');
              }}
            >
              {t('login.changeAccount')}
            </button>
          </div>
        </div>
      ) : (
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
          {knownUser && knownUser.memberships.length > 1 && (
            <label>
              {t('login.shopLabel')}
              <select value={preTenant} onChange={(e) => setPreTenant(e.target.value)}>
                {knownUser.memberships.map((m) => (
                  <option key={m.tenantId} value={m.tenantId}>
                    {m.tenantName ?? m.tenantSlug ?? m.tenantId}
                  </option>
                ))}
              </select>
            </label>
          )}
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
      )}
    </div>
  );
}
