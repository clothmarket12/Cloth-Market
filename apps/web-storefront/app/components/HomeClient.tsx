'use client';

import Link from 'next/link';
import { Suspense } from 'react';
import { useI18n } from '@/lib/i18n';
import type { ShopDirectoryShop } from '@/lib/server-catalog';
import LangToggle from './LangToggle';
import MarketplaceSearch from './MarketplaceSearch';
import ShopDirectory from './ShopDirectory';

export default function HomeClient(props: { shops: ShopDirectoryShop[] | null; city: string }) {
  const { t } = useI18n();
  return (
    <main className="container">
      <header className="header">
        <span className="brand">
          <span className="mark">C</span> ClothMarket
        </span>
        <nav className="links">
          <Link href="#shops">{t('nav.shops')}</Link>
          <Link href="/track">{t('nav.trackOrder')}</Link>
          <Link href="/account">{t('nav.account')}</Link>
          <LangToggle />
        </nav>
      </header>

      <section className="hero">
        <span className="eyebrow">{t('home.eyebrow')}</span>
        <h1>
          {t('home.title')} <em>{t('home.titleEm')}</em>
        </h1>
        <p>{t('home.subtitle')}</p>
        <Suspense fallback={<div className="sk sk-line" style={{ height: 48, maxWidth: 620, borderRadius: 999 }} />}>
          <MarketplaceSearch />
        </Suspense>
        <div className="chips">
          <Link className="chip" href="/?q=Lawn">{t('home.chipLawn')}</Link>
          <Link className="chip" href="/?q=Kameez">{t('home.chipKameez')}</Link>
          <Link className="chip" href="/?q=Shalwar">{t('home.chipShalwar')}</Link>
          <Link className="chip" href="/?q=Dupatta">{t('home.chipDupatta')}</Link>
          <Link className="chip" href="/?q=Eid">{t('home.chipEid')}</Link>
          <Link className="chip" href="/?max_price=200000">{t('home.chipUnder')}</Link>
        </div>
      </section>

      <section className="bento">
        <Link href="/?q=Eid" style={{ background: 'linear-gradient(135deg, #c73e57, #d65a71)' }}>
          <span className="tag">{t('home.bentoWeek')}</span>
          <strong>{t('home.bentoEid')}</strong>
          <span className="cta">{t('home.bentoCtaCollection')}</span>
        </Link>
        <Link href="/?q=Khadi&city=Karachi" style={{ background: 'linear-gradient(135deg, #b87414, #d48d25)' }}>
          <span className="tag">{t('home.bentoNew')}</span>
          <strong>{t('home.bentoKhadi')}</strong>
          <span className="cta">{t('home.bentoCtaExplore')}</span>
        </Link>
        <Link href="/?city=Lahore#shops" style={{ background: 'linear-gradient(135deg, #0e6f66, #1d8f84)' }}>
          <span className="tag">{t('home.bentoNear')}</span>
          <strong>{t('home.bentoLahore')}</strong>
          <span className="cta">{t('home.bentoCtaBrowse')}</span>
        </Link>
      </section>

      <div id="shops">
        <Suspense fallback={<p className="muted">{t('home.loadingShops')}</p>}>
          <ShopDirectory shops={props.shops} city={props.city} />
        </Suspense>
      </div>

      <section className="trust" id="about">
        <div className="item">
          <span className="ic">💵</span>
          <span><b>{t('home.trustCod')}</b><span className="small">{t('home.trustCodSub')}</span></span>
        </div>
        <div className="item">
          <span className="ic">📍</span>
          <span><b>{t('home.trustTrack')}</b><span className="small">{t('home.trustTrackSub')}</span></span>
        </div>
        <div className="item">
          <span className="ic">↩️</span>
          <span><b>{t('home.trustReturns')}</b><span className="small">{t('home.trustReturnsSub')}</span></span>
        </div>
      </section>

      <footer className="footer-site">
        <div className="col">
          <span className="brand" style={{ fontSize: 17 }}>
            <span className="mark">C</span> ClothMarket
          </span>
          <p>{t('home.footerTagline')}</p>
        </div>
        <div className="col">
          <b>{t('home.footerShoppers')}</b>
          <Link href="#shops">{t('nav.browseShops')}</Link>
          <Link href="/track">{t('nav.trackOrder')}</Link>
          <Link href="/account">{t('home.footerMyAccount')}</Link>
        </div>
        <div className="col">
          <b>{t('home.footerCategories')}</b>
          <Link href="/?q=Kameez">{t('home.chipKameez')}</Link>
          <Link href="/?q=Shalwar">{t('home.chipShalwar')}</Link>
          <Link href="/?q=Lawn">{t('home.chipLawn')}</Link>
        </div>
        <div className="col">
          <b>{t('home.footerPlatform')}</b>
          <Link href="#about">{t('home.footerHow')}</Link>
          <Link href="/track">{t('home.footerReturns')}</Link>
        </div>
      </footer>
    </main>
  );
}
