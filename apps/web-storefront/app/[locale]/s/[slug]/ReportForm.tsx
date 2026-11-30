'use client';

import Notice from '@/app/components/Notice';
import { useState } from 'react';
import { createContentReport, CustomerAuthError } from '@/lib/api';
import { useI18n } from '@/lib/i18n';

// E14 (CM-077): collapsible content-report form for shop-level and
// per-product targets. Anonymous reporting is allowed by the API; the BFF
// (POST /account/reports) attaches the httpOnly cookie session when present,
// so a signed-in customer's report links to their account.
export default function ReportForm(props: {
  targetType: 'shop' | 'product';
  targetId: string;
  targetLabel: string;
  triggerLabel: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      try {
        await createContentReport({
          target_type: props.targetType,
          target_id: props.targetId,
          reason: reason.trim()
        });
      } catch (err) {
        // AUD-C1-017: a stale cookie session is rejected (401) by the API
        // rather than silently downgraded — retry once anonymously through
        // the BFF so the report still lands (anonymous reports are allowed).
        if (err instanceof CustomerAuthError) {
          await createContentReport({
            target_type: props.targetType,
            target_id: props.targetId,
            reason: reason.trim(),
            anonymous: true
          });
        } else {
          throw err;
        }
      }
      setSubmitted(true);
      setOpen(false);
      setReason('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (submitted) {
    return (
      <Notice kind="ok" role="status" style={{ padding: '8px 10px' }}>
        <span style={{ fontSize: 12 }}>{t('shop.reportThanks')}</span>
      </Notice>
    );
  }
  if (!open) {
    return (
      <button
        type="button"
        className="btn ghost small"
        onClick={() => {
          setOpen(true);
          setError('');
        }}
      >
        {props.triggerLabel}
      </button>
    );
  }
  return (
    <div className="return-form" style={{ width: '100%' }}>
      <label>
        {t('shop.reportReason', { target: props.targetLabel })}
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t('shop.reportReasonPh')}
          maxLength={1000}
        />
      </label>
      {error && (
        <Notice kind="err" role="alert" style={{ marginTop: 8 }}>
          {error}
        </Notice>
      )}
      <div className="row">
        <button type="button" className="btn small" disabled={busy || !reason.trim()} onClick={() => void submit()}>
          {busy ? t('track.submitting') : t('track.submit')}
        </button>
        <button type="button" className="btn ghost small" onClick={() => setOpen(false)}>
          {t('track.cancel')}
        </button>
      </div>
    </div>
  );
}
