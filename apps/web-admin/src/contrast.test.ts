// adm-20 guard: the status tokens must keep >= 4.5:1 (WCAG AA) on their
// matching soft backgrounds AND on --bg/--surface, in BOTH themes. The
// .btn.warn face is covered too (review fix: the dark --warn override made
// white-on-#e8b45e 1.9:1 — the dark rule sets dark ink instead).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Resolve against the package dir (pnpm --filter) or the repo root.
const candidates = [
  resolve(process.cwd(), 'src/index.css'),
  resolve(process.cwd(), 'apps/web-admin/src/index.css')
];
const cssPath = candidates.find((p) => existsSync(p));
if (!cssPath) throw new Error('index.css not found from ' + process.cwd());
const css = readFileSync(cssPath, 'utf-8');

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
const DARK_THEME = { ...LIGHT, ...DARK };
const DARK_WARN_BTN = /\[data-theme='dark'\]\s*\.btn\.warn\s*\{\s*color:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1] ?? '';

describe('adm-20 contrast tokens', () => {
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

    it(`${themeName}: status tokens are >= 4.5:1 on softs, --bg and --surface`, () => {
      const pairs: Array<[string, string]> = [
        ['--success', '--success-soft'],
        ['--warn', '--warn-soft'],
        ['--danger', '--danger-soft'],
        ['--info', '--info-soft'],
        ['--success', '--bg'],
        ['--warn', '--bg'],
        ['--danger', '--bg'],
        ['--info', '--bg'],
        ['--success', '--surface'],
        ['--warn', '--surface'],
        ['--danger', '--surface'],
        ['--info', '--surface']
      ];
      for (const [fg, bg] of pairs) {
        expect(theme[fg], `${themeName} missing ${fg}`).toBeTruthy();
        expect(theme[bg], `${themeName} missing ${bg}`).toBeTruthy();
        const r = ratio(theme[fg], theme[bg]);
        expect(r, `${themeName} ${fg} on ${bg} = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it('light: white .btn.warn text on the --warn face is >= 4.5:1', () => {
    const r = ratio('#ffffff', LIGHT['--warn']);
    expect(r, `white on ${LIGHT['--warn']} = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
  });

  it('dark: the .btn.warn text override is >= 4.5:1 on the dark --warn face (no white-on-light regression)', () => {
    expect(DARK_WARN_BTN, 'missing [data-theme="dark"] .btn.warn color override').toBeTruthy();
    const r = ratio(DARK_WARN_BTN, DARK['--warn']);
    expect(r, `${DARK_WARN_BTN} on ${DARK['--warn']} = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
  });
});
