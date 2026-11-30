import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Regression guard for the storefront design tokens / a11y CSS rules.
// AUD-C1-022: text tokens must clear WCAG 2.1 AA (4.5:1) on their surfaces.
// AUD-C1-023/024: the focus-within and reduced-motion rules must survive.

const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
const homeSource = readFileSync(
  new URL('../app/components/HomeClient.tsx', import.meta.url),
  'utf8'
);

// SYS-UX-007: white 12-13px bento labels must clear WCAG AA on every gradient
// stop (the old #d48d25 stop was 2.75:1 and opacity made it worse).
const bentoStops = [
  ...homeSource.matchAll(/linear-gradient\(135deg,\s*(#[0-9a-fA-F]{6}),\s*(#[0-9a-fA-F]{6})\)/g)
].flatMap((m) => [m[1], m[2]]);

function token(name: string): string {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!match) throw new Error(`token --${name} not found`);
  return match[1];
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('globals.css token + a11y contracts', () => {
  it('secondary/error/success text tokens clear 4.5:1 (AUD-C1-022)', () => {
    const muted = token('muted');
    const danger = token('danger');
    const success = token('success');
    const bg = token('bg');
    const card = token('card');

    // .muted is used at 13px on the page background and cards.
    expect(contrast(muted, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(muted, card)).toBeGreaterThanOrEqual(4.5);
    // .error/.err render on cards; .ok renders on white checkout surfaces.
    expect(contrast(danger, card)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(danger, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(success, card)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(success, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('bento gradient stops clear 4.5:1 for white labels (SYS-UX-007)', () => {
    // Three banners × two stops.
    expect(bentoStops).toHaveLength(6);
    for (const stop of bentoStops) {
      expect(contrast(stop, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('bento tag/cta labels are not dimmed below full opacity (SYS-UX-007)', () => {
    expect(css).toMatch(/\.bento \.tag \{[^}]*font-size:\s*12px/);
    expect(css).not.toMatch(/\.bento \.tag \{[^}]*opacity:\s*\./);
    expect(css).not.toMatch(/\.bento span\.cta \{[^}]*opacity:\s*\./);
  });

  it('keeps a focus-within indicator on the search rows (AUD-C1-023)', () => {
    expect(css).toMatch(/\.search-row:focus-within\s*\{[^}]*border-color:\s*var\(--primary-strong\)/);
  });

  it('disables the skeleton pulse and hover transforms under reduced motion (AUD-C1-024)', () => {
    const block = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(block).not.toBeNull();
    const rules = block![1];
    expect(rules).toMatch(/\.sk\s*\{\s*animation:\s*none;/);
    expect(rules).toMatch(/\.card:hover/);
    expect(rules).toMatch(/\.bento a:hover/);
    expect(rules).toMatch(/transform:\s*none;/);
  });
});
