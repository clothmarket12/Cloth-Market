import { useCallback, useEffect, useState } from 'react';
import CodSummary from '../components/CodSummary';
import ConfirmDialog from '../components/ConfirmDialog';
import ReadOnlyBanner from '../components/ReadOnlyBanner';
import { api, formatPaisa } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { toHundredths } from '../lib/decimal';
import { useI18n } from '../lib/i18n';
import { getSessionRole } from '../lib/role';
import { useRequest } from '../lib/useRequest';

interface Zone {
  id: string;
  city: string;
  areas: string[];
  chargePaisa: number;
  freeAbovePaisa?: number;
  deliveryDays: number;
  active?: boolean;
}

export default function ShippingScreen() {
  const { t } = useI18n();
  // cs-06: shipping-zone writes are OwnerGuard on the server.
  const { isOwner, canMutate } = getSessionRole();
  const [zones, setZones] = useState<Zone[]>([]);
  const [zonesVersion, setZonesVersion] = useState(0);
  // dash-11: shared loading/error state (the banner clears on the next run).
  const { loading, error, run, reportError } = useRequest<Zone[]>();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [city, setCity] = useState('');
  const [areas, setAreas] = useState('');
  const [charge, setCharge] = useState('');
  const [freeAbove, setFreeAbove] = useState('');
  const [days, setDays] = useState('3');
  // dash-14: destructive deletes are gated behind a confirmation dialog; the
  // busy flag blocks double-click double-DELETEs while the request is in flight.
  const [deleteTarget, setDeleteTarget] = useState<Zone | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const refresh = useCallback(() => {
    run(() => api<Zone[]>('/shipping/zones')).then((r) => {
      if (r) setZones(r);
    });
  }, [run]);

  useEffect(() => refresh(), [refresh]);

  const resetForm = () => {
    setEditingId(null);
    setCity('');
    setAreas('');
    setCharge('');
    setFreeAbove('');
    setDays('3');
  };

  const startEdit = (z: Zone) => {
    setEditingId(z.id);
    setCity(z.city);
    setAreas(z.areas.join(', '));
    setCharge(String(z.chargePaisa / 100));
    setFreeAbove(z.freeAbovePaisa !== undefined && z.freeAbovePaisa !== null ? String(z.freeAbovePaisa / 100) : '');
    setDays(String(z.deliveryDays));
  };

  const addZone = async () => {
    try {
      // AUD-C3-025: parse the typed rupee text straight to paisa (no float
      // multiply), so e.g. '1.005' stores 101 rather than 100.
      const payload = {
        city,
        areas: areas.split(',').map((a) => a.trim()).filter(Boolean),
        charge_paisa: toHundredths(charge),
        free_above_paisa: freeAbove.trim() !== '' ? toHundredths(freeAbove) : null,
        delivery_days: Number(days)
      };
      if (editingId) {
        await api('/shipping/zones/' + editingId, 'PATCH', payload);
      } else {
        await api('/shipping/zones', 'POST', {
          ...payload,
          free_above_paisa: payload.free_above_paisa ?? undefined
        });
      }
      resetForm();
      refresh();
      setZonesVersion((v) => v + 1);
    } catch (e) {
      reportError(e);
    }
  };

  const toggleActive = async (z: Zone) => {
    try {
      await api('/shipping/zones/' + z.id, 'PATCH', { active: !(z.active ?? true) });
      refresh();
      setZonesVersion((v) => v + 1);
    } catch (e) {
      reportError(e);
    }
  };

  const deleteZone = async (id: string) => {
    setDeleteBusy(true);
    try {
      await api('/shipping/zones/' + id, 'DELETE');
      if (editingId === id) resetForm();
      // dash-14 review fix: close the dialog on success AND failure — on
      // failure the page-level role=alert banner (behind the backdrop) is
      // what the user reads next.
      setDeleteTarget(null);
      refresh();
      setZonesVersion((v) => v + 1);
    } catch (e) {
      setDeleteTarget(null);
      reportError(e);
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div>
      <h2>{t('shipping.title')}</h2>
      {isOwner && !canMutate && <ReadOnlyBanner />}
      <CodSummary refreshKey={zonesVersion} />
      {error && (
        <p className="error" role="alert">
          {error.code === 'TIMEOUT'
            ? t('common.requestTimeout')
            : error.code === 'NETWORK'
              ? t('common.networkError')
              : error.message}
        </p>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t('shipping.colCity')}</th><th>{t('shipping.colAreas')}</th><th>{t('shipping.colCharge')}</th><th>{t('shipping.colFreeAbove')}</th><th>{t('shipping.colDays')}</th><th>{t('shipping.colStatus')}</th>
              {canMutate && <th>{t('shipping.colActions')}</th>}
            </tr>
          </thead>
          <tbody>
            {loading && zones.length === 0 && [0, 1, 2, 3, 4].map((i) => (
              <tr key={i}>
                <td colSpan={canMutate ? 7 : 6}>
                  <div className="sk" style={{ height: 18 }} />
                </td>
              </tr>
            ))}
            {!loading && zones.length === 0 && (
              <tr>
                <td colSpan={canMutate ? 7 : 6} className="muted">{t('shipping.noZones')}</td>
              </tr>
            )}
            {zones.map((z) => (
              <tr key={z.id}>
                <td>{z.city}</td>
                <td>{z.areas.join(', ')}</td>
                <td><Ltr>{formatPaisa(z.chargePaisa)}</Ltr></td>
                <td>{z.freeAbovePaisa ? <Ltr>{formatPaisa(z.freeAbovePaisa)}</Ltr> : '—'}</td>
                <td><Ltr>{z.deliveryDays}</Ltr></td>
                <td>
                  <span className={'badge ' + ((z.active ?? true) ? 'ok' : 'warn')}>
                    {(z.active ?? true) ? t('status.active') : t('status.inactive')}
                  </span>
                </td>
                {canMutate && (
                  <td>
                    <button className="btn small" onClick={() => startEdit(z)}>{t('common.edit')}</button>{' '}
                    <button className="btn small" onClick={() => void toggleActive(z)}>
                      {(z.active ?? true) ? t('shipping.deactivate') : t('shipping.activate')}
                    </button>{' '}
                    <button className="btn small warn" onClick={() => setDeleteTarget(z)}>{t('common.delete')}</button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canMutate && (
        <>
          <h3>{editingId ? t('shipping.editZone') : t('shipping.addZone')}</h3>
          <div className="form">
            <label>
              {t('shipping.cityLabel')}
              <input value={city} onChange={(e) => setCity(e.target.value)} placeholder={t('shipping.cityPlaceholder')} />
            </label>
            <label>
              {t('shipping.areasLabel')}
              <input value={areas} onChange={(e) => setAreas(e.target.value)} placeholder={t('shipping.areasPlaceholder')} />
            </label>
            <label>
              {t('shipping.chargeLabel')}
              <input type="number" value={charge} onChange={(e) => setCharge(e.target.value)} placeholder="300" />
            </label>
            <label>
              {t('shipping.freeAboveLabel')}
              <input type="number" value={freeAbove} onChange={(e) => setFreeAbove(e.target.value)} placeholder="5000" />
            </label>
            <label>
              {t('shipping.daysLabel')}
              <input type="number" value={days} onChange={(e) => setDays(e.target.value)} placeholder="2" />
            </label>
            <div className="row">
              <button className="btn" disabled={!city || !charge} onClick={() => void addZone()}>
                {editingId ? t('shipping.updateZone') : t('shipping.saveZone')}
              </button>
              {editingId && (
                <button className="btn ghost" onClick={resetForm}>{t('common.cancel')}</button>
              )}
            </div>
          </div>
        </>
      )}
      {deleteTarget && (
        <ConfirmDialog
          title={t('shipping.deleteZoneTitle')}
          message={t('shipping.deleteZoneBody', { city: deleteTarget.city })}
          confirmLabel={t('shipping.deleteZoneConfirm')}
          busy={deleteBusy}
          onConfirm={() => void deleteZone(deleteTarget.id)}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
