import { useCallback, useEffect, useState } from 'react';
import { api, formatPaisa } from '../lib/api';

interface Zone {
  id: string;
  city: string;
  areas: string[];
  chargePaisa: number;
  freeAbovePaisa?: number;
  deliveryDays: number;
}

export default function ShippingScreen() {
  const [zones, setZones] = useState<Zone[]>([]);
  const [error, setError] = useState('');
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

  const addZone = async () => {
    try {
      await api('/shipping/zones', 'POST', {
        city,
        areas: areas.split(',').map((a) => a.trim()).filter(Boolean),
        charge_paisa: Math.round(Number(charge) * 100),
        free_above_paisa: freeAbove ? Math.round(Number(freeAbove) * 100) : undefined,
        delivery_days: Number(days)
      });
      setCity('');
      setAreas('');
      setCharge('');
      setFreeAbove('');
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
          <tr><th>City</th><th>Areas</th><th>Charge</th><th>Free above</th><th>Days</th></tr>
        </thead>
        <tbody>
          {zones.map((z) => (
            <tr key={z.id}>
              <td>{z.city}</td>
              <td>{z.areas.join(', ')}</td>
              <td>{formatPaisa(z.chargePaisa)}</td>
              <td>{z.freeAbovePaisa ? formatPaisa(z.freeAbovePaisa) : '—'}</td>
              <td>{z.deliveryDays}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>Add / update zone</h3>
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
        <button className="btn" disabled={!city || !charge} onClick={() => void addZone()}>Save zone</button>
      </div>
    </div>
  );
}
