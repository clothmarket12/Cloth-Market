import Link from 'next/link';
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
          <Link href="/s/demo-shop">Shops</Link>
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
        <MarketplaceSearch />
        <div className="chips">
          <Link className="chip" href="/s/demo-shop">Lawn 3-piece</Link>
          <Link className="chip" href="/s/demo-shop">Kameez</Link>
          <Link className="chip" href="/s/demo-shop">Shalwar</Link>
          <Link className="chip" href="/s/demo-shop">Dupatta</Link>
          <Link className="chip" href="/s/demo-shop">Eid collection</Link>
          <Link className="chip" href="/s/demo-shop">Under Rs 2,000</Link>
        </div>
      </section>

      <section className="bento">
        <Link href="/s/demo-shop" style={{ background: 'linear-gradient(135deg, #e2556e, #ee8295)' }}>
          <span className="tag">This week</span>
          <strong>Eid unstitched — up to 30% off</strong>
          <span className="cta">Shop the sale →</span>
        </Link>
        <Link href="/s/demo-shop" style={{ background: 'linear-gradient(135deg, #e8a33d, #f0b95f)' }}>
          <span className="tag">New in</span>
          <strong>Karachi khadi</strong>
          <span className="cta">Explore →</span>
        </Link>
        <Link href="/s/demo-shop" style={{ background: 'linear-gradient(135deg, #0e6f66, #1d8f84)' }}>
          <span className="tag">Near you</span>
          <strong>Lahore boutiques</strong>
          <span className="cta">Browse →</span>
        </Link>
      </section>

      <ShopDirectory />

      <section className="trust">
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
          <Link href="/track">Track order</Link>
          <Link href="/account">Account</Link>
        </div>
        <div className="col">
          <b>Shop owners</b>
          <Link href="/s/demo-shop">Open a shop</Link>
          <Link href="/s/demo-shop">Pricing</Link>
        </div>
        <div className="col">
          <b>Platform</b>
          <Link href="/s/demo-shop">About</Link>
          <Link href="/s/demo-shop">Contact</Link>
        </div>
      </footer>
    </main>
  );
}
