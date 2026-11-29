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
