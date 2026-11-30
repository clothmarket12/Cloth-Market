// cms-004 contract: after `next build`, /[locale]/s/[slug] must have static or
// ISR output. Fully dynamic pages appear in neither map.
const fs = require('fs');
const path = require('path');
const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.next', 'prerender-manifest.json'), 'utf8'));
const prerendered = Object.keys(m.routes || {}).some((r) => /^\/(en|ur)\/s\/[^/]+$/.test(r));
const isr = Object.keys(m.dynamicRoutes || {}).some((r) => /\/s\/\[slug\]$/.test(r));
if (!prerendered && !isr) {
  console.error('cms-004: /[locale]/s/[slug] has no static/ISR output in prerender-manifest.json');
  process.exit(1);
}
console.log(
  prerendered
    ? 'cms-004 ok: /[locale]/s/* prerendered at build'
    : 'cms-004 ok: /[locale]/s/[slug] on-demand ISR (API down at build)'
);

// SYS-SF-002: alternatesFor now emits absolute language URLs, so Next must
// render <link rel="alternate" hreflang="ur|x-default"> into the HTML. Prove it
// from an actual prerendered static page (track/account always prerender).
function findPrerenderedHtml() {
  const candidates = [
    path.join(__dirname, '..', '.next', 'server', 'app', 'en', 'track.html'),
    path.join(__dirname, '..', '.next', 'server', 'app', 'en', 'account.html'),
    path.join(__dirname, '..', '.next', 'server', 'app', 'en.html')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const htmlPath = findPrerenderedHtml();
if (!htmlPath) {
  console.error('SYS-SF-002: no prerendered static HTML found to verify alternates.languages');
  process.exit(1);
}
const html = fs.readFileSync(htmlPath, 'utf8');
for (const hreflang of ['ur', 'x-default']) {
  // Next 16 serialises the attribute as hrefLang; HTML attribute names are
  // case-insensitive, so match either spelling.
  const tag = new RegExp(
    `<link[^>]*rel="alternate"[^>]*hrefLang="${hreflang}"|<link[^>]*hrefLang="${hreflang}"[^>]*rel="alternate"`,
    'i'
  );
  if (!tag.test(html)) {
    console.error(
      `SYS-SF-002: prerendered ${path.basename(htmlPath)} is missing rel="alternate" hreflang="${hreflang}"`
    );
    process.exit(1);
  }
}
console.log(`SYS-SF-002 ok: ${path.basename(htmlPath)} carries alternate hreflang ur + x-default`);

