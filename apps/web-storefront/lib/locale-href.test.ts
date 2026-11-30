import { describe, expect, it } from 'vitest';
import { localeSwitchHref, localizeHref } from './locale-href';

// AUD-C3-016: every internal Link/href must resolve under the active locale so
// navigation from /ur stays on /ur (the /en proxy rewrite only covers legacy
// external/crawler URLs).
describe('localizeHref (AUD-C3-016)', () => {
  it('prefixes root and nested internal paths with the current locale', () => {
    expect(localizeHref('en', '/')).toBe('/en');
    expect(localizeHref('ur', '/')).toBe('/ur');
    expect(localizeHref('en', '/track')).toBe('/en/track');
    expect(localizeHref('ur', '/account')).toBe('/ur/account');
    expect(localizeHref('ur', '/s/my-shop/p/p1')).toBe('/ur/s/my-shop/p/p1');
    expect(localizeHref('ur', '/s/my-shop?x=1#top')).toBe('/ur/s/my-shop?x=1#top');
  });

  it('normalizes root query/hash targets without a double slash', () => {
    expect(localizeHref('en', '/?q=Lawn')).toBe('/en?q=Lawn');
    expect(localizeHref('ur', '/?q=Lawn&city=Karachi')).toBe('/ur?q=Lawn&city=Karachi');
    expect(localizeHref('ur', '/#shops')).toBe('/ur#shops');
    expect(localizeHref('en', '/?city=Lahore#shops')).toBe('/en?city=Lahore#shops');
  });

  it('leaves same-page anchors and external/absolute URLs untouched', () => {
    expect(localizeHref('ur', '#shops')).toBe('#shops');
    expect(localizeHref('ur', '#about')).toBe('#about');
    expect(localizeHref('en', 'https://example.com/x')).toBe('https://example.com/x');
    expect(localizeHref('en', '//cdn.example.com/x')).toBe('//cdn.example.com/x');
    expect(localizeHref('en', 'mailto:a@b.c')).toBe('mailto:a@b.c');
  });

  it('does not double-prefix hrefs that are already localized', () => {
    expect(localizeHref('en', '/en/track')).toBe('/en/track');
    expect(localizeHref('ur', '/ur/track')).toBe('/ur/track');
    expect(localizeHref('en', '/en?q=Lawn')).toBe('/en?q=Lawn');
    // A path that merely starts with the letters is still prefixed.
    expect(localizeHref('ur', '/english')).toBe('/ur/english');
  });
});

// AUD-C4-017: the EN/UR toggle must keep the URL fragment (homepage #shops /
// #about anchors) as well as the path and query.
describe('localeSwitchHref (AUD-C4-017)', () => {
  it('swaps the locale prefix while preserving query and hash', () => {
    // Root path keeps its pre-existing trailing-slash normalization.
    expect(localeSwitchHref('ur', '/en', '?city=Lahore', '#shops')).toBe('/ur/?city=Lahore#shops');
    expect(localeSwitchHref('en', '/ur', '', '#about')).toBe('/en/#about');
    expect(localeSwitchHref('ur', '/en/s/my-shop', '?q=Lawn', '#top')).toBe(
      '/ur/s/my-shop?q=Lawn#top'
    );
  });

  it('normalizes a bare locale root to the new locale root', () => {
    expect(localeSwitchHref('ur', '/en', '', '')).toBe('/ur/');
    expect(localeSwitchHref('en', '/ur', '', '')).toBe('/en/');
    expect(localeSwitchHref('ur', '/en/', '', '')).toBe('/ur/');
  });

  it('strips a locale-looking path only at the segment boundary', () => {
    expect(localeSwitchHref('en', '/enmore/shop', '', '')).toBe('/en/enmore/shop');
    expect(localeSwitchHref('ur', '/s/my-shop', '', '')).toBe('/ur/s/my-shop');
  });
});
