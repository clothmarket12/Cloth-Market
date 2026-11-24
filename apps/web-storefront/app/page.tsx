import Link from 'next/link';
import { Suspense } from 'react';
import MarketplaceSearch from './components/MarketplaceSearch';
import ShopDirectory from './components/ShopDirectory';

export default function Home() {
  return (
    <main className="container">
      <header className="header">
        <span className="brand">
          <span className="mark">C</span> ClothMarket
        </span>
        <nav className="links">
          <Link href="#shops">Shops</Link>
          <Link href="/track">Track order</Link>
          <Link href="/account">Account</Link>
        </nav>
      </header>

      <section className="hero">
        <span className="eyebrow">Pakistan&apos;s neighbourhood fashion, online</span>
        <h1>
          Lawn, kameez &amp; everyday wear from <em>real shops near you</em>
        </h1>
        <p>
          Shop your local boutiques under one roof — cash on delivery, live order
          tracking, and returns handled by the shop.
        </p>
        <Suspense fallback={<div className="sk sk-line" style={{ height: 48, maxWidth: 620, borderRadius: 999 }} />}>
          <MarketplaceSearch />
        </Suspense>
        <div className="chips">
          <Link className="chip" href="/?q=Lawn">Lawn 3-piece</Link>
          <Link className="chip" href="/?q=Kameez">Kameez</Link>
          <Link className="chip" href="/?q=Shalwar">Shalwar</Link>
          <Link className="chip" href="/?q=Dupatta">Dupatta</Link>
          <Link className="chip" href="/?q=Eid">Eid collection</Link>
          <Link className="chip" href="/?max_price=200000">Under Rs 2,000</Link>
        </div>
      </section>

      <section className="bento">
        <Link href="/?q=Eid" style={{ background: 'linear-gradient(135deg, #c73e57, #d65a71)' }}>
          <span className="tag">This week</span>
          <strong>Eid unstitched collection</strong>
          <span className="cta">Shop the collection →</span>
        </Link>
        <Link href="/?q=Khadi&city=Karachi" style={{ background: 'linear-gradient(135deg, #b87414, #d48d25)' }}>
          <span className="tag">New in</span>
          <strong>Karachi khadi</strong>
          <span className="cta">Explore →</span>
        </Link>
        <Link href="/?city=Lahore#shops" style={{ background: 'linear-gradient(135deg, #0e6f66, #1d8f84)' }}>
          <span className="tag">Near you</span>
          <strong>Lahore boutiques</strong>
          <span className="cta">Browse →</span>
        </Link>
      </section>

      <div id="shops">
        <Suspense fallback={<p className="muted">Loading shops…</p>}>
          <ShopDirectory />
        </Suspense>
      </div>

      <section className="trust" id="about">
        <div className="item">
          <span className="ic">💵</span>
          <span><b>Cash on delivery</b><span className="small">Pay when it arrives</span></span>
        </div>
        <div className="item">
          <span className="ic">📍</span>
          <span><b>Live tracking</b><span className="small">Every order, every step</span></span>
        </div>
        <div className="item">
          <span className="ic">↩️</span>
          <span><b>Shop-verified returns</b><span className="small">Straight from your account</span></span>
        </div>
      </section>

      <footer className="footer-site">
        <div className="col">
          <span className="brand" style={{ fontSize: 17 }}>
            <span className="mark">C</span> ClothMarket
          </span>
          <p>The marketplace for Pakistan&apos;s clothing shops.</p>
        </div>
        <div className="col">
          <b>Shoppers</b>
          <Link href="#shops">Browse shops</Link>
          <Link href="/track">Track order</Link>
          <Link href="/account">My account</Link>
        </div>
        <div className="col">
          <b>Categories</b>
          <Link href="/?q=Kameez">Kameez</Link>
          <Link href="/?q=Shalwar">Shalwar</Link>
          <Link href="/?q=Lawn">Lawn</Link>
        </div>
        <div className="col">
          <b>Platform</b>
          <Link href="#about">How it works</Link>
          <Link href="/track">Returns &amp; tracking</Link>
        </div>
      </footer>
    </main>
  );
}
