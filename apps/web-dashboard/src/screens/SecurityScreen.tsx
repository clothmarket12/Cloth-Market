import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api } from '../lib/api';

// FR-AUTH-007: shop security settings — TOTP 2FA enrollment (QR display),
// confirmation of a freshly scanned code, disable, and a login simulation
// that demonstrates the enforced second factor at login time.
export default function SecurityScreen() {
  const [phone, setPhone] = useState('03007778888');
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [statusErr, setStatusErr] = useState('');

  const [secret, setSecret] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [enrollMsg, setEnrollMsg] = useState('');
  const [confirmCode, setConfirmCode] = useState('');
  const [confirmResult, setConfirmResult] = useState('');

  const [disableCode, setDisableCode] = useState('');
  const [disableResult, setDisableResult] = useState('');

  const [devCode, setDevCode] = useState('');
  const [loginOtp, setLoginOtp] = useState('');
  const [loginTotp, setLoginTotp] = useState('');
  const [loginResult, setLoginResult] = useState('');

  const errText = (e: unknown, fallback: string): string => {
    const err = e as Error & { code?: string; status?: number };
    return err.code ? err.code + ' — ' + err.message : err.message || fallback;
  };

  const loadStatus = async () => {
    setStatusErr('');
    try {
      const res = await api<{ enabled: boolean }>('/auth/2fa/status?phone=' + encodeURIComponent(phone));
      setEnabled(res.enabled);
    } catch (e) {
      setEnabled(null);
      setStatusErr(errText(e, 'Could not load 2FA status'));
    }
  };

  useEffect(() => {
    void loadStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const enroll = async () => {
    setEnrollMsg('');
    setQrDataUrl('');
    setSecret('');
    setConfirmResult('');
    try {
      const res = await api<{ secret: string; otpauth_url: string }>('/auth/2fa/enroll', 'POST', { phone });
      setSecret(res.secret);
      setQrDataUrl(await QRCode.toDataURL(res.otpauth_url, { width: 220, margin: 2 }));
      setEnrollMsg('2FA is now ACTIVE. Scan the QR code with your authenticator app, then confirm below with a code from the app.');
      await loadStatus();
    } catch (e) {
      setEnrollMsg('Enroll failed: ' + errText(e, 'error'));
    }
  };

  const confirm = async () => {
    setConfirmResult('');
    try {
      await api<{ valid: boolean }>('/auth/2fa/verify', 'POST', { phone, code: confirmCode });
      setConfirmResult('Code verified — the authenticator app and the server are in sync.');
    } catch (e) {
      setConfirmResult('Verification failed: ' + errText(e, 'error'));
    }
  };

  const disable = async () => {
    setDisableResult('');
    try {
      await api<{ disabled: boolean }>('/auth/2fa/disable', 'POST', { phone, code: disableCode });
      setDisableCode('');
      setDisableResult('2FA disabled.');
      await loadStatus();
    } catch (e) {
      setDisableResult('Disable failed: ' + errText(e, 'error'));
    }
  };

  const requestOtp = async () => {
    setLoginResult('');
    setDevCode('');
    try {
      const res = await api<{ devCode?: string }>('/auth/otp/request', 'POST', { phone, purpose: 'login' });
      setDevCode(res.devCode ?? '');
    } catch (e) {
      setLoginResult('OTP request failed: ' + errText(e, 'error'));
    }
  };

  const testLogin = async () => {
    setLoginResult('');
    try {
      const body: Record<string, string> = { phone, purpose: 'login', code: loginOtp };
      if (loginTotp) body.totp = loginTotp;
      const res = await api<{ access_token: string }>('/auth/otp/verify', 'POST', body);
      setLoginResult('Login OK — access token issued (' + res.access_token.slice(0, 24) + '…)');
    } catch (e) {
      setLoginResult('Login rejected: ' + errText(e, 'error'));
    }
  };

  return (
    <div>
      <div className="card" style={{ marginBottom: 14 }}>
        <strong>Account phone</strong>
        <div className="search-row" style={{ marginTop: 8 }}>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone (dev identity)" />
          <button className="btn" onClick={() => void loadStatus()}>Check status</button>
        </div>
        <p className="muted" style={{ marginTop: 8 }}>
          Status: {enabled === null ? (statusErr || '…') : enabled ? '2FA enabled — login requires a TOTP code' : '2FA disabled'}
        </p>
        {enabled !== null && !enabled && <button className="btn" onClick={() => void enroll()}>Enable 2FA</button>}
      </div>

      {qrDataUrl && (
        <div className="card" style={{ marginBottom: 14 }}>
          <strong>Enrollment QR — {phone}</strong>
          <div style={{ marginTop: 8 }}>
            <img src={qrDataUrl} alt="TOTP enrollment QR code" style={{ border: '1px solid var(--border)', borderRadius: 8, background: '#fff' }} />
          </div>
          <p className="muted" style={{ marginTop: 8 }}>{enrollMsg}</p>
          <p className="muted">Manual entry secret: <code>{secret}</code></p>
          <div className="search-row" style={{ marginTop: 8 }}>
            <input value={confirmCode} onChange={(e) => setConfirmCode(e.target.value)} placeholder="6-digit code from app" maxLength={6} />
            <button className="btn" onClick={() => void confirm()}>Confirm code</button>
          </div>
          {confirmResult && <p className={confirmResult.startsWith('Code verified') ? 'ok' : 'error'} style={{ marginTop: 8 }}>{confirmResult}</p>}
        </div>
      )}

      {enabled && (
        <div className="card" style={{ marginBottom: 14 }}>
          <strong>Disable 2FA</strong>
          <div className="search-row" style={{ marginTop: 8 }}>
            <input value={disableCode} onChange={(e) => setDisableCode(e.target.value)} placeholder="Current 6-digit code" maxLength={6} />
            <button className="btn" onClick={() => void disable()}>Disable</button>
          </div>
          {disableResult && <p className="muted" style={{ marginTop: 8 }}>{disableResult}</p>}
        </div>
      )}

      <div className="card">
        <strong>Login simulation (dev)</strong>
        <p className="muted" style={{ marginTop: 4 }}>
          Request an OTP, then verify it. If 2FA is enabled, login is rejected with TOTP_REQUIRED until a valid TOTP is supplied.
        </p>
        <div className="search-row" style={{ marginTop: 8 }}>
          <button className="btn" onClick={() => void requestOtp()}>Request OTP</button>
          {devCode && <span className="badge">dev code: {devCode}</span>}
        </div>
        <div className="search-row" style={{ marginTop: 8 }}>
          <input value={loginOtp} onChange={(e) => setLoginOtp(e.target.value)} placeholder="OTP code" maxLength={6} />
          <input value={loginTotp} onChange={(e) => setLoginTotp(e.target.value)} placeholder="TOTP code (leave empty to see TOTP_REQUIRED)" maxLength={6} />
          <button className="btn" onClick={() => void testLogin()}>Verify login</button>
        </div>
        {loginResult && <p className={loginResult.startsWith('Login OK') ? 'ok' : 'error'} style={{ marginTop: 8 }}>{loginResult}</p>}
      </div>
    </div>
  );
}
