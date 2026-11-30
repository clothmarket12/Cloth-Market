import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { PlatformSetting } from '../types';

// Settings tab (ARCH-008): typed platform settings (adm-19) + the legacy
// read-only table + the advanced raw-KV editor behind a disclosure.
export default function SettingsTab(props: {
  setError: (message: string) => void;
  askConfirm: (message: string) => Promise<boolean>;
  registerReload: (fn: () => void | Promise<void>) => () => void;
}) {
  const { setError, askConfirm, registerReload } = props;
  const [settings, setSettings] = useState<PlatformSetting[] | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingKey, setSettingKey] = useState('');
  const [settingValue, setSettingValue] = useState('');
  const [settingSaving, setSettingSaving] = useState(false);
  // adm-19: draft values for the typed integer/string controls.
  const [settingDrafts, setSettingDrafts] = useState<Record<string, string>>({});
  const [settingBusyKey, setSettingBusyKey] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      setSettings((await api('/admin/platform/settings')) as PlatformSetting[]);
      setError('');
    } catch (e) {
      setSettings(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSettingsLoading(false);
    }
  }, [setError]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on tab mount
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => registerReload(loadSettings), [registerReload, loadSettings]);

  const saveSetting = async () => {
    const key = settingKey.trim();
    if (!key) {
      setError('Setting key is required.');
      return;
    }
    if (!settingValue) {
      setError('Setting value is required.');
      return;
    }
    setSettingSaving(true);
    try {
      await api('/admin/platform/settings', 'PATCH', { key, value: settingValue });
      setSettingValue('');
      setError('');
      await loadSettings();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSettingSaving(false);
    }
  };

  // adm-19: typed control save (boolean toggle / integer or string input).
  const saveTypedSetting = async (key: string, value: string) => {
    setSettingBusyKey(key);
    try {
      await api('/admin/platform/settings', 'PATCH', { key, value });
      setSettingDrafts((d) => ({ ...d, [key]: '' }));
      setError('');
      await loadSettings();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSettingBusyKey(null);
    }
  };

  // adm-12: explicit settings clear — an empty value stays DISTINCT from an
  // unset key, so a confirmation names the consequence before the PATCH.
  const clearSetting = async (s: PlatformSetting) => {
    if (!(await askConfirm('Clear setting "' + s.key + '"? Consumers may read an empty value as unset.'))) return;
    try {
      await api('/admin/platform/settings', 'PATCH', { key: s.key, value: '' });
      setError('');
      await loadSettings();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
    {/* adm-19: typed controls rendered from the platform-settings schema. */}
    <div className="card" style={{ marginBottom: 16 }}>
      <h3>Platform settings</h3>
      <p className="small" style={{ margin: '0 0 10px' }}>
        Secrets (API keys, tokens) are rejected here — use environment variables or a secret manager.
      </p>
      {settingsLoading && <p className="muted" role="status">Loading…</p>}
      {!settingsLoading && settings && settings.filter((s) => s.source !== 'legacy').length === 0 && (
        <p className="muted">No platform settings configured yet.</p>
      )}
      {!settingsLoading && settings && settings.filter((s) => s.source !== 'legacy').length > 0 && (
      <div className="tablewrap">
      <table>
        <thead>
          <tr>
            <th>Setting</th>
            <th>Value</th>
            <th>Status</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {settings.filter((s) => s.source !== 'legacy').map((s) => {
            const busy = settingBusyKey === s.key;
            const draft = settingDrafts[s.key] ?? '';
            // AUD-C1-036: the server treats value:'' as a deliberate clear, so
            // an untouched (empty) draft must never be submittable — clearing
            // stays behind the confirmed Reset flow. A draft equal to the live
            // value is a no-op, so it stays disabled as well.
            const saveDisabled = busy || draft.trim() === '' || draft === (s.value ?? '');
            return (
              <tr key={s.key}>
                <td>
                  <code>{s.key}</code>
                  {s.doc && <div className="small muted">{s.doc}</div>}
                </td>
                <td className="small">
                  {s.reserved ? (
                    <span className="muted">Reserved — not yet wired</span>
                  ) : s.type === 'boolean' ? (
                    <button
                      className="btn small"
                      aria-label={'Toggle ' + s.key}
                      aria-pressed={s.value === 'true'}
                      disabled={busy}
                      onClick={() => void saveTypedSetting(s.key, s.value === 'true' ? 'false' : 'true')}
                    >
                      {busy ? 'Saving…' : s.value === 'true' ? 'On' : 'Off'}
                    </button>
                  ) : s.type === 'integer' ? (
                    <input
                      aria-label={'Value for ' + s.key}
                      type="number"
                      value={draft}
                      placeholder={s.value ?? ''}
                      onChange={(e) => setSettingDrafts((d) => ({ ...d, [s.key]: e.target.value }))}
                    />
                  ) : (
                    <input
                      aria-label={'Value for ' + s.key}
                      type="password"
                      value={draft}
                      placeholder="Paste a new value"
                      onChange={(e) => setSettingDrafts((d) => ({ ...d, [s.key]: e.target.value }))}
                    />
                  )}
                </td>
                <td><span className={'badge ' + (s.set ? 'ok' : 'warn')}>{s.set ? 'set' : 'default'}</span></td>
                <td>
                  {!s.reserved && s.type !== 'boolean' && (
                    <>
                      <button
                        className="btn small"
                        aria-label={'Save ' + s.key}
                        disabled={saveDisabled}
                        title={draft.trim() === '' ? 'Enter a value, or use Reset to clear this setting.' : undefined}
                        onClick={() => void saveTypedSetting(s.key, draft)}
                      >
                        {busy ? 'Saving…' : 'Save'}
                      </button>{' '}
                    </>
                  )}
                  {!s.reserved && (
                    <button className="btn small ghost" disabled={busy} onClick={() => void clearSetting(s)}>Reset</button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      )}
    </div>
    {settings && settings.some((s) => s.source === 'legacy') && (
    <div className="card" style={{ marginBottom: 16 }}>
      <h3>Legacy settings (read-only)</h3>
      <p className="small muted">Keys stored before the typed schema existed; rejected on write — migrate them to a wired key or remove them.</p>
      <div className="tablewrap">
      <table>
        <thead><tr><th>Key</th><th>Value (masked)</th><th>Status</th></tr></thead>
        <tbody>
          {settings.filter((s) => s.source === 'legacy').map((s) => (
            <tr key={s.key}>
              <td><code>{s.key}</code></td>
              <td className="small">{s.preview}</td>
              <td><span className="badge warn">legacy</span></td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
    )}
    {/* adm-19: the raw KV editor stays available for operators behind a disclosure. */}
    <details className="card">
      <summary><b>Advanced (raw KV)</b></summary>
      <div className="search-row" style={{ marginTop: 8 }}>
        <input aria-label="Setting key" placeholder="Setting key" value={settingKey} onChange={(e) => setSettingKey(e.target.value)} />
        <input aria-label="Setting value" placeholder="Value" value={settingValue} onChange={(e) => setSettingValue(e.target.value)} />
        <button
          className="btn small"
          disabled={settingSaving || !settingKey.trim() || !settingValue}
          onClick={() => void saveSetting()}
        >
          {settingSaving ? 'Saving…' : 'Save'}
        </button>
      </div>
      <p className="small" style={{ margin: '10px 0 0' }}>
        Only wired keys are accepted; secret-shaped keys return SETTING_IS_SECRET.
      </p>
    </details>
    </>
  );
}
