import { useEffect, useState } from 'react';
import { api, formatPaisa } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';

interface Kpis {
  sales_paisa: number;
  orders: number;
  avg_order_paisa: number;
  refunds_paisa: number;
  low_stock_count: number;
  low_stock_items: { sku: string; stock: number; threshold: number; product_name: string }[];
  payment_mix: Record<string, number>;
}

interface TrendPoint {
  date: string;
  sales_paisa: number;
  orders: number;
}

export default function TodayScreen() {
  const { t } = useI18n();
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([api<Kpis>('/dashboard/kpis'), api<TrendPoint[]>('/reports/sales/trend?days=14')])
      .then(([k, t]) => {
        setKpis(k);
        setTrend(t);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  if (error) return <p className="error">{error}</p>;
  if (!kpis)
    return (
      <div>
        <h2>{t('today.title')}</h2>
        <div className="grid">
          {Array.from({ length: 5 }).map((_, i) => (
            <div className="card" key={i}>
              <div className="sk" style={{ height: 13, width: '55%' }} />
              <div className="sk kpi-skel" />
            </div>
          ))}
        </div>
      </div>
    );

  const cards = [
    { label: t('today.salesToday'), value: formatPaisa(kpis.sales_paisa) },
    { label: t('today.orders'), value: String(kpis.orders) },
    { label: t('today.avgOrder'), value: formatPaisa(kpis.avg_order_paisa) },
    { label: t('today.lowStockItems'), value: String(kpis.low_stock_count), warn: kpis.low_stock_count > 0 },
    { label: t('today.refunds'), value: formatPaisa(kpis.refunds_paisa) }
  ];

  return (
    <div>
      <h2>{t('today.title')}</h2>
      <div className="grid">
        {cards.map((c) => (
          <div className="card" key={c.label}>
            <span className="muted">{c.label}</span>
            <span className={'kpi' + (c.warn ? ' warn' : '')}><Ltr>{c.value}</Ltr></span>
          </div>
        ))}
      </div>
      <h3>{t('today.lowStock')}</h3>
      {kpis.low_stock_items.length === 0 && <p className="muted">{t('today.allStockedUp')}</p>}
      {kpis.low_stock_items.map((i) => (
        <div className="line" key={i.sku}>
          <span>
            <strong>{i.product_name}</strong> · {i.sku}
          </span>
          <span className={'kpi warn'}>
            {t('today.stockLeft', { stock: String(i.stock), threshold: String(i.threshold) })}
          </span>
        </div>
      ))}
      <h3>{t('today.paymentMix')}</h3>
      {Object.entries(kpis.payment_mix).map(([method, paisa]) => (
        <div className="line" key={method}>
          <span>{method}</span>
          <strong><Ltr>{formatPaisa(paisa)}</Ltr></strong>
        </div>
      ))}
      {trend.length > 0 && (
        <>
          <h3>{t('today.salesTrend', { days: String(trend.length) })}</h3>
          <div className="bars">
            {trend.map((p) => {
              const max = Math.max(...trend.map((x) => x.sales_paisa), 1);
              const h = Math.max(4, Math.round((p.sales_paisa / max) * 120));
              return (
                <div className="bar-col" key={p.date}>
                  <div
                    className="bar"
                    style={{ height: h }}
                    title={t('today.barTitle', { date: p.date, sales: formatPaisa(p.sales_paisa), orders: String(p.orders) })}
                  />
                  <span className="bar-label">{p.date.slice(5).replace('-', '/')}</span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
