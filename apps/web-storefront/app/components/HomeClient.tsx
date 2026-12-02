'use client';

import LocaleLink from '@/app/components/LocaleLink';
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
          <LocaleLink href="#shops">{t('nav.shops')}</LocaleLink>
          <LocaleLink href="/track">{t('nav.trackOrder')}</LocaleLink>
          <LocaleLink href="/account">{t('nav.account')}</LocaleLink>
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
          <LocaleLink className="chip" href="/?q=Lawn">{t('home.chipLawn')}</LocaleLink>
          <LocaleLink className="chip" href="/?q=Kameez">{t('home.chipKameez')}</LocaleLink>
          <LocaleLink className="chip" href="/?q=Shalwar">{t('home.chipShalwar')}</LocaleLink>
          <LocaleLink className="chip" href="/?q=Dupatta">{t('home.chipDupatta')}</LocaleLink>
          <LocaleLink className="chip" href="/?q=Eid">{t('home.chipEid')}</LocaleLink>
          <LocaleLink className="chip" href="/?max_price=200000">{t('home.chipUnder')}</LocaleLink>
        </div>
      </section>

      <section className="bento">
        {/* SYS-UX-007: stops darkened so 12-13px white labels clear 4.5:1
            (no opacity on .tag/.cta). Checked by lib/globals-css.test.ts. */}
        <LocaleLink href="/?q=Eid" style={{ background: 'linear-gradient(135deg, #a82e45, #b6425a)' }}>
          <span className="tag">{t('home.bentoWeek')}</span>
          <strong>{t('home.bentoEid')}</strong>
          <span className="cta">{t('home.bentoCtaCollection')}</span>
        </LocaleLink>
        <LocaleLink href="/?q=Khadi&city=Karachi" style={{ background: 'linear-gradient(135deg, #7a4c08, #94600f)' }}>
          <span className="tag">{t('home.bentoNew')}</span>
          <strong>{t('home.bentoKhadi')}</strong>
          <span className="cta">{t('home.bentoCtaExplore')}</span>
        </LocaleLink>
        <LocaleLink href="/?city=Lahore#shops" style={{ background: 'linear-gradient(135deg, #0a544e, #0c6058)' }}>
          <span className="tag">{t('home.bentoNear')}</span>
          <strong>{t('home.bentoLahore')}</strong>
          <span className="cta">{t('home.bentoCtaBrowse')}</span>
        </LocaleLink>
      </section>

      <div id="shops">
        {/* cms-008/tier4 SSR contract: NO Suspense boundary here — when the
            boundary resolves after the first streamed flush, React ships the
            content inside a hidden <template> that an inline script swaps
            into place; with JavaScript disabled that swap never runs and the
            directory link stays hidden forever (CI-only race: resolves
            before the flush on fast machines, after it under load).
            ShopDirectory is a plain client component consuming seeded props
            (page.tsx awaits serverFetchShops before render), so the boundary
            only duplicated its internal loading state. */}
        <ShopDirectory shops={props.shops} city={props.city} />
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
          <LocaleLink href="#shops">{t('nav.browseShops')}</LocaleLink>
          <LocaleLink href="/track">{t('nav.trackOrder')}</LocaleLink>
          <LocaleLink href="/account">{t('home.footerMyAccount')}</LocaleLink>
        </div>
        <div className="col">
          <b>{t('home.footerCategories')}</b>
          <LocaleLink href="/?q=Kameez">{t('home.chipKameez')}</LocaleLink>
          <LocaleLink href="/?q=Shalwar">{t('home.chipShalwar')}</LocaleLink>
          <LocaleLink href="/?q=Lawn">{t('home.chipLawn')}</LocaleLink>
        </div>
        <div className="col">
          <b>{t('home.footerPlatform')}</b>
          <LocaleLink href="#about">{t('home.footerHow')}</LocaleLink>
          <LocaleLink href="/track">{t('home.footerReturns')}</LocaleLink>
        </div>
      </footer>
    </main>
  );
}
