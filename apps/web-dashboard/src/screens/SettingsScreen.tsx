import { useCallback, useEffect, useState } from 'react';
import { formatPktDateTime } from '@clothmarket/shared';
import { api } from '../lib/api';
import { getSessionUserId } from '../lib/role';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';
import ReadOnlyBanner from '../components/ReadOnlyBanner';

// dash-15: owner-only Settings area — Staff, API keys and Webhooks screens
// over staff.controller.ts and integrations.controller.ts. The server keeps
// enforcing OwnerGuard on every mutation; the shell hides this tab for
// non-owners (App.tsx) and each panel hides mutation controls during
// read-only support sessions (scoped JWT claim), mirroring
// SUPPORT_SESSION_READ_ONLY. GETs remain visible for scoped admin sessions.

type SettingsPage = 'staff' | 'keys' | 'webhooks';

interface StaffRecord {
  userId: string;
  phone: string;
  name: string;
  role: string;
  inviteStatus?: string;
}

interface ApiKeyRecord {
  id: string;
  name: string;
  active: boolean;
  scopes: string[];
  lastUsedAt?: string;
  createdAt: string;
}

interface WebhookEndpointRecord {
  id: string;
  url: string;
  active: boolean;
  createdAt: string;
}

const ROLES = ['staff', 'manager', 'owner'] as const;
const SCOPES = ['products:read', 'orders:read', 'orders:pii'] as const;

function errText(e: unknown, fallback: string): string {
  const err = e as Error & { code?: string };
  return err.code ? err.code + ' — ' + err.message : err.message || fallback;
}

function StaffPanel({ canMutate }: { canMutate: boolean }) {
  const { t } = useI18n();
  const [staff, setStaff] = useState<StaffRecord[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<'staff' | 'manager' | 'owner'>('staff');
  const [inviteOk, setInviteOk] = useState('');
  const [inviteErr, setInviteErr] = useState('');
  const [devCode, setDevCode] = useState('');
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const ownUserId = getSessionUserId();

  const load = useCallback(() => {
    setBusy(true);
    api<StaffRecord[]>('/staff')
      .then((rows) => {
        setStaff(rows);
        setError('');
      })
      .catch((e: unknown) => setError(errText(e, t('settings.staff.loadError'))))
      .finally(() => setBusy(false));
  }, [t]);

  // oxlint-disable-next-line react/set-state-in-effect -- fetch on mount
  useEffect(() => {
    load();
  }, [load]);

  const invite = async () => {
    setInviteErr('');
    setInviteOk('');
    setDevCode('');
    try {
      const res = await api<{ userId: string; phone: string; role: string; devCode?: string }>(
        '/staff/invite',
        'POST',
        { phone, role, name: name.trim() === '' ? undefined : name }
      );
      setPhone('');
      setName('');
      setInviteOk(t('settings.staff.invited', { phone: res.phone }));
      if (import.meta.env.DEV && res.devCode) setDevCode(res.devCode);
      load();
    } catch (e) {
      setInviteErr(errText(e, t('settings.staff.inviteFailed')));
    }
  };

  const changeRole = async (userId: string, next: string) => {
    setError('');
    try {
      await api('/staff/' + userId, 'PATCH', { role: next });
      load();
    } catch (e) {
      setError(errText(e, t('settings.staff.roleFailed')));
    }
  };

  const remove = async (userId: string) => {
    setError('');
    try {
      await api('/staff/' + userId, 'DELETE');
      setConfirmRemove(null);
      load();
    } catch (e) {
      setError(errText(e, t('settings.staff.removeFailed')));
    }
  };

  return (
    <div>
      {!canMutate && <ReadOnlyBanner />}
      {error && <p className="error" role="alert">{error}</p>}
      {busy && <p className="muted">{t('common.loading')}</p>}
      <table>
        <thead>
          <tr>
            <th>{t('settings.staff.colName')}</th>
            <th>{t('settings.staff.colPhone')}</th>
            <th>{t('settings.staff.colRole')}</th>
            <th>{t('settings.staff.colStatus')}</th>
            {canMutate && <th>{t('common.actions')}</th>}
          </tr>
        </thead>
        <tbody>
          {staff.map((s) => (
            <tr key={s.userId}>
              <td>{s.name || '—'}</td>
              <td><Ltr>{s.phone}</Ltr></td>
              <td>
                {canMutate ? (
                  <select
                    value={s.role}
                    aria-label={t('settings.staff.changeRoleLabel', { name: s.name || s.phone })}
                    // SYS3-DSH-004: mirror the Delete self-guard — the signed-in
                    // owner cannot silently demote themselves (which the server
                    // accepts whenever another owner exists, then revokes their
                    // refresh token and locks them out of Settings).
                    disabled={s.userId === ownUserId}
                    onChange={(e) => void changeRole(s.userId, e.target.value)}
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>{t('settings.staff.role.' + r)}</option>
                    ))}
                  </select>
                ) : (
                  t('settings.staff.role.' + s.role)
                )}
              </td>
              <td>{s.inviteStatus || '—'}</td>
              {canMutate && (
                <td>
                  {confirmRemove === s.userId ? (
                    <span className="row">
                      <button className="btn small" onClick={() => void remove(s.userId)}>{t('common.confirm')}</button>
                      <button className="btn small" onClick={() => setConfirmRemove(null)}>{t('common.cancel')}</button>
                    </span>
                  ) : (
                    <button
                      className="btn small"
                      disabled={s.userId === ownUserId}
                      onClick={() => setConfirmRemove(s.userId)}
                    >
                      {t('common.delete')}
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
          {staff.length === 0 && !busy && (
            <tr><td colSpan={canMutate ? 5 : 4} className="muted">{t('settings.staff.noStaff')}</td></tr>
          )}
        </tbody>
      </table>
      {canMutate && (
        <div className="card" style={{ marginTop: 12 }}>
          <h3>{t('settings.staff.inviteTitle')}</h3>
          <div className="row">
            <input
              placeholder={t('settings.staff.phonePlaceholder')}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            <input
              placeholder={t('settings.staff.namePlaceholder')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <select
              value={role}
              aria-label={t('settings.staff.roleLabel')}
              onChange={(e) => setRole(e.target.value as 'staff' | 'manager' | 'owner')}
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>{t('settings.staff.role.' + r)}</option>
              ))}
            </select>
            <button className="btn" disabled={busy || phone.trim() === ''} onClick={() => void invite()}>
              {t('settings.staff.invite')}
            </button>
          </div>
          {inviteOk && <p className="muted" role="status">{inviteOk}</p>}
          {inviteErr && <p className="error" role="alert">{inviteErr}</p>}
          {devCode && <p className="muted">{t('settings.staff.devCode', { code: devCode })}</p>}
        </div>
      )}
    </div>
  );
}

function ApiKeysPanel({ canMutate }: { canMutate: boolean }) {
  const { t } = useI18n();
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [newKey, setNewKey] = useState('');
  const [copied, setCopied] = useState(false);
  const [createErr, setCreateErr] = useState('');

  const load = useCallback(() => {
    setBusy(true);
    api<ApiKeyRecord[]>('/api-keys')
      .then((rows) => {
        setKeys(rows);
        setError('');
      })
      .catch((e: unknown) => setError(errText(e, t('settings.keys.loadError'))))
      .finally(() => setBusy(false));
  }, [t]);

  // oxlint-disable-next-line react/set-state-in-effect -- fetch on mount
  useEffect(() => {
    load();
  }, [load]);

  const toggleScope = (s: string) =>
    setScopes((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));

  const create = async () => {
    setCreateErr('');
    setNewKey('');
    setCopied(false);
    try {
      const res = await api<ApiKeyRecord & { api_key: string }>('/api-keys', 'POST', {
        name,
        scopes
      });
      setNewKey(res.api_key);
      setName('');
      setScopes([]);
      load();
    } catch (e) {
      setCreateErr(errText(e, t('settings.keys.createFailed')));
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // Clipboard unavailable (e.g. non-secure context) — value is still visible to copy manually.
    }
  };

  const deactivate = async (id: string) => {
    setError('');
    try {
      await api('/api-keys/' + id, 'DELETE');
      load();
    } catch (e) {
      setError(errText(e, t('settings.keys.deactivateFailed')));
    }
  };

  return (
    <div>
      {!canMutate && <ReadOnlyBanner />}
      {error && <p className="error" role="alert">{error}</p>}
      {newKey && (
        <div className="notice warn" role="status" style={{ marginBottom: 12 }}>
          <span className="small">
            <b>{t('settings.keys.createdWarning')}</b>
            <br />
            <code>{newKey}</code>{' '}
            <button className="btn small" onClick={() => void copy(newKey)}>
              {copied ? t('settings.keys.copied') : t('settings.keys.copy')}
            </button>
          </span>
        </div>
      )}
      {busy && <p className="muted">{t('common.loading')}</p>}
      <table>
        <thead>
          <tr>
            <th>{t('settings.keys.colName')}</th>
            <th>{t('settings.keys.colScopes')}</th>
            <th>{t('settings.keys.colStatus')}</th>
            <th>{t('settings.keys.colLastUsed')}</th>
            <th>{t('settings.keys.colCreated')}</th>
            {canMutate && <th>{t('common.actions')}</th>}
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => (
            <tr key={k.id}>
              <td>{k.name}</td>
              <td><Ltr>{k.scopes.join(', ')}</Ltr></td>
              <td>{k.active ? t('settings.keys.statusActive') : t('settings.keys.statusInactive')}</td>
              {/* AUD-C1-045: PKT-fixed formatting, matching the order drawer. */}
              <td><Ltr>{k.lastUsedAt ? formatPktDateTime(k.lastUsedAt) : '—'}</Ltr></td>
              <td><Ltr>{formatPktDateTime(k.createdAt)}</Ltr></td>
              {canMutate && (
                <td>
                  <button className="btn small" disabled={!k.active} onClick={() => void deactivate(k.id)}>
                    {t('settings.keys.deactivate')}
                  </button>
                </td>
              )}
            </tr>
          ))}
          {keys.length === 0 && !busy && (
            <tr><td colSpan={canMutate ? 6 : 5} className="muted">{t('settings.keys.noKeys')}</td></tr>
          )}
        </tbody>
      </table>
      {canMutate && (
        <div className="card" style={{ marginTop: 12 }}>
          <h3>{t('settings.keys.createTitle')}</h3>
          <div className="row">
            <input
              placeholder={t('settings.keys.namePlaceholder')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button className="btn" disabled={busy || name.trim() === ''} onClick={() => void create()}>
              {t('settings.keys.create')}
            </button>
          </div>
          <div className="row" role="group" aria-label={t('settings.keys.scopesLabel')}>
            {SCOPES.map((s) => (
              <label key={s} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={scopes.includes(s)} onChange={() => toggleScope(s)} />
                {s}
              </label>
            ))}
          </div>
          <p className="muted">{t('settings.keys.scopesHint')}</p>
          {createErr && <p className="error" role="alert">{createErr}</p>}
        </div>
      )}
    </div>
  );
}

function WebhooksPanel({ canMutate }: { canMutate: boolean }) {
  const { t } = useI18n();
  const [endpoints, setEndpoints] = useState<WebhookEndpointRecord[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');
  const [newSecret, setNewSecret] = useState('');
  const [copied, setCopied] = useState(false);
  const [registerErr, setRegisterErr] = useState('');

  const load = useCallback(() => {
    setBusy(true);
    api<WebhookEndpointRecord[]>('/webhooks')
      .then((rows) => {
        setEndpoints(rows);
        setError('');
      })
      .catch((e: unknown) => setError(errText(e, t('settings.webhooks.loadError'))))
      .finally(() => setBusy(false));
  }, [t]);

  // oxlint-disable-next-line react/set-state-in-effect -- fetch on mount
  useEffect(() => {
    load();
  }, [load]);

  const register = async () => {
    setRegisterErr('');
    setNewSecret('');
    setCopied(false);
    try {
      const res = await api<WebhookEndpointRecord & { secret: string }>('/webhooks', 'POST', { url });
      setNewSecret(res.secret);
      setUrl('');
      load();
    } catch (e) {
      setRegisterErr(errText(e, t('settings.webhooks.registerFailed')));
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // Clipboard unavailable — value is still visible to copy manually.
    }
  };

  const deactivate = async (id: string) => {
    setError('');
    try {
      await api('/webhooks/' + id, 'DELETE');
      load();
    } catch (e) {
      setError(errText(e, t('settings.webhooks.deactivateFailed')));
    }
  };

  return (
    <div>
      {!canMutate && <ReadOnlyBanner />}
      {error && <p className="error" role="alert">{error}</p>}
      {newSecret && (
        <div className="notice warn" role="status" style={{ marginBottom: 12 }}>
          <span className="small">
            <b>{t('settings.webhooks.secretWarning')}</b>
            <br />
            <code>{newSecret}</code>{' '}
            <button className="btn small" onClick={() => void copy(newSecret)}>
              {copied ? t('settings.webhooks.copied') : t('settings.webhooks.copy')}
            </button>
          </span>
        </div>
      )}
      {busy && <p className="muted">{t('common.loading')}</p>}
      <table>
        <thead>
          <tr>
            <th>{t('settings.webhooks.colUrl')}</th>
            <th>{t('settings.webhooks.colStatus')}</th>
            <th>{t('settings.webhooks.colCreated')}</th>
            {canMutate && <th>{t('common.actions')}</th>}
          </tr>
        </thead>
        <tbody>
          {endpoints.map((ep) => (
            <tr key={ep.id}>
              <td><Ltr>{ep.url}</Ltr></td>
              <td>{ep.active ? t('settings.webhooks.statusActive') : t('settings.webhooks.statusInactive')}</td>
              <td><Ltr>{formatPktDateTime(ep.createdAt)}</Ltr></td>
              {canMutate && (
                <td>
                  <button className="btn small" disabled={!ep.active} onClick={() => void deactivate(ep.id)}>
                    {t('settings.webhooks.deactivate')}
                  </button>
                </td>
              )}
            </tr>
          ))}
          {endpoints.length === 0 && !busy && (
            <tr><td colSpan={canMutate ? 4 : 3} className="muted">{t('settings.webhooks.noEndpoints')}</td></tr>
          )}
        </tbody>
      </table>
      {canMutate && (
        <div className="card" style={{ marginTop: 12 }}>
          <h3>{t('settings.webhooks.registerTitle')}</h3>
          <div className="row">
            <input
              placeholder={t('settings.webhooks.urlPlaceholder')}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <button className="btn" disabled={busy || url.trim() === ''} onClick={() => void register()}>
              {t('settings.webhooks.register')}
            </button>
          </div>
          {registerErr && <p className="error" role="alert">{registerErr}</p>}
        </div>
      )}
    </div>
  );
}

export default function SettingsScreen({ canMutate }: { canMutate: boolean }) {
  const { t } = useI18n();
  const [page, setPage] = useState<SettingsPage>('staff');

  return (
    <div>
      <h2>{t('settings.title')}</h2>
      <div className="row" role="group" aria-label={t('settings.title')} style={{ marginBottom: 12 }}>
        {(
          [
            ['staff', 'settings.tabStaff'],
            ['keys', 'settings.tabApiKeys'],
            ['webhooks', 'settings.tabWebhooks']
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="btn small"
            aria-pressed={page === key}
            style={{ fontWeight: page === key ? 700 : undefined }}
            onClick={() => setPage(key)}
          >
            {t(label)}
          </button>
        ))}
      </div>
      {page === 'staff' && <StaffPanel canMutate={canMutate} />}
      {page === 'keys' && <ApiKeysPanel canMutate={canMutate} />}
      {page === 'webhooks' && <WebhooksPanel canMutate={canMutate} />}
    </div>
  );
}
