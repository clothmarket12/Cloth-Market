import { useCallback, useEffect, useState } from 'react';
import { api, formatPaisa } from '../lib/api';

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
  taxClass: string;
  status: string;
  variants: Variant[];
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

export default function CatalogScreen() {
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [name, setName] = useState('');
  const [brand, setBrand] = useState('');
  const [images, setImages] = useState('');
  const [taxClass, setTaxClass] = useState('std');
  const [status, setStatus] = useState('draft');
  const [variants, setVariants] = useState<VariantDraft[]>([emptyVariant()]);

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (search) qs.set('search', search);
      if (statusFilter) qs.set('status', statusFilter);
      qs.set('page_size', '100');
      const res = await api<{ data: Product[] }>('/products?' + qs.toString());
      setProducts(res.data);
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
    try {
      await api('/products/' + productId + '/variants/' + variantId + '/stock/adjust', 'POST', {
        delta,
        reason: 'count_adjustment',
        note: 'dashboard quick adjust'
      });
      setNotice(sku + ': stock adjusted by ' + delta);
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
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
      setImages('');
      setVariants([emptyVariant()]);
      setNotice('Product created');
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const totalStock = (p: Product) => p.variants.reduce((s, v) => s + v.stock, 0);
  const lowStock = (p: Product) => p.variants.filter((v) => v.lowStockThreshold > 0 && v.stock <= v.lowStockThreshold).length;

  return (
    <div>
      <h2>Catalog</h2>
      <div className="search-row">
        <input placeholder="Search name, SKU, or barcode" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void load()} />
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">All statuses</option>
          <option value="draft">Draft</option>
          <option value="active">Active</option>
          <option value="archived">Archived</option>
        </select>
        <button className="btn" disabled={busy} onClick={() => void load()}>Search</button>
      </div>
      {error && <p className="error">{error}</p>}
      {notice && <p className="ok">{notice}</p>}

      <h3>Create product</h3>
      <div className="form">
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Embroidered Kameez" />
        </label>
        <label>
          Brand
          <input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Kashmir" />
        </label>
        <label>
          Image URLs (comma-separated)
          <input
            value={images}
            onChange={(e) => setImages(e.target.value)}
            placeholder="https://…/kameez-1.jpg, https://…/kameez-2.jpg"
          />
        </label>
        <label>
          Tax class
          <select value={taxClass} onChange={(e) => setTaxClass(e.target.value)}>
            <option value="zero">Zero (0%)</option>
            <option value="textile">Textile (0%)</option>
            <option value="std">Standard (17%)</option>
          </select>
        </label>
        <label>
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="draft">Draft</option>
            <option value="active">Active</option>
            <option value="archived">Archived</option>
          </select>
        </label>
      </div>
      <h4>Variants</h4>
      {variants.map((v, i) => (
        <div className="row2" key={i}>
          <input placeholder="SKU" value={v.sku} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, sku: e.target.value } : x)))} />
          <input placeholder="Size" value={v.size} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, size: e.target.value } : x)))} />
          <input placeholder="Color" value={v.color} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, color: e.target.value } : x)))} />
          <input type="number" placeholder="Price (Rs)" value={v.price} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} />
          <input type="number" placeholder="Stock" value={v.stock} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, stock: e.target.value } : x)))} />
          <input type="number" placeholder="Low-stock at" value={v.threshold} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, threshold: e.target.value } : x)))} />
          <button className="btn small" disabled={variants.length === 1} onClick={() => setVariants(variants.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className="btn small" onClick={() => setVariants([...variants, emptyVariant()])}>+ Variant</button>
      <button className="btn" disabled={busy || name.trim() === '' || variants.every((v) => v.sku.trim() === '')} onClick={() => void create()}>
        Save product
      </button>

      <h3>Products ({products.length})</h3>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Brand</th>
            <th>Status</th>
            <th>Stock</th>
            <th>Low stock</th>
            <th>Variants</th>
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <tr key={p.id}>
              <td>{p.name}</td>
              <td>{p.brand ?? '—'}</td>
              <td><span className="badge info">{p.status}</span></td>
              <td>{totalStock(p)}</td>
              <td>{lowStock(p) > 0 ? <span className="badge warn">{lowStock(p)}</span> : '—'}</td>
              <td>
                {p.variants.map((v) => (
                  <div className="line" key={v.id}>
                    <span>
                      {[v.size, v.color].filter(Boolean).join(' · ') || v.sku} — {formatPaisa(v.pricePaisa)} ({v.stock})
                    </span>
                    <span>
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
      {!busy && products.length === 0 && <p className="muted">No products yet — create one above.</p>}
    </div>
  );
}
