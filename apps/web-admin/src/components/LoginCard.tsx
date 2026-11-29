// Admin OTP + 2FA sign-in card (ARCH-008: extracted from App.tsx with its
// handlers and local state so the shell stays under the file budget).
import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { saveAdminSession } from '../lib/session';

export default function LoginCard(props: {
  setError: (message: string) => void;
  setHasToken: (value: boolean) => void;
  setShowLogin: (value: boolean) => void;
  refresh: () => Promise<void>;
}) {
  const [loginPhone, setLoginPhone] = useState('03009999999');
  const [loginOtp, setLoginOtp] = useState('');
  const [loginTotp, setLoginTotp] = useState('');
  // ADM-01: first-sign-in TOTP enrollment for platform admins.
  const [totpEnroll, setTotpEnroll] = useState<{ token: string; phone: string; secret?: string; otpauthUrl?: string } | null>(null);
  const [enrollCode, setEnrollCode] = useState('');
  const [enrollMsg, setEnrollMsg] = useState('');
  const [devOtpHint, setDevOtpHint] = useState('');

  const requestAdminOtp = async () => {
    props.setError('');
    try {
      const r = (await api('/auth/otp/request', 'POST', { phone: loginPhone, purpose: 'login' })) as { devCode?: string };
      if (r.devCode) {
        setDevOtpHint(r.devCode);
        setLoginOtp(r.devCode);
      }
    } catch (e) {
      props.setError(e instanceof Error ? e.message : String(e));
    }
  };

  const startAdminEnroll = async (token: string) => {
    setEnrollMsg('');
    try {
      const r = (await api('/auth/2fa/enroll', 'POST', { phone: loginPhone }, token)) as {
        secret: string;
        otpauth_url: string;
      };
      setTotpEnroll((s) => (s ? { ...s, secret: r.secret, otpauthUrl: r.otpauth_url } : s));
      setEnrollMsg('Add this secret to your authenticator app, then confirm the 6-digit code below.');
    } catch (e) {
      props.setError(e instanceof Error ? e.message : String(e));
    }
  };

  const verifyAdminOtp = async () => {
    props.setError('');
    setEnrollMsg('');
    try {
      const r = (await api('/auth/otp/verify', 'POST', {
        phone: loginPhone,
        purpose: 'login',
        code: loginOtp,
        totp: loginTotp.trim() || undefined
      })) as { accessToken?: string; access_token?: string; refreshToken?: string; refresh_token?: string };
      const tok = r.accessToken ?? r.access_token;
      if (tok) {
        // adm-03: persist the rotating refresh token too, so the 15-minute
        // admin TTL no longer forces a full re-login every quarter hour.
        saveAdminSession(tok, r.refreshToken ?? r.refresh_token ?? null);
        props.setHasToken(true);
        props.setShowLogin(false);
        setDevOtpHint('');
        await props.refresh();
      }
    } catch (e) {
      // ADM-01: platform admins must enroll TOTP before the first full
      // sign-in. The 403 body carries enroll_token + expires_in (preserved
      // by the API ProblemFilter). The login OTP was consumed, so the flow
      // asks for a fresh OTP after enrollment completes.
      let code = '';
      let enrollToken = '';
      if (e instanceof ApiError) {
        code = e.code ?? '';
        enrollToken =
          e.body && typeof e.body === 'object' && typeof (e.body as Record<string, unknown>).enroll_token === 'string'
            ? String((e.body as Record<string, unknown>).enroll_token)
            : '';
      }
      if (code === 'TOTP_ENROLL_REQUIRED' && enrollToken) {
        setTotpEnroll({ token: enrollToken, phone: loginPhone });
        void startAdminEnroll(enrollToken);
      } else {
        props.setError(e instanceof Error ? e.message : String(e));
      }
    }
  };

  const confirmAdminEnroll = async () => {
    if (!totpEnroll) return;
    setEnrollMsg('');
    try {
      await api('/auth/2fa/verify', 'POST', { phone: totpEnroll.phone, code: enrollCode }, totpEnroll.token);
      setTotpEnroll(null);
      setEnrollCode('');
      setLoginOtp('');
      setLoginTotp('');
      setEnrollMsg('TOTP enrolled. Request a fresh OTP and sign in with your OTP + TOTP code.');
    } catch (e) {
      setEnrollMsg(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h3>Admin OTP + 2FA Sign In</h3>
      <div className="search-row" style={{ marginTop: 8 }}>
        <input aria-label="Admin phone" placeholder="Admin phone" value={loginPhone} onChange={(e) => setLoginPhone(e.target.value)} />
        <button className="btn small" onClick={() => void requestAdminOtp()}>Request OTP</button>
        <input aria-label="6-digit OTP" placeholder="6-digit OTP" value={loginOtp} onChange={(e) => setLoginOtp(e.target.value)} />
        <input aria-label="TOTP 2FA code" placeholder="TOTP 2FA code" value={loginTotp} onChange={(e) => setLoginTotp(e.target.value)} />
        <button className="btn small" disabled={!loginOtp} onClick={() => void verifyAdminOtp()}>Verify & Sign In</button>
      </div>
      {devOtpHint && <p className="small muted">Dev OTP code: <code>{devOtpHint}</code></p>}
      {totpEnroll && (
        <div className="card" style={{ marginTop: 12, marginBottom: 0 }}>
          <h4>Enroll TOTP (required for platform admin)</h4>
          {totpEnroll.secret && (
            <>
              <p className="small muted">Add this secret to your authenticator app:</p>
              <p className="small"><code>{totpEnroll.secret}</code></p>
              <p className="small muted" style={{ wordBreak: 'break-all' }}><code>{totpEnroll.otpauthUrl}</code></p>
              <div className="search-row" style={{ marginTop: 8 }}>
                <input
                  aria-label="6-digit authenticator code"
                  placeholder="6-digit authenticator code"
                  value={enrollCode}
                  onChange={(e) => setEnrollCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                />
                <button className="btn small" disabled={enrollCode.length !== 6} onClick={() => void confirmAdminEnroll()}>
                  Confirm enrollment
                </button>
              </div>
            </>
          )}
          {enrollMsg && <p className="small muted">{enrollMsg}</p>}
        </div>
      )}
    </div>
  );
}
