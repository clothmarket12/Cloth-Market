import { useCallback, useEffect, useState } from 'react';
import { api, formatPaisa } from '../lib/api';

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
  const [zones, setZones] = useState<Zone[]>([]);
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [city, setCity] = useState('');
  const [areas, setAreas] = useState('');
  const [charge, setCharge] = useState('');
  const [freeAbove, setFreeAbove] = useState('');
  const [days, setDays] = useState('3');

  const refresh = useCallback(() => {
    api<Zone[]>('/shipping/zones')
      .then(setZones)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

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
    setError('');
    try {
      const payload = {
        city,
        areas: areas.split(',').map((a) => a.trim()).filter(Boolean),
        charge_paisa: Math.round(Number(charge) * 100),
        free_above_paisa: freeAbove ? Math.round(Number(freeAbove) * 100) : null,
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
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const toggleActive = async (z: Zone) => {
    setError('');
    try {
      await api('/shipping/zones/' + z.id, 'PATCH', { active: !(z.active ?? true) });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteZone = async (id: string) => {
    setError('');
    try {
      await api('/shipping/zones/' + id, 'DELETE');
      if (editingId === id) resetForm();
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div>
      <h2>Delivery zones</h2>
      {error && <p className="error">{error}</p>}
      <table>
        <thead>
          <tr><th>City</th><th>Areas</th><th>Charge</th><th>Free above</th><th>Days</th><th>Status</th><th>Actions</th></tr>
        </thead>
        <tbody>
          {zones.map((z) => (
            <tr key={z.id}>
              <td>{z.city}</td>
              <td>{z.areas.join(', ')}</td>
              <td>{formatPaisa(z.chargePaisa)}</td>
              <td>{z.freeAbovePaisa ? formatPaisa(z.freeAbovePaisa) : '—'}</td>
              <td>{z.deliveryDays}</td>
              <td>
                <span className={'badge ' + ((z.active ?? true) ? 'ok' : 'warn')}>
                  {(z.active ?? true) ? 'active' : 'inactive'}
                </span>
              </td>
              <td>
                <button className="btn small" onClick={() => startEdit(z)}>Edit</button>{' '}
                <button className="btn small" onClick={() => void toggleActive(z)}>
                  {(z.active ?? true) ? 'Deactivate' : 'Activate'}
                </button>{' '}
                <button className="btn small warn" onClick={() => void deleteZone(z.id)}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>{editingId ? 'Edit zone' : 'Add zone'}</h3>
      <div className="form">
        <label>
          City
          <input value={city} onChange={(e) => setCity(e.target.value)} placeholder="Karachi" />
        </label>
        <label>
          Areas (comma separated)
          <input value={areas} onChange={(e) => setAreas(e.target.value)} placeholder="Clifton, Saddar" />
        </label>
        <label>
          Delivery charge (Rs)
          <input type="number" value={charge} onChange={(e) => setCharge(e.target.value)} placeholder="300" />
        </label>
        <label>
          Free above (Rs, optional)
          <input type="number" value={freeAbove} onChange={(e) => setFreeAbove(e.target.value)} placeholder="5000" />
        </label>
        <label>
          Delivery days
          <input type="number" value={days} onChange={(e) => setDays(e.target.value)} placeholder="2" />
        </label>
        <div className="row">
          <button className="btn" disabled={!city || !charge} onClick={() => void addZone()}>
            {editingId ? 'Update zone' : 'Save zone'}
          </button>
          {editingId && (
            <button className="btn ghost" onClick={resetForm}>Cancel</button>
          )}
        </div>
      </div>
    </div>
  );
}
