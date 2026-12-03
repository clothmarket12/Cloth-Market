import { type ChangeEvent, useCallback, useEffect, useRef, useState } from 'react';
import { API, api, formatPaisa, getActiveTenantId, getAuthHeaders, getStoredUserPhone } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { toHundredths } from '../lib/decimal';
import { useI18n } from '../lib/i18n';
import ConfirmDialog from '../components/ConfirmDialog';
import ReadOnlyBanner from '../components/ReadOnlyBanner';
import { getSessionRole } from '../lib/role';
import { usePrompts } from '../lib/usePrompts';

interface Variant {
  id: string;
  sku: string;
  size?: string;
  color?: string;
  pricePaisa: number;
  compareAtPaisa?: number;
  stock: number;
  lowStockThreshold: number;
  barcode?: string;
}

interface Product {
  id: string;
  name: string;
  description: string;
  brand?: string;
  categoryId?: string;
  taxClass: string;
  status: string;
  images: string[];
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
  compareAt: string;
  barcode: string;
  stock: string;
  threshold: string;
}

const emptyVariant = (): VariantDraft => ({
  sku: '', size: '', color: '', price: '', compareAt: '', barcode: '', stock: '0', threshold: '0'
});

/** Backend contract: POST /labels/batch accepts at most 50 codes. */
const BATCH_LABEL_LIMIT = 50;

/** A tenant tax class for the product-form dropdown (tax_classes on /shop/settings). */
interface TaxClassOption {
  code: string;
  rate_bps: number;
}

/** Built-in codes keep their translated labels; custom codes render as code — rate%. */
const BUILTIN_TAX_LABELS: Record<string, string> = {
  zero: 'catalog.taxZero',
  textile: 'catalog.taxTextile',
  std: 'catalog.taxStd'
};

/** Fallback trio matching the API's defaults, kept in the historical UI order. */
const FALLBACK_TAX_CLASSES: TaxClassOption[] = [
  { code: 'zero', rate_bps: 0 },
  { code: 'textile', rate_bps: 0 },
  { code: 'std', rate_bps: 1700 }
];

/** SYS5-ADM-005: mint an idempotency key that works in non-secure contexts too
 * (crypto.randomUUID is undefined over plain HTTP). getRandomValues covers
 * every HTTPS context; Math.random is the last resort for exotic embeds. */
function safeUUID(): string {
  const c = typeof crypto !== 'undefined' ? crypto : null;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  if (c && typeof c.getRandomValues === 'function') {
    const b = c.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; // RFC 4122 version 4
    b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  const rnd = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return rnd() + rnd() + '-' + rnd() + '-4' + rnd().slice(1) + '-' + (Math.floor(Math.random() * 4) + 8).toString(16) + rnd() + '-' + rnd() + rnd() + rnd();
}

export default function CatalogScreen() {
  const { t } = useI18n();
  // cs-06: owner-only catalog mutations (POST/PATCH/DELETE products,
  // categories, media upload, batch labels are all OwnerGuard on the server).
  const { isOwner, canMutate } = getSessionRole();
  // AUD-C1-044: in-app replacement for the blocking manager-PIN prompts.
  const { prompt, dialogs } = usePrompts();
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [newCatName, setNewCatName] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  // 6.6 low-stock drill-down: seeded from ?low=1 (TodayScreen KPI card /
  // low-stock rows navigate here with { low: '1' }), kept in sync with the
  // URL on back/forward. Filtering is client-side over the current page.
  const [lowStockOnly, setLowStockOnly] = useState(
    () => new URLSearchParams(window.location.search).get('low') === '1'
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // dash-13 / cs-08 (3.24): the products list is paged like Customers/Orders
  // (replaces the silent page_size=100 cap); the count shown in the UI comes
  // from meta.total, never products.length.
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState({ page: 1, page_size: 20, total: 0 });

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
  const [taxClassOptions, setTaxClassOptions] = useState<TaxClassOption[]>(FALLBACK_TAX_CLASSES);
  const [status, setStatus] = useState('draft');
  const [variants, setVariants] = useState<VariantDraft[]>([emptyVariant()]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // AUD-C3-014: per-logical-adjustment Idempotency-Keys. A key is minted on the
  // first +/- click for a given (product, variant, delta) and reused across
  // re-clicks until the adjustment commits, so a lost response (timeout/5xx
  // after commit) cannot double-apply the delta on retry. The key is dropped on
  // success, so a later intentional click starts a fresh logical adjustment.
  const adjustIdemKeys = useRef<Record<string, string>>({});

  // dash-12: product edit / variant edit / archive / category rename state.
  const [editProductId, setEditProductId] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [variantEdit, setVariantEdit] = useState<{ productId: string; variantId: string; sku: string; draft: VariantDraft } | null>(null);
  const [variantBusy, setVariantBusy] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<Product | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  // dash-14: category delete is confirmed before the DELETE fires.
  const [deleteCatTarget, setDeleteCatTarget] = useState<Category | null>(null);
  const [deleteCatBusy, setDeleteCatBusy] = useState(false);
  const [renamingCat, setRenamingCat] = useState<{ id: string; name: string } | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const variantDialogRef = useRef<HTMLDivElement>(null);
  // dash-12 review fix: focus-return triggers for the dialogs + rename input.
  const variantTriggerRef = useRef<HTMLButtonElement | null>(null);
  const archiveTriggerRef = useRef<HTMLButtonElement | null>(null);
  const renameTriggerRef = useRef<HTMLButtonElement | null>(null);
  // dash-12 review fix (#6): the variant-edit effect must depend on the
  // OPEN/CLOSED boolean, not the draft object — every keystroke updates the
  // draft, and an object-identity dep would re-subscribe (and re-steal
  // focus) on every change.
  const variantEditOpen = variantEdit !== null;

  const load = useCallback(async (targetPage?: number) => {
    const p = targetPage ?? page;
    setBusy(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (search) qs.set('search', search);
      if (statusFilter) qs.set('status', statusFilter);
      qs.set('page', String(p));
      qs.set('page_size', '20');
      const [res, cats] = await Promise.all([
        api<{ data: Product[]; meta: { page: number; page_size: number; total: number } }>(
          '/products?' + qs.toString()
        ),
        api<Category[]>('/categories').catch(() => [] as Category[])
      ]);
      // dash-13: after a mutation empties the current page (e.g. archiving the
      // last product on page N), step back instead of showing a phantom page.
      const lastPage = Math.max(1, Math.ceil(res.meta.total / res.meta.page_size));
      if (res.meta.page > lastPage) {
        setCategories(cats);
        setPage(lastPage); // load identity changes -> the mount effect refetches
        return;
      }
      setProducts(res.data);
      setMeta(res.meta);
      setCategories(cats);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [search, statusFilter, page]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on mount
    void load();
  }, [load]);

  // 6.6: keep the low-stock toggle in sync with the URL on back/forward
  // (navigations between tabs remount the screen, which re-seeds the state;
  // this covers popstate while the catalog tab stays active).
  useEffect(() => {
    const onPop = () => {
      setLowStockOnly(new URLSearchParams(window.location.search).get('low') === '1');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // dash-06: render the product-form tax-class dropdown from the shop's
  // configured tax_classes (GET /shop/settings). Keeps the built-in trio
  // whenever the list is empty or the fetch fails. First-wins dedupe by code
  // (the API permits duplicate codes, which would break React keys).
  useEffect(() => {
    let active = true;
    api<{ tax_classes?: { code?: unknown; rate_bps?: unknown }[] }>('/shop/settings')
      .then((s) => {
        if (!active || !Array.isArray(s.tax_classes)) return;
        const classes: TaxClassOption[] = s.tax_classes
          .filter(
            (tc): tc is { code: string; rate_bps: number } =>
              !!tc &&
              typeof tc.code === 'string' &&
              tc.code.trim() !== '' &&
              typeof tc.rate_bps === 'number' &&
              Number.isFinite(tc.rate_bps)
          )
          .map((tc) => ({ code: tc.code.trim(), rate_bps: tc.rate_bps }));
        if (classes.length === 0) return; // keep the fallback trio
        const deduped = [...new Map(classes.map((c) => [c.code, c])).values()];
        setTaxClassOptions(deduped);
        setTaxClass((cur) => (deduped.some((c) => c.code === cur) ? cur : deduped[0].code));
      })
      .catch(() => {
        /* fall back to the built-in trio */
      });
    return () => {
      active = false;
    };
  }, []);

  const adjust = async (productId: string, variantId: string, sku: string, delta: number) => {
    setError('');
    // AUD-C3-014: one Idempotency-Key per logical adjustment (per variant ×
    // delta), minted on first use and reused across re-clicks until a definite
    // success. The server's 'adjust:' namespace replays the first application
    // for a repeated key, so a lost response (timeout/5xx after commit) followed
    // by a re-click cannot double-apply the delta. The key is reused across the
    // PIN-reprompt retries below, and only dropped once the adjustment commits —
    // so a later, intentional +/− click starts a fresh logical adjustment.
    const slot = productId + '|' + variantId + '|' + delta;
    const idempotencyKey = adjustIdemKeys.current[slot] ?? (adjustIdemKeys.current[slot] = safeUUID());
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
            {
              ...(elevationToken ? { 'X-Elevation-Token': elevationToken } : {}),
              'Idempotency-Key': idempotencyKey
            }
          );
          break;
        } catch (e) {
          const err = e as { code?: string };
          if ((err.code !== 'PIN_REQUIRED' && err.code !== 'STOCK_INSUFFICIENT') || attempt >= 2) throw e;
          const phone = await prompt(t('catalog.managerPhoneNegative'), getStoredUserPhone());
          if (!phone) throw e;
          const pin = await prompt(t('common.managerPinPrompt'), '');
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
      delete adjustIdemKeys.current[slot];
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
        .map((v) => {
          // AUD-C3-025: parse the typed decimal strings straight to paisa — a
          // float multiply drifts (1.005 * 100 rounds down to 100, not 101).
          // dash-12 review fix (#8): a non-numeric compareAt must not become
          // NaN (JSON serializes NaN to null, silently dropping the value).
          const pricePaisa = toHundredths(v.price);
          const compareAtPaisa = toHundredths(v.compareAt);
          return {
            sku: v.sku.trim(),
            size: v.size.trim() || undefined,
            color: v.color.trim() || undefined,
            pricePaisa,
            compareAtPaisa:
              v.compareAt.trim() !== '' && Number.isFinite(compareAtPaisa) && compareAtPaisa >= 0
                ? compareAtPaisa
                : undefined,
            barcode: v.barcode.trim() || undefined,
            stock: Number(v.stock) || 0,
            lowStockThreshold: Number(v.threshold) || 0
          };
        });
      await api('/products', 'POST', {
        name: name.trim(),
        description: description.trim() || undefined,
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
      setDescription('');
      setBrand('');
      setCategoryId('');
      setImages('');
      setVariants([emptyVariant()]);
      setNotice(t('catalog.productCreated'));
      // dash-13 review fix: new products land on page 1 (createdAt DESC), so
      // reset the page before reloading — otherwise a create from page 2+
      // would refetch the old page and hide the new product.
      setPage(1);
      void load(1);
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
      // dash-13: the API derives the category slug from the name (the
      // categories table has no slug column) — send only the name.
      await api('/categories', 'POST', { name: newCatName.trim() });
      setNewCatName('');
      setNotice(t('catalog.categoryCreated'));
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteCategory = async (id: string) => {
    setDeleteCatBusy(true);
    setError('');
    try {
      await api('/categories/' + id, 'DELETE');
      setDeleteCatTarget(null);
      setNotice(t('catalog.categoryRemoved'));
      void load();
    } catch (e) {
      // dash-14 review fix: close on failure too so the page-level role=alert
      // banner is visible instead of dimmed behind the dialog backdrop.
      setDeleteCatTarget(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeleteCatBusy(false);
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

  /* ---------- dash-12: product edit, variant edit, archive, category rename ---------- */

  const resetForm = () => {
    setName('');
    setDescription('');
    setBrand('');
    setCategoryId('');
    setImages('');
    setTaxClass('std');
    setStatus('draft');
    setVariants([emptyVariant()]);
    setEditProductId(null);
  };

  const startEdit = (p: Product) => {
    setEditProductId(p.id);
    setName(p.name);
    setDescription(p.description ?? '');
    setBrand(p.brand ?? '');
    setCategoryId(p.categoryId ?? '');
    setImages((p.images ?? []).join(', '));
    setTaxClass(p.taxClass);
    setStatus(p.status);
    setVariants([emptyVariant()]);
    setError('');
    // jsdom lacks scrollIntoView — optional-call guard keeps tests green.
    formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  const saveEdit = async () => {
    if (!editProductId) return;
    setBusy(true);
    setError('');
    try {
      // UpdateProductDto has no variants field; variant rows are edited
      // through the per-variant dialog below. Empty strings are intentional:
      // the TypeORM repo maps '' to NULL for brand/categoryId/size/color.
      await api('/products/' + editProductId, 'PATCH', {
        name: name.trim(),
        description: description.trim(),
        brand: brand.trim(),
        categoryId,
        images: images
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        taxClass,
        status
      });
      setNotice(t('catalog.productUpdated'));
      resetForm();
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const openVariantEdit = (p: Product, v: Variant, trigger: HTMLButtonElement) => {
    setError('');
    variantTriggerRef.current = trigger;
    setVariantEdit({
      productId: p.id,
      variantId: v.id,
      sku: v.sku,
      draft: {
        sku: v.sku,
        size: v.size ?? '',
        color: v.color ?? '',
        price: (v.pricePaisa / 100).toString(),
        compareAt: v.compareAtPaisa !== undefined ? (v.compareAtPaisa / 100).toString() : '',
        barcode: v.barcode ?? '',
        stock: String(v.stock),
        threshold: String(v.lowStockThreshold)
      }
    });
  };

  const closeVariantEdit = () => {
    setVariantEdit(null);
    variantTriggerRef.current?.focus();
  };

  const saveVariant = async () => {
    if (!variantEdit) return;
    const d = variantEdit.draft;
    // AUD-C3-025: decimal-string parse (no float multiply); also guards an
    // empty/NaN price so it can never silently save 0.
    const pricePaisa = toHundredths(d.price);
    if (d.price.trim() === '' || !Number.isFinite(pricePaisa) || pricePaisa < 0) {
      setError(t('catalog.priceRequired'));
      return;
    }
    setVariantBusy(true);
    setError('');
    try {
      // AUD-C3-025 / dash-12 review fix (#8): non-numeric compareAt is dropped.
      const compareAtPaisa = toHundredths(d.compareAt);
      await api('/products/' + variantEdit.productId + '/variants/' + variantEdit.variantId, 'PATCH', {
        sku: d.sku.trim(),
        size: d.size.trim(),
        color: d.color.trim(),
        pricePaisa,
        // null clears compareAtPaisa (@IsOptional skips null; repo stores NULL).
        // barcode cannot be cleared via PATCH — the repo updates it only when truthy.
        compareAtPaisa:
          d.compareAt.trim() !== '' && Number.isFinite(compareAtPaisa) && compareAtPaisa >= 0
            ? compareAtPaisa
            : null,
        barcode: d.barcode.trim() || undefined,
        lowStockThreshold: Number(d.threshold) || 0
      });
      setNotice(t('catalog.variantUpdated', { sku: d.sku.trim() }));
      setVariantEdit(null);
      variantTriggerRef.current?.focus();
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setVariantBusy(false);
    }
  };

  const archiveProduct = async () => {
    if (!archiveTarget) return;
    setArchiveBusy(true);
    setError('');
    try {
      // DELETE /products/:id soft-archives (status -> archived); history is kept.
      await api('/products/' + archiveTarget.id, 'DELETE');
      setNotice(t('catalog.productArchived', { name: archiveTarget.name }));
      setArchiveTarget(null);
      archiveTriggerRef.current?.focus();
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setArchiveBusy(false);
    }
  };

  const renameCategory = async () => {
    if (!renamingCat || renamingCat.name.trim() === '') {
      setRenamingCat(null);
      renameTriggerRef.current?.focus();
      return;
    }
    setError('');
    try {
      await api('/categories/' + renamingCat.id, 'PATCH', { name: renamingCat.name.trim() });
      setNotice(t('catalog.categoryRenamed'));
      setRenamingCat(null);
      renameTriggerRef.current?.focus();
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

  // dash-12: Escape closes the variant-edit dialog and Tab is trapped inside.
  // Review fix (#3/#6): initial focus belongs to the autoFocus SKU input —
  // the container is NOT focused here (that would steal it after the commit),
  // and the effect depends on the OPEN boolean, not the draft object.
  useEffect(() => {
    if (!variantEditOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setVariantEdit(null);
        return;
      }
      if (event.key === 'Tab' && variantDialogRef.current) {
        const focusables = variantDialogRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !variantDialogRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !variantDialogRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [variantEditOpen]);

  // dash-12: Escape closes the archive-confirm dialog (Cancel is auto-focused)
  // and Tab is trapped inside it (review fix).
  useEffect(() => {
    if (!archiveTarget) return;
    const archiveDialog = document.getElementById('archive-confirm-dialog');
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setArchiveTarget(null);
        archiveTriggerRef.current?.focus();
        return;
      }
      if (event.key === 'Tab' && archiveDialog) {
        const focusables = archiveDialog.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !archiveDialog.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !archiveDialog.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [archiveTarget]);

  const totalPages = Math.max(1, Math.ceil(meta.total / meta.page_size));
  const totalStock = (p: Product) => p.variants.reduce((s, v) => s + v.stock, 0);
  const lowStock = (p: Product) => p.variants.filter((v) => v.lowStockThreshold > 0 && v.stock <= v.lowStockThreshold).length;
  // 6.6: the ?low=1 drill-down filter is client-side over the current page.
  const visibleProducts = lowStockOnly ? products.filter((p) => lowStock(p) > 0) : products;
  const imageUrls = images.split(',').map((s) => s.trim()).filter(Boolean);

  return (
    <div>
      <h2>{t('catalog.title')}</h2>
      {isOwner && !canMutate && <ReadOnlyBanner />}
      <div className="search-row">
        <input placeholder={t('catalog.searchPlaceholder')} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} onKeyDown={(e) => e.key === 'Enter' && void load()} />
        <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
          <option value="">{t('common.allStatuses')}</option>
          <option value="draft">{t('status.draft')}</option>
          <option value="active">{t('status.active')}</option>
          <option value="archived">{t('status.archived')}</option>
        </select>
        {/* 6.6 low-stock drill-down: shows only rows with a variant at/below
            its threshold on the current page. */}
        <label className="filter-toggle">
          <input
            type="checkbox"
            checked={lowStockOnly}
            onChange={(e) => setLowStockOnly(e.target.checked)}
            aria-label={t('catalog.lowStockOnly')}
          />
          <span>{t('catalog.lowStockOnly')}</span>
        </label>
        <button className="btn" disabled={busy} onClick={() => void load()}>{t('common.search')}</button>
      </div>
      {/* dash-12 review fix: banners are live regions. */}
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="ok" role="status">{notice}</p>}

      <h3>{t('catalog.categories')} <Ltr>({categories.length})</Ltr></h3>
      {canMutate && (
        <div className="search-row" style={{ marginBottom: 10 }}>
          <input placeholder={t('catalog.categoryNamePlaceholder')} value={newCatName} onChange={(e) => setNewCatName(e.target.value)} />
          <button className="btn small" disabled={!newCatName.trim()} onClick={() => void createCategory()}>{t('catalog.addCategory')}</button>
        </div>
      )}
      {categories.length > 0 && (
        <div className="chips" style={{ marginBottom: 16 }}>
          {categories.map((c) =>
            renamingCat?.id === c.id ? (
              <span key={c.id} className="badge info" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <input
                  autoFocus
                  value={renamingCat.name}
                  aria-label={t('catalog.categoryNamePlaceholder')}
                  onChange={(e) => setRenamingCat({ id: c.id, name: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void renameCategory();
                    if (e.key === 'Escape') setRenamingCat(null);
                  }}
                  style={{ width: 150, margin: 0 }}
                />
                <button className="btn small" style={{ padding: '0 4px' }} aria-label={t('catalog.saveCategoryRename')} onClick={() => void renameCategory()}>✓</button>
                <button className="btn small" style={{ padding: '0 4px' }} aria-label={t('common.cancel')} onClick={() => setRenamingCat(null)}>✕</button>
              </span>
            ) : (
              <span key={c.id} className="badge info" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {c.name}
                {canMutate && (
                  <>
                    <button
                      className="btn small"
                      style={{ padding: '0 4px' }}
                      aria-label={t('catalog.renameCategory')}
                      onClick={(e) => {
                        renameTriggerRef.current = e.currentTarget;
                        setRenamingCat({ id: c.id, name: c.name });
                      }}
                    >
                      ✎
                    </button>
                    <button className="btn small" style={{ padding: '0 4px' }} aria-label={t('catalog.removeCategory')} onClick={() => setDeleteCatTarget(c)}>✕</button>
                  </>
                )}
              </span>
            )
          )}
        </div>
      )}

      {canMutate && (
        <>
      <h3>{editProductId ? t('catalog.editProduct') : t('catalog.createProduct')}</h3>
      <div className="form" ref={formRef}>
        <label>
          {t('catalog.name')}
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('catalog.placeholderKameez')} />
        </label>
        <label>
          {t('catalog.description')}
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('catalog.descriptionPlaceholder')} />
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
            {taxClassOptions.map((c) => (
              <option key={c.code} value={c.code}>
                {BUILTIN_TAX_LABELS[c.code]
                  ? t(BUILTIN_TAX_LABELS[c.code])
                  : c.code + ' — ' + String(c.rate_bps / 100) + '%'}
              </option>
            ))}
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
      {editProductId ? (
        <p className="muted">{t('catalog.editVariantsHint')}</p>
      ) : (
        <>
          <h4>{t('catalog.variants')}</h4>
          {variants.map((v, i) => (
            <div className="row2" key={i}>
              <input placeholder={t('catalog.sku')} value={v.sku} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, sku: e.target.value } : x)))} />
              <input placeholder={t('catalog.size')} value={v.size} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, size: e.target.value } : x)))} />
              <input placeholder={t('catalog.color')} value={v.color} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, color: e.target.value } : x)))} />
              <input type="number" placeholder={t('catalog.priceRs')} value={v.price} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} />
              <input type="number" aria-label={t('catalog.compareAtRs')} placeholder={t('catalog.compareAtRs')} value={v.compareAt} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, compareAt: e.target.value } : x)))} />
              <input aria-label={t('catalog.barcode')} placeholder={t('catalog.barcode')} value={v.barcode} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, barcode: e.target.value } : x)))} />
              <input type="number" placeholder={t('catalog.stock')} value={v.stock} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, stock: e.target.value } : x)))} />
              <input type="number" placeholder={t('catalog.lowStockAt')} value={v.threshold} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, threshold: e.target.value } : x)))} />
              <button className="btn small" aria-label={t('catalog.removeVariant')} disabled={variants.length === 1} onClick={() => setVariants(variants.filter((_, j) => j !== i))}>✕</button>
            </div>
          ))}
          <button className="btn small" onClick={() => setVariants([...variants, emptyVariant()])}>{t('catalog.addVariant')}</button>
        </>
      )}
      <div className="row2">
        <button
          className="btn"
          disabled={busy || name.trim() === '' || (!editProductId && variants.every((v) => v.sku.trim() === ''))}
          onClick={() => void (editProductId ? saveEdit() : create())}
        >
          {editProductId ? t('catalog.saveChanges') : t('catalog.saveProduct')}
        </button>
        {editProductId && (
          <button className="btn ghost" type="button" disabled={busy} onClick={resetForm}>
            {t('catalog.cancelEdit')}
          </button>
        )}
      </div>
        </>
      )}

      <h3>{t('catalog.products')}</h3>
      {canMutate && (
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
      )}
      <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>{t('catalog.colName')}</th>
            <th>{t('catalog.colBrand')}</th>
            <th>{t('catalog.colStatus')}</th>
            <th>{t('catalog.colStock')}</th>
            <th>{t('catalog.colLowStock')}</th>
            <th>{t('catalog.colVariants')}</th>
            <th>{t('catalog.colActions')}</th>
          </tr>
        </thead>
        <tbody>
          {visibleProducts.map((p) => (
            <tr key={p.id}>
              <td>{p.name}</td>
              <td>{p.brand ?? '—'}</td>
              <td>
                {canMutate ? (
                  <select value={p.status} onChange={(e) => void updateProductStatus(p.id, e.target.value)}>
                    <option value="draft">{t('status.draft')}</option>
                    <option value="active">{t('status.active')}</option>
                    <option value="archived">{t('status.archived')}</option>
                  </select>
                ) : (
                  // cs-06: PATCH /products/:id is OwnerGuard — non-mutators get
                  // a static badge instead of a 403-on-change select.
                  <span className="badge info">{t('status.' + p.status)}</span>
                )}
              </td>
              <td><Ltr>{totalStock(p)}</Ltr></td>
              <td>{lowStock(p) > 0 ? <span className="badge warn"><Ltr>{lowStock(p)}</Ltr></span> : '—'}</td>
              <td>
                {p.variants.map((v) => (
                  <div className="line" key={v.id}>
                    <span className="variant-cell">
                      {canMutate && (
                        <input
                          type="checkbox"
                          checked={selectedCodes.includes(v.sku)}
                          aria-label={t('labels.selectVariant', { sku: v.sku })}
                          onChange={(e) => toggleLabelSelection(v.sku, e.target.checked)}
                        />
                      )}
                      <span>
                        {t('catalog.variantLine', { label: [v.size, v.color].filter(Boolean).join(' · ') || v.sku, price: formatPaisa(v.pricePaisa), stock: String(v.stock) })}
                      </span>
                    </span>
                    <span>
                      <button className="btn small ghost" aria-label={t('labels.printOne')} onClick={(e) => openLabelDialog(v, e.currentTarget)}>
                        {t('labels.printOne')}
                      </button>{' '}
                      {canMutate && (
                        <button className="btn small ghost" aria-label={t('catalog.editVariantFor', { sku: v.sku })} onClick={(e) => openVariantEdit(p, v, e.currentTarget)}>
                          {t('common.edit')}
                        </button>
                      )}{' '}
                      {/* dash-12 review fix: accessible names for the stock steppers
                          (staff may adjust stock — the endpoint is not OwnerGuard). */}
                      <button className="btn small" aria-label={t('catalog.stockPlusOne', { sku: v.sku })} onClick={() => void adjust(p.id, v.id, v.sku, 1)}>+1</button>{' '}
                      <button className="btn small" aria-label={t('catalog.stockMinusOne', { sku: v.sku })} onClick={() => void adjust(p.id, v.id, v.sku, -1)}>−1</button>
                    </span>
                  </div>
                ))}
              </td>
              <td>
                {canMutate && (
                  <>
                    <button className="btn small" aria-label={t('catalog.editProductAria', { name: p.name })} onClick={() => startEdit(p)}>
                      {t('common.edit')}
                    </button>{' '}
                    {p.status !== 'archived' && (
                      <button
                        className="btn small ghost"
                        aria-label={t('catalog.archive')}
                        onClick={(e) => {
                          archiveTriggerRef.current = e.currentTarget;
                          setArchiveTarget(p);
                        }}
                      >
                        {t('catalog.archive')}
                      </button>
                    )}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <div className="row">
        <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('common.previous')}</button>
        <span className="muted">{t('catalog.pageInfo', { page: String(meta.page), pages: String(totalPages), total: String(meta.total) })}</span>
        <button className="btn small" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>{t('common.next')}</button>
      </div>
      {!busy && products.length === 0 && <p className="muted">{t('catalog.noProducts')}</p>}
      {/* 6.6: the page has rows but the low-stock filter hid them all — say so
          instead of showing a silently empty table. */}
      {!busy && lowStockOnly && products.length > 0 && visibleProducts.length === 0 && (
        <p className="muted">{t('catalog.noLowStockOnPage')}</p>
      )}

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

      {variantEdit && (
        <div
          className="dialog-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeVariantEdit();
          }}
        >
          <div
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label={t('catalog.editVariantFor', { sku: variantEdit.sku })}
            ref={variantDialogRef}
            tabIndex={-1}
          >
            <div className="dialog-head">
              <span className="dialog-title">{t('catalog.editVariant')} — <Ltr>{variantEdit.draft.sku}</Ltr></span>
              <button type="button" className="btn small ghost" onClick={closeVariantEdit}>
                {t('common.cancel')}
              </button>
            </div>
            <label>
              {t('catalog.sku')}
              <input autoFocus value={variantEdit.draft.sku} onChange={(e) => setVariantEdit({ ...variantEdit, draft: { ...variantEdit.draft, sku: e.target.value } })} />
            </label>
            <div className="row2">
              <label style={{ flex: 1 }}>
                {t('catalog.size')}
                <input value={variantEdit.draft.size} onChange={(e) => setVariantEdit({ ...variantEdit, draft: { ...variantEdit.draft, size: e.target.value } })} />
              </label>
              <label style={{ flex: 1 }}>
                {t('catalog.color')}
                <input value={variantEdit.draft.color} onChange={(e) => setVariantEdit({ ...variantEdit, draft: { ...variantEdit.draft, color: e.target.value } })} />
              </label>
            </div>
            <div className="row2">
              <label style={{ flex: 1 }}>
                {t('catalog.priceRs')}
                <input type="number" value={variantEdit.draft.price} onChange={(e) => setVariantEdit({ ...variantEdit, draft: { ...variantEdit.draft, price: e.target.value } })} />
              </label>
              <label style={{ flex: 1 }}>
                {t('catalog.compareAtRs')}
                <input type="number" value={variantEdit.draft.compareAt} onChange={(e) => setVariantEdit({ ...variantEdit, draft: { ...variantEdit.draft, compareAt: e.target.value } })} />
              </label>
            </div>
            <div className="row2">
              <label style={{ flex: 1 }}>
                {t('catalog.barcode')}
                <input value={variantEdit.draft.barcode} onChange={(e) => setVariantEdit({ ...variantEdit, draft: { ...variantEdit.draft, barcode: e.target.value } })} />
              </label>
              <label style={{ flex: 1 }}>
                {t('catalog.lowStockAt')}
                <input type="number" value={variantEdit.draft.threshold} onChange={(e) => setVariantEdit({ ...variantEdit, draft: { ...variantEdit.draft, threshold: e.target.value } })} />
              </label>
            </div>
            <div className="row2">
              <button type="button" className="btn" disabled={variantBusy} onClick={() => void saveVariant()}>
                {t('catalog.saveVariant')}
              </button>
              <button type="button" className="btn ghost" disabled={variantBusy} onClick={closeVariantEdit}>
                {t('common.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {archiveTarget && (
        <div
          className="dialog-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setArchiveTarget(null);
          }}
        >
          <div
            id="archive-confirm-dialog"
            className="dialog"
            role="alertdialog"
            aria-modal="true"
            aria-label={t('catalog.archiveConfirmTitle', { name: archiveTarget.name })}
            tabIndex={-1}
          >
            <div className="dialog-head">
              <span className="dialog-title">{t('catalog.archiveConfirmTitle', { name: archiveTarget.name })}</span>
            </div>
            <p>{t('catalog.archiveConfirmBody')}</p>
            <div className="row2">
              <button type="button" className="btn small ghost" autoFocus disabled={archiveBusy} onClick={() => setArchiveTarget(null)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="btn danger" disabled={archiveBusy} onClick={() => void archiveProduct()}>
                {t('catalog.archiveProduct')}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteCatTarget && (
        <ConfirmDialog
          title={t('catalog.deleteCategoryTitle')}
          message={t('catalog.deleteCategoryBody', { name: deleteCatTarget.name })}
          confirmLabel={t('catalog.removeCategoryConfirm')}
          busy={deleteCatBusy}
          onConfirm={() => void deleteCategory(deleteCatTarget.id)}
          onCancel={() => setDeleteCatTarget(null)}
        />
      )}
      {dialogs}
    </div>
  );
}
