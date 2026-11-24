import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, setAuthToken } from '../lib/api';
import { useI18n } from '../lib/i18n';

// FR-AUTH-007: shop security settings — TOTP 2FA enrollment (QR display),
// confirmation of a freshly scanned code, disable, and a login simulation
// that demonstrates the enforced second factor at login time.
export default function SecurityScreen() {
  const { t } = useI18n();
  const [phone, setPhone] = useState('03007778888');
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [statusErr, setStatusErr] = useState('');

  const [secret, setSecret] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [enrollMsg, setEnrollMsg] = useState('');
  const [confirmCode, setConfirmCode] = useState('');
  const [confirmResult, setConfirmResult] = useState('');
  const [confirmOk, setConfirmOk] = useState(false);

  const [disableCode, setDisableCode] = useState('');
  const [disableResult, setDisableResult] = useState('');

  const [devCode, setDevCode] = useState('');
  const [loginOtp, setLoginOtp] = useState('');
  const [loginTotp, setLoginTotp] = useState('');
  const [loginResult, setLoginResult] = useState('');
  const [loginOk, setLoginOk] = useState(false);

  // F-17: Static 4-6 digit Manager PIN
  const [managerPin, setManagerPin] = useState('');
  const [pinMsg, setPinMsg] = useState('');
  const [pinOk, setPinOk] = useState(false);

  // F-56: Shop Settings
  const [shopName, setShopName] = useState('');
  const [shopCity, setShopCity] = useState('');
  const [shopPhone, setShopPhone] = useState('');
  const [shopAddress, setShopAddress] = useState('');
  const [shopMsg, setShopMsg] = useState('');
  const [shopOk, setShopOk] = useState(false);

  // F-16: Merchant Onboarding (register a new shop)
  const [regSlug, setRegSlug] = useState('');
  const [regName, setRegName] = useState('');
  const [regCity, setRegCity] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regMsg, setRegMsg] = useState('');
  const [regOk, setRegOk] = useState(false);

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
      setStatusErr(errText(e, t('security.statusError')));
    }
  };

  useEffect(() => {
    void loadStatus();
    void loadShopSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const enroll = async () => {
    setEnrollMsg('');
    setQrDataUrl('');
    setSecret('');
    setConfirmResult('');
    setConfirmOk(false);
    try {
      const res = await api<{ secret: string; otpauth_url: string }>('/auth/2fa/enroll', 'POST', { phone });
      setSecret(res.secret);
      setQrDataUrl(await QRCode.toDataURL(res.otpauth_url, { width: 220, margin: 2 }));
      setEnrollMsg(t('security.enrollMsg'));
      await loadStatus();
    } catch (e) {
      setEnrollMsg(t('security.enrollFailed', { error: errText(e, 'error') }));
    }
  };

  const confirm = async () => {
    setConfirmResult('');
    try {
      await api<{ valid: boolean }>('/auth/2fa/verify', 'POST', { phone, code: confirmCode });
      setConfirmResult(t('security.codeVerified'));
      setConfirmOk(true);
    } catch (e) {
      setConfirmResult(t('security.verificationFailed', { error: errText(e, 'error') }));
      setConfirmOk(false);
    }
  };

  const disable = async () => {
    setDisableResult('');
    try {
      await api<{ disabled: boolean }>('/auth/2fa/disable', 'POST', { phone, code: disableCode });
      setDisableCode('');
      setDisableResult(t('security.twoFaDisabled'));
      await loadStatus();
    } catch (e) {
      setDisableResult(t('security.disableFailed', { error: errText(e, 'error') }));
    }
  };

  const requestOtp = async () => {
    setLoginResult('');
    setDevCode('');
    try {
      const res = await api<{ devCode?: string }>('/auth/otp/request', 'POST', { phone, purpose: 'login' });
      setDevCode(res.devCode ?? '');
    } catch (e) {
      setLoginResult(t('security.otpFailed', { error: errText(e, 'error') }));
      setLoginOk(false);
    }
  };

  const testLogin = async () => {
    setLoginResult('');
    try {
      const body: Record<string, string> = { phone, purpose: 'login', code: loginOtp };
      if (loginTotp) body.totp = loginTotp;
      const res = await api<{ access_token: string }>('/auth/otp/verify', 'POST', body);
      setAuthToken(res.access_token);
      setLoginResult(t('security.loginOk', { prefix: res.access_token.slice(0, 24) }));
      setLoginOk(true);
    } catch (e) {
      setLoginResult(t('security.loginRejected', { error: errText(e, 'error') }));
      setLoginOk(false);
    }
  };

  const saveManagerPin = async () => {
    setPinMsg('');
    try {
      await api('/auth/pin/set', 'POST', { phone, pin: managerPin });
      setManagerPin('');
      setPinMsg(t('security.pinSaved'));
      setPinOk(true);
    } catch (e) {
      setPinMsg(t('security.pinFailed', { error: errText(e, 'error') }));
      setPinOk(false);
    }
  };

  const loadShopSettings = async () => {
    try {
      const s = await api<{ name?: string; settings?: { city?: string; phone?: string; address?: string } }>('/shop/settings');
      setShopName(s.name ?? '');
      setShopCity(s.settings?.city ?? '');
      setShopPhone(s.settings?.phone ?? '');
      setShopAddress(s.settings?.address ?? '');
    } catch {
      /* ignore on initial load */
    }
  };

  const saveShopSettings = async () => {
    setShopMsg('');
    try {
      await api('/shop/settings', 'PATCH', {
        name: shopName || undefined,
        city: shopCity || undefined,
        phone: shopPhone || undefined,
        address: shopAddress || undefined
      });
      setShopMsg(t('security.shopSaved'));
      setShopOk(true);
    } catch (e) {
      setShopMsg(t('security.shopFailed', { error: errText(e, 'error') }));
      setShopOk(false);
    }
  };

  const registerNewShop = async () => {
    setRegMsg('');
    try {
      const res = await api<{ slug: string; status: string }>('/shops/register', 'POST', {
        slug: regSlug,
        name: regName,
        city: regCity || undefined,
        owner_phone: regPhone
      });
      setRegMsg(t('security.shopRegistered', { slug: res.slug, status: res.status }));
      setRegOk(true);
    } catch (e) {
      setRegMsg(t('security.registrationFailed', { error: errText(e, 'error') }));
      setRegOk(false);
    }
  };

  return (
    <div>
      <div className="card" style={{ marginBottom: 14 }}>
        <strong>{t('security.accountPhone')}</strong>
        <div className="search-row" style={{ marginTop: 8 }}>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t('security.phonePlaceholder')} />
          <button className="btn" onClick={() => void loadStatus()}>{t('security.checkStatus')}</button>
        </div>
        <p className="muted" style={{ marginTop: 8 }}>
          {t('security.status', { status: enabled === null ? (statusErr || '…') : enabled ? t('security.twoFaOn') : t('security.twoFaOff') })}
        </p>
        {enabled !== null && !enabled && <button className="btn" onClick={() => void enroll()}>{t('security.enable2fa')}</button>}
      </div>

      {qrDataUrl && (
        <div className="card" style={{ marginBottom: 14 }}>
          <strong>{t('security.enrollQr', { phone })}</strong>
          <div style={{ marginTop: 8 }}>
            <img src={qrDataUrl} alt={t('security.qrAlt')} style={{ border: '1px solid var(--border)', borderRadius: 8, background: '#fff' }} />
          </div>
          <p className="muted" style={{ marginTop: 8 }}>{enrollMsg}</p>
          <p className="muted">{t('security.manualSecret')} <code>{secret}</code></p>
          <div className="search-row" style={{ marginTop: 8 }}>
            <input value={confirmCode} onChange={(e) => setConfirmCode(e.target.value)} placeholder={t('security.codePlaceholder')} maxLength={6} />
            <button className="btn" onClick={() => void confirm()}>{t('security.confirmCode')}</button>
          </div>
          {confirmResult && <p className={confirmOk ? 'ok' : 'error'} style={{ marginTop: 8 }}>{confirmResult}</p>}
        </div>
      )}

      {enabled && (
        <div className="card" style={{ marginBottom: 14 }}>
          <strong>{t('security.disable2fa')}</strong>
          <div className="search-row" style={{ marginTop: 8 }}>
            <input value={disableCode} onChange={(e) => setDisableCode(e.target.value)} placeholder={t('security.currentCode')} maxLength={6} />
            <button className="btn" onClick={() => void disable()}>{t('security.disable')}</button>
          </div>
          {disableResult && <p className="muted" style={{ marginTop: 8 }}>{disableResult}</p>}
        </div>
      )}

      <div className="card">
        <strong>{t('security.loginSimulation')}</strong>
        <p className="muted" style={{ marginTop: 4 }}>
          {t('security.loginSimDesc')}
        </p>
        <div className="search-row" style={{ marginTop: 8 }}>
          <button className="btn" onClick={() => void requestOtp()}>{t('security.requestOtp')}</button>
          {devCode && <span className="badge">{t('security.devCode', { code: devCode })}</span>}
        </div>
        <div className="search-row" style={{ marginTop: 8 }}>
          <input value={loginOtp} onChange={(e) => setLoginOtp(e.target.value)} placeholder={t('security.otpPlaceholder')} maxLength={6} />
          <input value={loginTotp} onChange={(e) => setLoginTotp(e.target.value)} placeholder={t('security.totpPlaceholder')} maxLength={6} />
          <button className="btn" onClick={() => void testLogin()}>{t('security.verifyLogin')}</button>
        </div>
        {loginResult && <p className={loginOk ? 'ok' : 'error'} style={{ marginTop: 8 }}>{loginResult}</p>}
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <strong>{t('security.managerPin')}</strong>
        <p className="muted" style={{ marginTop: 4 }}>
          {t('security.managerPinDesc')}
        </p>
        <div className="search-row" style={{ marginTop: 8 }}>
          <input
            type="password"
            value={managerPin}
            onChange={(e) => setManagerPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder={t('security.pinPlaceholder')}
            maxLength={6}
          />
          <button className="btn" disabled={managerPin.length < 4} onClick={() => void saveManagerPin()}>
            {t('security.saveManagerPin')}
          </button>
        </div>
        {pinMsg && <p className={pinOk ? 'ok' : 'error'} style={{ marginTop: 8 }}>{pinMsg}</p>}
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <strong>{t('security.shopSettings')}</strong>
        <div className="form" style={{ marginTop: 8 }}>
          <label>
            {t('security.shopName')}
            <input value={shopName} onChange={(e) => setShopName(e.target.value)} placeholder={t('security.shopNamePlaceholder')} />
          </label>
          <label>
            {t('security.city')}
            <input value={shopCity} onChange={(e) => setShopCity(e.target.value)} placeholder={t('security.cityPlaceholder')} />
          </label>
          <label>
            {t('security.contactPhone')}
            <input value={shopPhone} onChange={(e) => setShopPhone(e.target.value)} placeholder={t('security.phoneExample')} />
          </label>
          <label>
            {t('security.address')}
            <input value={shopAddress} onChange={(e) => setShopAddress(e.target.value)} placeholder={t('security.addressPlaceholder')} />
          </label>
          <button className="btn" onClick={() => void saveShopSettings()}>{t('security.saveShopSettings')}</button>
        </div>
        {shopMsg && <p className={shopOk ? 'ok' : 'error'} style={{ marginTop: 8 }}>{shopMsg}</p>}
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <strong>{t('security.merchantOnboarding')}</strong>
        <div className="form" style={{ marginTop: 8 }}>
          <label>
            {t('security.shopSlug')}
            <input value={regSlug} onChange={(e) => setRegSlug(e.target.value)} placeholder={t('security.slugPlaceholder')} />
          </label>
          <label>
            {t('security.shopName')}
            <input value={regName} onChange={(e) => setRegName(e.target.value)} placeholder={t('security.shopNamePlaceholder2')} />
          </label>
          <label>
            {t('security.city')}
            <input value={regCity} onChange={(e) => setRegCity(e.target.value)} placeholder={t('security.cityPlaceholder2')} />
          </label>
          <label>
            {t('security.ownerPhone')}
            <input value={regPhone} onChange={(e) => setRegPhone(e.target.value)} placeholder={t('security.phoneExample')} />
          </label>
          <button className="btn" disabled={!regSlug || !regName || !regPhone} onClick={() => void registerNewShop()}>
            {t('security.registerShop')}
          </button>
        </div>
        {regMsg && <p className={regOk ? 'ok' : 'error'} style={{ marginTop: 8 }}>{regMsg}</p>}
      </div>
    </div>
  );
}
