import { type ChangeEvent, useCallback, useEffect, useRef, useState } from 'react';
import { API, api, formatPaisa, getActiveTenantId, getAuthHeaders } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';

interface Variant {
  id: string;
  sku: string;
  size?: string;
  color?: string;
  pricePaisa: number;
  stock: number;
  lowStockThreshold: number;
}

interface Product {
  id: string;
  name: string;
  brand?: string;
  categoryId?: string;
  taxClass: string;
  status: string;
  variants: Variant[];
}

interface Category {
  id: string;
  name: string;
  slug: string;
  sortOrder: number;
}

interface VariantDraft {
  sku: string;
  size: string;
  color: string;
  price: string;
  stock: string;
  threshold: string;
}

const emptyVariant = (): VariantDraft => ({ sku: '', size: '', color: '', price: '', stock: '0', threshold: '0' });

/** Backend contract: POST /labels/batch accepts at most 50 codes. */
const BATCH_LABEL_LIMIT = 50;

export default function CatalogScreen() {
  const { t } = useI18n();
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [newCatName, setNewCatName] = useState('');
  const [newCatSlug, setNewCatSlug] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // E5 label printing: per-variant single-label dialog + batch selection.
  const [selectedCodes, setSelectedCodes] = useState<string[]>([]);
  const [labelDialog, setLabelDialog] = useState<{ code: string; sku: string } | null>(null);
  const [labelCount, setLabelCount] = useState(1);
  const [labelPreviewFailed, setLabelPreviewFailed] = useState(false);
  const [labelPreviewUrl, setLabelPreviewUrl] = useState('');
  const [labelBusy, setLabelBusy] = useState(false);
  const labelDialogRef = useRef<HTMLDivElement>(null);
  const labelTriggerRef = useRef<HTMLButtonElement | null>(null);

  const [name, setName] = useState('');
  const [brand, setBrand] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [images, setImages] = useState('');
  const [taxClass, setTaxClass] = useState('std');
  const [status, setStatus] = useState('draft');
  const [variants, setVariants] = useState<VariantDraft[]>([emptyVariant()]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (search) qs.set('search', search);
      if (statusFilter) qs.set('status', statusFilter);
      qs.set('page_size', '100');
      const [res, cats] = await Promise.all([
        api<{ data: Product[] }>('/products?' + qs.toString()),
        api<Category[]>('/categories').catch(() => [] as Category[])
      ]);
      setProducts(res.data);
      setCategories(cats);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [search, statusFilter]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on mount
    void load();
  }, [load]);

  const adjust = async (productId: string, variantId: string, sku: string, delta: number) => {
    setError('');
    try {
      let elevationToken = '';
      for (let attempt = 0; ; attempt += 1) {
        try {
          await api(
            '/products/' + productId + '/variants/' + variantId + '/stock/adjust',
            'POST',
            {
              delta,
              reason: 'count_adjustment',
              note: 'dashboard quick adjust',
              allow_negative: Boolean(elevationToken)
            },
            elevationToken ? { 'X-Elevation-Token': elevationToken } : {}
          );
          break;
        } catch (e) {
          const err = e as { code?: string };
          if ((err.code !== 'PIN_REQUIRED' && err.code !== 'STOCK_INSUFFICIENT') || attempt >= 2) throw e;
          const phone = window.prompt(t('catalog.managerPhoneNegative'), '03007778888');
          if (!phone) throw e;
          const pin = window.prompt(t('common.managerPinPrompt'), '');
          if (!pin) throw e;
          const v = await api<{ elevation_token: string }>('/auth/pin/verify', 'POST', {
            phone,
            pin,
            purpose: 'pos_sensitive',
            tenant_id: getActiveTenantId()
          });
          elevationToken = v.elevation_token;
        }
      }
      setNotice(t('catalog.stockAdjusted', { sku, delta: String(delta) }));
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const uploadImage = async (file: File) => {
    setBusy(true);
    setError('');
    try {
      // Keep auth headers but drop Content-Type so the browser sets the
      // multipart/form-data boundary itself. Tenant comes from the JWT, not a
      // dev header (dash-01).
      const headers = getAuthHeaders();
      delete headers['Content-Type'];
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(API + '/catalog/media/upload', {
        method: 'POST',
        headers,
        body: form
      });
      let json: unknown = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (!res.ok) {
        let message = t('catalog.uploadFailed', { status: String(res.status) });
        let code: string | undefined;
        if (json !== null && typeof json === 'object') {
          const body = json as { message?: unknown; code?: unknown };
          if (typeof body.message === 'string') message = body.message;
          if (typeof body.code === 'string') code = body.code;
        }
        const err = new Error(message) as Error & { code?: string; status?: number };
        err.status = res.status;
        err.code = code;
        throw err;
      }
      const url =
        json !== null && typeof json === 'object' && typeof (json as { url?: unknown }).url === 'string'
          ? (json as { url: string }).url
          : '';
      if (!url) throw new Error(t('catalog.uploadNoUrl'));
      setImages((prev) =>
        [...prev.split(',').map((s) => s.trim()).filter(Boolean), url].filter(Boolean).join(', ')
      );
      setNotice(t('catalog.imageUploaded'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onFileSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void uploadImage(file);
  };

  const create = async () => {
    setBusy(true);
    setError('');
    try {
      const rows = variants
        .filter((v) => v.sku.trim() !== '')
        .map((v) => ({
          sku: v.sku.trim(),
          size: v.size.trim() || undefined,
          color: v.color.trim() || undefined,
          pricePaisa: Math.round(Number(v.price) * 100),
          stock: Number(v.stock) || 0,
          lowStockThreshold: Number(v.threshold) || 0
        }));
      await api('/products', 'POST', {
        name: name.trim(),
        brand: brand.trim() || undefined,
        categoryId: categoryId || undefined,
        images: images
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        taxClass,
        status,
        variants: rows
      });
      setName('');
      setBrand('');
      setCategoryId('');
      setImages('');
      setVariants([emptyVariant()]);
      setNotice(t('catalog.productCreated'));
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const createCategory = async () => {
    if (!newCatName.trim()) return;
    setError('');
    try {
      const slug = (newCatSlug.trim() || newCatName.trim()).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
      await api('/categories', 'POST', { name: newCatName.trim(), slug });
      setNewCatName('');
      setNewCatSlug('');
      setNotice(t('catalog.categoryCreated'));
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteCategory = async (id: string) => {
    setError('');
    try {
      await api('/categories/' + id, 'DELETE');
      setNotice(t('catalog.categoryRemoved'));
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const updateProductStatus = async (id: string, nextStatus: string) => {
    setError('');
    try {
      await api('/products/' + id, 'PATCH', { status: nextStatus });
      setNotice(t('catalog.statusUpdated', { status: nextStatus }));
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  /* ---------- E5 label printing ---------- */

  const openLabelDialog = (variant: Variant, trigger: HTMLButtonElement) => {
    labelTriggerRef.current = trigger;
    setError('');
    setLabelDialog({ code: variant.sku, sku: variant.sku });
    setLabelCount(1);
    setLabelPreviewFailed(false);
    setLabelPreviewUrl('');
    void loadLabelPreview(variant.sku, 1);
  };

  const closeLabelDialog = () => {
    setLabelDialog(null);
    setLabelPreviewFailed(false);
    setLabelPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return '';
    });
    labelTriggerRef.current?.focus();
  };

  // Cycle-3 a11y: Escape closes and Tab is trapped inside the label dialog.
  useEffect(() => {
    if (!labelDialog) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeLabelDialog();
        return;
      }
      if (event.key === 'Tab' && labelDialogRef.current) {
        const focusables = labelDialogRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !labelDialogRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !labelDialogRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    labelDialogRef.current?.focus();
    return () => document.removeEventListener('keydown', onKeyDown);
    // closeLabelDialog is stable enough for this effect (state setters only).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labelDialog]);

  const changeLabelCount = (delta: number) => {
    const next = Math.min(10, Math.max(1, labelCount + delta));
    setLabelCount(next);
    setLabelPreviewFailed(false);
    if (labelDialog) void loadLabelPreview(labelDialog.code, next);
  };

  // Fetch the SVG preview as an authenticated blob — an <img src> cannot
  // attach dev/JWT headers, so the raw URL would fail tenant auth.
  const loadLabelPreview = useCallback(
    async (code: string, count: number) => {
      // Callers (openLabelDialog / changeLabelCount) reset the failed flag.
      try {
        const res = await fetch(API + '/labels/' + encodeURIComponent(code) + '?format=svg&count=' + count, {
          headers: getAuthHeaders()
        });
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        setLabelPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
      } catch {
        setLabelPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return '';
        });
        setLabelPreviewFailed(true);
      }
    },
    []
  );

  // Authenticated single-label PDF download (blob → object URL → anchor).
  const downloadSinglePdf = async () => {
    if (!labelDialog) return;
    setLabelBusy(true);
    setError('');
    try {
      const res = await fetch(
        API + '/labels/' + encodeURIComponent(labelDialog.code) + '?format=pdf&count=' + labelCount,
        { headers: getAuthHeaders() }
      );
      if (!res.ok) {
        let detail = String(res.status);
        try {
          const json = (await res.json()) as { message?: unknown };
          if (typeof json.message === 'string') detail = json.message;
        } catch {
          // non-JSON error body
        }
        throw new Error(t('labels.printError', { error: detail }));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'label-' + labelDialog.code.replace(/[^\w.-]/g, '_') + '.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLabelBusy(false);
    }
  };

  const toggleLabelSelection = (sku: string, checked: boolean) => {
    if (checked && !selectedCodes.includes(sku) && selectedCodes.length >= BATCH_LABEL_LIMIT) {
      setNotice(t('labels.batchLimitNotice'));
      return;
    }
    setSelectedCodes((prev) =>
      checked ? (prev.includes(sku) ? prev : [...prev, sku]) : prev.filter((s) => s !== sku)
    );
  };

  const printSelected = async () => {
    if (selectedCodes.length === 0) {
      setNotice(t('labels.emptySelection'));
      return;
    }
    setError('');
    setLabelBusy(true);
    try {
      const codes = [...new Set(selectedCodes)];
      const res = await fetch(API + '/labels/batch', {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ codes, format: 'pdf' })
      });
      if (!res.ok) {
        // problem+json body — surface the server's message when readable.
        let detail = String(res.status);
        try {
          const json = (await res.json()) as { message?: unknown };
          if (typeof json.message === 'string') detail = json.message;
        } catch {
          // non-JSON error body
        }
        throw new Error(t('labels.printError', { error: detail }));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'labels.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(t('labels.batchDone', { n: codes.length }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLabelBusy(false);
    }
  };

  // Escape closes the dialog and returns focus to the trigger button.
  useEffect(() => {
    if (!labelDialog) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setLabelDialog(null);
        setLabelPreviewFailed(false);
        labelTriggerRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    labelDialogRef.current?.focus();
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [labelDialog]);

  const totalStock = (p: Product) => p.variants.reduce((s, v) => s + v.stock, 0);
  const lowStock = (p: Product) => p.variants.filter((v) => v.lowStockThreshold > 0 && v.stock <= v.lowStockThreshold).length;
  const imageUrls = images.split(',').map((s) => s.trim()).filter(Boolean);

  return (
    <div>
      <h2>{t('catalog.title')}</h2>
      <div className="search-row">
        <input placeholder={t('catalog.searchPlaceholder')} value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void load()} />
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">{t('common.allStatuses')}</option>
          <option value="draft">{t('status.draft')}</option>
          <option value="active">{t('status.active')}</option>
          <option value="archived">{t('status.archived')}</option>
        </select>
        <button className="btn" disabled={busy} onClick={() => void load()}>{t('common.search')}</button>
      </div>
      {error && <p className="error">{error}</p>}
      {notice && <p className="ok">{notice}</p>}

      <h3>{t('catalog.categories')} <Ltr>({categories.length})</Ltr></h3>
      <div className="search-row" style={{ marginBottom: 10 }}>
        <input placeholder={t('catalog.categoryNamePlaceholder')} value={newCatName} onChange={(e) => setNewCatName(e.target.value)} />
        <input placeholder={t('catalog.slugOptional')} value={newCatSlug} onChange={(e) => setNewCatSlug(e.target.value)} />
        <button className="btn small" disabled={!newCatName.trim()} onClick={() => void createCategory()}>{t('catalog.addCategory')}</button>
      </div>
      {categories.length > 0 && (
        <div className="chips" style={{ marginBottom: 16 }}>
          {categories.map((c) => (
            <span key={c.id} className="badge info" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {c.name}
              <button className="btn small" style={{ padding: '0 4px' }} aria-label={t('catalog.removeCategory')} onClick={() => void deleteCategory(c.id)}>✕</button>
            </span>
          ))}
        </div>
      )}

      <h3>{t('catalog.createProduct')}</h3>
      <div className="form">
        <label>
          {t('catalog.name')}
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('catalog.placeholderKameez')} />
        </label>
        <label>
          {t('catalog.brand')}
          <input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder={t('catalog.placeholderBrand')} />
        </label>
        <label>
          {t('catalog.category')}
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">{t('catalog.noCategory')}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
        <label>
          {t('catalog.imageUrls')}
          <input
            value={images}
            onChange={(e) => setImages(e.target.value)}
            placeholder={t('catalog.imageUrlPlaceholder')}
          />
        </label>
        <div className="row2">
          <button className="btn small" type="button" disabled={busy} onClick={() => fileInputRef.current?.click()}>
            {t('catalog.uploadImage')}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            hidden
            aria-hidden="true"
            tabIndex={-1}
            onChange={onFileSelected}
          />
          <span className="muted">{t('catalog.imageFormats')}</span>
        </div>
        {imageUrls.length > 0 && (
          <div className="row2" style={{ flexWrap: 'wrap' }}>
            {imageUrls.map((url) => (
              <img
                key={url}
                src={url}
                alt=""
                width={48}
                height={48}
                style={{ objectFit: 'cover', borderRadius: 6, border: '1px solid var(--line)' }}
              />
            ))}
          </div>
        )}
        <label>
          {t('catalog.taxClass')}
          <select value={taxClass} onChange={(e) => setTaxClass(e.target.value)}>
            <option value="zero">{t('catalog.taxZero')}</option>
            <option value="textile">{t('catalog.taxTextile')}</option>
            <option value="std">{t('catalog.taxStd')}</option>
          </select>
        </label>
        <label>
          {t('catalog.status')}
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="draft">{t('status.draft')}</option>
            <option value="active">{t('status.active')}</option>
            <option value="archived">{t('status.archived')}</option>
          </select>
        </label>
      </div>
      <h4>{t('catalog.variants')}</h4>
      {variants.map((v, i) => (
        <div className="row2" key={i}>
          <input placeholder={t('catalog.sku')} value={v.sku} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, sku: e.target.value } : x)))} />
          <input placeholder={t('catalog.size')} value={v.size} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, size: e.target.value } : x)))} />
          <input placeholder={t('catalog.color')} value={v.color} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, color: e.target.value } : x)))} />
          <input type="number" placeholder={t('catalog.priceRs')} value={v.price} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} />
          <input type="number" placeholder={t('catalog.stock')} value={v.stock} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, stock: e.target.value } : x)))} />
          <input type="number" placeholder={t('catalog.lowStockAt')} value={v.threshold} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, threshold: e.target.value } : x)))} />
          <button className="btn small" aria-label={t('catalog.removeVariant')} disabled={variants.length === 1} onClick={() => setVariants(variants.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className="btn small" onClick={() => setVariants([...variants, emptyVariant()])}>{t('catalog.addVariant')}</button>
      <button className="btn" disabled={busy || name.trim() === '' || variants.every((v) => v.sku.trim() === '')} onClick={() => void create()}>
        {t('catalog.saveProduct')}
      </button>

      <h3>{t('catalog.products')} <Ltr>({products.length})</Ltr></h3>
      <div className="batch-row">
        <button
          className="btn small"
          disabled={selectedCodes.length === 0 || labelBusy}
          onClick={() => void printSelected()}
        >
          {t('labels.printSelected', { n: selectedCodes.length })}
        </button>
        {selectedCodes.length >= BATCH_LABEL_LIMIT && <span className="muted">{t('labels.batchLimitNotice')}</span>}
      </div>
      <table>
        <thead>
          <tr>
            <th>{t('catalog.colName')}</th>
            <th>{t('catalog.colBrand')}</th>
            <th>{t('catalog.colStatus')}</th>
            <th>{t('catalog.colStock')}</th>
            <th>{t('catalog.colLowStock')}</th>
            <th>{t('catalog.colVariants')}</th>
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <tr key={p.id}>
              <td>{p.name}</td>
              <td>{p.brand ?? '—'}</td>
              <td>
                <select value={p.status} onChange={(e) => void updateProductStatus(p.id, e.target.value)}>
                  <option value="draft">{t('status.draft')}</option>
                  <option value="active">{t('status.active')}</option>
                  <option value="archived">{t('status.archived')}</option>
                </select>
              </td>
              <td><Ltr>{totalStock(p)}</Ltr></td>
              <td>{lowStock(p) > 0 ? <span className="badge warn"><Ltr>{lowStock(p)}</Ltr></span> : '—'}</td>
              <td>
                {p.variants.map((v) => (
                  <div className="line" key={v.id}>
                    <span className="variant-cell">
                      <input
                        type="checkbox"
                        checked={selectedCodes.includes(v.sku)}
                        aria-label={t('labels.selectVariant', { sku: v.sku })}
                        onChange={(e) => toggleLabelSelection(v.sku, e.target.checked)}
                      />
                      <span>
                        {t('catalog.variantLine', { label: [v.size, v.color].filter(Boolean).join(' · ') || v.sku, price: formatPaisa(v.pricePaisa), stock: String(v.stock) })}
                      </span>
                    </span>
                    <span>
                      <button className="btn small ghost" aria-label={t('labels.printOne')} onClick={(e) => openLabelDialog(v, e.currentTarget)}>
                        {t('labels.printOne')}
                      </button>{' '}
                      <button className="btn small" onClick={() => void adjust(p.id, v.id, v.sku, 1)}>+1</button>{' '}
                      <button className="btn small" onClick={() => void adjust(p.id, v.id, v.sku, -1)}>−1</button>
                    </span>
                  </div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!busy && products.length === 0 && <p className="muted">{t('catalog.noProducts')}</p>}

      {labelDialog && (
        <div
          className="dialog-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeLabelDialog();
          }}
        >
          <div
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label={t('labels.previewTitle', { sku: labelDialog.sku })}
            ref={labelDialogRef}
            tabIndex={-1}
          >
            <div className="dialog-head">
              <span className="dialog-title">{t('labels.previewTitle', { sku: labelDialog.sku })}</span>
              <button type="button" className="btn small ghost" onClick={closeLabelDialog}>
                {t('labels.close')}
              </button>
            </div>
            <div className="label-preview">
              {labelPreviewFailed ? (
                <p className="error">{t('labels.previewFailed')}</p>
              ) : (
                <img
                  src={labelPreviewUrl || undefined}
                  alt={t('labels.previewAlt', { sku: labelDialog.sku })}
                  onError={() => setLabelPreviewFailed(true)}
                />
              )}
            </div>
            <div className="label-actions">
              <span className="stepper">
                <span className="muted">{t('labels.count')}</span>
                <button
                  type="button"
                  className="btn small"
                  aria-label={t('labels.decrementCount')}
                  disabled={labelCount <= 1}
                  onClick={() => changeLabelCount(-1)}
                >
                  −
                </button>
                <Ltr>{labelCount}</Ltr>
                <button
                  type="button"
                  className="btn small"
                  aria-label={t('labels.incrementCount')}
                  disabled={labelCount >= 10}
                  onClick={() => changeLabelCount(1)}
                >
                  +
                </button>
              </span>
              <button
                type="button"
                className="btn"
                disabled={labelBusy}
                onClick={() => void downloadSinglePdf()}
              >
                {t('labels.downloadPdf')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
