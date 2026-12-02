import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, getStoredUserPhone } from '../lib/api';
import { useI18n } from '../lib/i18n';
import ReadOnlyBanner from '../components/ReadOnlyBanner';
import { getSessionRole } from '../lib/role';

// dash-06: a tenant tax class row (tax_classes jsonb entries on /shop/settings).
interface TaxClassRow {
  code: string;
  rateBps: string;
}

// FR-AUTH-007: shop security settings — TOTP 2FA enrollment (QR display),
// confirmation of a freshly scanned code, and disable. Sign-in now lives on
// the dedicated LoginScreen (dash-01).
export default function SecurityScreen() {
  const { t } = useI18n();
  // cs-06: role-aware gating mirroring the server guards —
  //   canSetPin: owner/manager/admin and not scoped (auth.controller.ts
  //     pin/set role check — the manager legitimately keeps this panel);
  //   canMutate: owner/admin and not scoped (OwnerGuard on shop settings).
  // 2FA panels stay self-service (no role guard server-side).
  const { role, scoped } = getSessionRole();
  const isOwner = role === 'owner' || role === 'admin';
  const canSetPin = (role === 'owner' || role === 'manager' || role === 'admin') && !scoped;
  const canMutate = isOwner && !scoped;
  // UX-005: the account phone comes from the signed-in session (the server
  // resolves it from the Bearer JWT). Never seed a demo number; in a tokenless
  // dev shell the field stays editable as the dev identity fallback.
  const [phone, setPhone] = useState(() => getStoredUserPhone());
  const sessionPhone = getStoredUserPhone();
  const phoneLocked = sessionPhone !== '';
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

  // dash-06: tenant tax classes (GET/PATCH /shop/settings). Rates are edited
  // as strings and validated on save (0..10000 integer bps, unique codes).
  const [taxRows, setTaxRows] = useState<TaxClassRow[]>([]);
  const [taxMsg, setTaxMsg] = useState('');
  const [taxOk, setTaxOk] = useState(false);
  const [taxBusy, setTaxBusy] = useState(false);

  // F-16: Merchant Onboarding (register a new shop)
  const [regSlug, setRegSlug] = useState('');
  const [regName, setRegName] = useState('');
  const [regCity, setRegCity] = useState('');
  const [regPhone, setRegPhone] = useState('');
  // APIDB-019: the shop_register OTP proving owner-phone possession.
  const [regOtp, setRegOtp] = useState('');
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
      const s = await api<{
        name?: string;
        settings?: { city?: string; phone?: string; address?: string };
        tax_classes?: { code?: unknown; rate_bps?: unknown }[];
      }>('/shop/settings');
      setShopName(s.name ?? '');
      setShopCity(s.settings?.city ?? '');
      setShopPhone(s.settings?.phone ?? '');
      setShopAddress(s.settings?.address ?? '');
      const classes = Array.isArray(s.tax_classes)
        ? s.tax_classes.filter(
            (tc): tc is { code: string; rate_bps: number } =>
              !!tc &&
              typeof tc.code === 'string' &&
              tc.code.trim() !== '' &&
              typeof tc.rate_bps === 'number' &&
              Number.isFinite(tc.rate_bps)
          )
        : [];
      setTaxRows(classes.map((tc) => ({ code: tc.code, rateBps: String(tc.rate_bps) })));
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

  // dash-06: parse + validate the edited rows. Note the client rule is
  // DELIBERATELY stricter than the API (which only requires string codes and
  // finite 0..10000 numbers): the screen demands unique non-empty codes and
  // integer basis points, at least one row.
  const parseTaxRows = (): { code: string; rate_bps: number }[] | null => {
    if (taxRows.length === 0) return null;
    const seen = new Set<string>();
    const out: { code: string; rate_bps: number }[] = [];
    for (const row of taxRows) {
      const code = row.code.trim();
      const raw = row.rateBps.trim();
      const bps = Number(raw);
      if (!code || seen.has(code) || raw === '' || !Number.isInteger(bps) || bps < 0 || bps > 10000) {
        return null; // raw === '' matters: Number('') === 0 would otherwise slip through
      }
      seen.add(code);
      out.push({ code, rate_bps: bps });
    }
    return out;
  };

  const saveTaxSettings = async () => {
    setTaxMsg('');
    const classes = parseTaxRows();
    if (!classes) {
      setTaxMsg(t('security.taxInvalid'));
      setTaxOk(false);
      return;
    }
    setTaxBusy(true);
    try {
      // PATCH tax_classes only; update_shop_settings COALESCEs every other field.
      await api('/shop/settings', 'PATCH', { tax_classes: classes });
      setTaxRows(classes.map((c) => ({ code: c.code, rateBps: String(c.rate_bps) })));
      setTaxMsg(t('security.taxSaved'));
      setTaxOk(true);
    } catch (e) {
      setTaxMsg(t('security.taxFailed', { error: errText(e, 'error') }));
      setTaxOk(false);
    } finally {
      setTaxBusy(false);
    }
  };

  const setTaxRow = (i: number, patch: Partial<TaxClassRow>) =>
    setTaxRows((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const addTaxRow = () => setTaxRows((rows) => [...rows, { code: '', rateBps: '0' }]);
  const removeTaxRow = (i: number) => setTaxRows((rows) => rows.filter((_, j) => j !== i));

  // APIDB-019: request the shop_register OTP for the typed owner phone.
  const requestRegOtp = async () => {
    setRegMsg('');
    setRegOk(false);
    try {
      await api('/auth/otp/request', 'POST', { phone: regPhone, purpose: 'shop_register' });
      setRegMsg(t('security.codeSent', { phone: regPhone }));
    } catch (e) {
      setRegMsg(t('security.registrationFailed', { error: errText(e, 'error') }));
      setRegOk(false);
    }
  };

  const registerNewShop = async () => {
    setRegMsg('');
    try {
      const res = await api<{ slug: string; status: string }>('/shops/register', 'POST', {
        slug: regSlug,
        name: regName,
        city: regCity || undefined,
        owner_phone: regPhone,
        code: regOtp
      });
      setRegMsg(t('security.shopRegistered', { slug: res.slug, status: res.status }));
      setRegOk(true);
      setRegOtp('');
    } catch (e) {
      setRegMsg(t('security.registrationFailed', { error: errText(e, 'error') }));
      setRegOk(false);
    }
  };

  return (
    <div>
      {isOwner && !canMutate && <ReadOnlyBanner />}
      {/* SYS4-DSH-001: the 2FA status/enroll/disable endpoints reject scoped
          support tokens (TOKEN_SCOPE_INVALID), so hide the whole 2FA card in a
          read-only support session instead of showing controls that always 403. */}
      {!scoped && (
      <>
      <div className="card" style={{ marginBottom: 14 }}>
        <strong>{t('security.accountPhone')}</strong>
        <div className="search-row" style={{ marginTop: 8 }}>
          <input
            value={phone}
            aria-label={t('security.accountPhone')}
            onChange={(e) => setPhone(e.target.value)}
            placeholder={t('security.phonePlaceholder')}
            readOnly={phoneLocked}
          />
          <button className="btn" onClick={() => void loadStatus()}>{t('security.checkStatus')}</button>
        </div>
        {phoneLocked && (
          <p className="muted" style={{ marginTop: 8 }}>{t('security.sessionPhoneNote')}</p>
        )}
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
      </>
      )}

      {canSetPin && (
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
      )}

      {canMutate && (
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
      )}

      {canMutate && (
        <div className="card" style={{ marginTop: 14 }}>
          <strong>{t('security.taxSettings')}</strong>
          <p className="muted" style={{ marginTop: 4 }}>
            {t('security.taxSettingsDesc')}
          </p>
          {taxRows.map((row, i) => (
            <div className="row2" style={{ marginTop: 8 }} key={i}>
              <input
                value={row.code}
                onChange={(e) => setTaxRow(i, { code: e.target.value })}
                placeholder={t('security.taxCodePlaceholder')}
                aria-label={t('security.taxCodeLabel')}
              />
              <input
                type="number"
                value={row.rateBps}
                onChange={(e) => setTaxRow(i, { rateBps: e.target.value })}
                placeholder="1700"
                aria-label={t('security.taxRateLabel')}
                min={0}
                max={10000}
                step={1}
              />
              <button
                type="button"
                className="btn small"
                aria-label={t('security.taxRemoveRow')}
                onClick={() => removeTaxRow(i)}
              >
                ✕
              </button>
            </div>
          ))}
          <div className="row2" style={{ marginTop: 8 }}>
            <button type="button" className="btn small" onClick={addTaxRow}>{t('security.taxAddRow')}</button>
            <button className="btn" disabled={taxBusy} onClick={() => void saveTaxSettings()}>
              {t('security.saveTaxSettings')}
            </button>
          </div>
          {taxMsg && <p className={taxOk ? 'ok' : 'error'} style={{ marginTop: 8 }}>{taxMsg}</p>}
        </div>
      )}

      {/* SYS4-SEC-002: Merchant Onboarding (Request OTP + Register shop) is a
          real write (POST /shops/register). It must not be offered during a
          read-only scoped support session, matching the canMutate gate on the
          sibling mutation panels. */}
      {!scoped && (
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
          <label>
            {t('security.registerOtp')}
            <input
              value={regOtp}
              onChange={(e) => setRegOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder={t('security.codePlaceholder')}
              maxLength={6}
            />
          </label>
          <div className="row2" style={{ marginTop: 4 }}>
            <button className="btn small" disabled={!regPhone} onClick={() => void requestRegOtp()}>
              {t('security.sendCode')}
            </button>
            <button className="btn" disabled={!regSlug || !regName || !regPhone || !regOtp} onClick={() => void registerNewShop()}>
              {t('security.registerShop')}
            </button>
          </div>
        </div>
        {regMsg && <p className={regOk ? 'ok' : 'error'} style={{ marginTop: 8 }}>{regMsg}</p>}
      </div>
      )}
    </div>
  );
}
