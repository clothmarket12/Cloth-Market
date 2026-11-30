// dash-19 guard: the status TEXT tokens must keep >= 4.5:1 (WCAG AA) on
// their matching soft backgrounds and on the page background, in BOTH themes.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Resolve against the package dir (pnpm --filter) or the repo root.
const candidates = [
  resolve(process.cwd(), 'src/index.css'),
  resolve(process.cwd(), 'apps/web-dashboard/src/index.css')
];
const cssPath = candidates.find((p) => existsSync(p));
if (!cssPath) throw new Error('index.css not found from ' + process.cwd());
const css = readFileSync(cssPath, 'utf-8');

/** Extract a custom-property block ({ token: value }) for a given selector. */
function tokensFor(selector: string): Record<string, string> {
  const re = new RegExp(selector + '\\s*\\{([^}]*)\\}');
  const match = re.exec(css);
  expect(match, `missing block for ${selector}`).toBeTruthy();
  const tokens: Record<string, string> = {};
  for (const [, name, value] of match![1].matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)) {
    tokens['--' + name] = value;
  }
  return tokens;
}

/** WCAG 2.x relative luminance for a #rrggbb hex string. */
function luminance(hex: string): number {
  const channel = (i: number): number => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function ratio(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const LIGHT = tokensFor(':root');
const DARK = tokensFor("\\[data-theme='dark'\\]");

// :root contains the light tokens; the dark block overrides bg/soft/text.
const DARK_THEME = { ...LIGHT, ...DARK };

describe('dash-19 contrast tokens', () => {
  for (const [themeName, theme] of [
    ['light', LIGHT],
    ['dark', DARK_THEME]
  ] as const) {
    // UX-008: secondary text (13px .muted, 12px table headers, timestamps)
    // must stay AA on every neutral surface in BOTH themes.
    it(`${themeName}: --muted is >= 4.5:1 on --bg, --surface and --surface-2`, () => {
      for (const bg of ['--bg', '--surface', '--surface-2']) {
        expect(theme['--muted'], `${themeName} missing --muted`).toBeTruthy();
        expect(theme[bg], `${themeName} missing ${bg}`).toBeTruthy();
        const r = ratio(theme['--muted'], theme[bg]);
        expect(r, `${themeName} --muted on ${bg} = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`${themeName}: text tokens are >= 4.5:1 on their soft backgrounds and on --bg`, () => {
      const pairs: Array<[string, string]> = [
        ['--success-text', '--success-soft'],
        ['--warn-text', '--warn-soft'],
        ['--danger-text', '--danger-soft'],
        ['--info-text', '--info-soft'],
        ['--danger-text', '--bg'],
        ['--success-text', '--bg']
      ];
      for (const [fg, bg] of pairs) {
        expect(theme[fg], `${themeName} missing ${fg}`).toBeTruthy();
        expect(theme[bg], `${themeName} missing ${bg}`).toBeTruthy();
        const r = ratio(theme[fg], theme[bg]);
        expect(r, `${themeName} ${fg} on ${bg} = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
