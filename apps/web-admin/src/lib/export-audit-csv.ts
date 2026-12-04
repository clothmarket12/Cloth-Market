import { authenticatedBlobFetch } from './session';

// adm-15 / F-E16: CSV export via authenticated blob download (extracted from
// ShopsTab to keep that file inside its 400-line budget — ARCH-008). The
// export honours the currently applied audit filters via buildAuditPath.
export async function exportAuditCsv(opts: {
  buildAuditPath: (cursor?: string | null, format?: 'json' | 'csv') => string;
  setCsvBusy: (value: boolean) => void;
  setError: (message: string) => void;
}): Promise<void> {
  opts.setCsvBusy(true);
  opts.setError('');
  try {
    const res = await authenticatedBlobFetch(opts.buildAuditPath(null, 'csv'));
    if (!res.ok) {
      let detail = 'HTTP ' + res.status;
      try {
        const j = (await res.json()) as { message?: string };
        if (j.message) detail = j.message;
      } catch {
        /* non-JSON error body */
      }
      throw new Error(detail);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'audit-log.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    opts.setError(e instanceof Error ? e.message : String(e));
  } finally {
    opts.setCsvBusy(false);
  }
}
