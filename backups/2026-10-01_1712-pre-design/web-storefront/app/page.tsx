import Link from 'next/link';
import MarketplaceSearch from './components/MarketplaceSearch';
import ShopDirectory from './components/ShopDirectory';

export default function Home() {
  return (
    <main className="container">
      <header className="header">
        <span className="brand">ClothMarket</span>
        <nav className="links">
          <Link href="/s/demo-shop">Demo shop</Link>
          <Link href="/track">Track order</Link>
        </nav>
      </header>
      <section className="hero">
        <h1>Local clothing, delivered.</h1>
        <p>
          Demo storefront for the ClothMarket platform. Shops run under the platform domain —
          no domain purchase needed. Browse the demo shop, place a COD order, and track it live.
        </p>
        <Link className="btn" href="/s/demo-shop">Browse the demo shop</Link>
      </section>
      <section>
        <h2>Search every shop</h2>
        <MarketplaceSearch />
      </section>
      <ShopDirectory />
    </main>
  );
}
