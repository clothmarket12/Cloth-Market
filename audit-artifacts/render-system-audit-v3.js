// render-system-audit-v3.js — offline self-contained HTML report generator for
// the v3 FULL PLATFORM TECHNICAL AUDIT (19 sections, 6 matrices, phases 0-6,
// exact final totals, verdict). Usage:
//   node audit-artifacts/render-system-audit-v3.js <result.json> <title> <out.html>
import { readFileSync, writeFileSync } from 'node:fs';

const [, , inPath, title, outPath] = process.argv;
if (!inPath || !outPath) {
  console.error('usage: node render-system-audit-v3.js <result.json> <title> <out.html>');
  process.exit(1);
}

const d = JSON.parse(readFileSync(inPath, 'utf8'));

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const sevBadge = (s) => {
  const c = { Critical: '#8b0000', High: '#c73e57', Medium: '#b87414', Low: '#0e6f66' }[s] || '#555';
  return `<span style="background:${c};color:#fff;padding:2px 8px;border-radius:4px;font-size:12px">${esc(s)}</span>`;
};
const clsBadge = (s) => {
  const c = { 'Confirmed Issue': '#b00020', 'Potential Risk / Requires Validation': '#6b7280' }[s] || '#555';
  return `<span style="background:${c};color:#fff;padding:2px 8px;border-radius:4px;font-size:12px">${esc(s)}</span>`;
};
// Remediation status badge (SYS5 report stamping, 2026-12-04).
const fixBadge = (s) => {
  if (!s) return '';
  const c = {
    FIXED: '#0e6f66',
    'FIXED (runtime proof pending hosted CI)': '#0e6f66',
    PARTIAL: '#b87414',
    'DOCUMENTED DECISION': '#6b7280'
  }[s] || '#555';
  return `<span style="background:${c};color:#fff;padding:2px 8px;border-radius:4px;font-size:12px">${esc(s)}</span>`;
};

const F = d.findings ?? [];
const bySev = (s) => F.filter((f) => f.severity === s).length;
const byCat = (re) => F.filter((f) => re.test(f.category)).length;
const byFix = (s) => F.filter((f) => f.fixStatus === s).length;

const sections = [
  ['1. Executive Summary', d.executiveSummary],
  ['2. Critical & High Issues', d.sections.criticalHigh],
  ['3. Bugs & Crashes', d.sections.bugsCrashes],
  ['4. Broken/Dead/Wrong Workflows', d.sections.brokenWorkflows],
  ['5. Dead Code/Features/Routes/Links', d.sections.deadCode],
  ['6. Missing Features & Workflow Gaps', d.sections.missingFeatures],
  ['7. Mobile ↔ Website ↔ Admin ↔ API Conflicts', d.sections.crossPlatformConflicts],
  ['8. Authentication/RBAC/Security Findings', d.sections.authSecurity],
  ['9. API & Database Findings', d.sections.apiDatabase],
  ['10. Data Integrity & State Management Findings', d.sections.dataIntegrity],
  ['11. Performance & Scalability Findings', d.sections.performance],
  ['12. Offline/Sync/Lifecycle Findings', d.sections.offlineSync],
  ['13. UX/UI & Accessibility Findings', d.sections.uxA11y],
  ['14. SEO/Web Findings', d.sections.seo],
  ['15. Testing Gaps', d.sections.testingGaps],
  ['16. Architecture & Technical Debt', d.sections.architectureDebt],
  ['17. Design/UX Optimizations', d.sections.designOptimizations],
  ['18. Feature Optimizations', d.sections.featureOptimizations],
  ['19. Recommended Remediation Roadmap', d.sections.roadmap],
];

const matrixDefs = [
  ['1. Feature Matrix', d.matrices.feature],
  ['2. Workflow Matrix', d.matrices.workflow],
  ['3. API Matrix', d.matrices.api],
  ['4. Permission Matrix', d.matrices.permission],
  ['5. Entity/State Matrix', d.matrices.entityState],
  ['6. Cross-System Consistency Matrix', d.matrices.crossSystem],
];

function matrixTable(rows) {
  if (!rows?.length) return '<p class="muted">No rows.</p>';
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  let html = '<div class="tablewrap"><table><thead><tr>';
  for (const k of keys) html += `<th>${esc(k)}</th>`;
  html += '</tr></thead><tbody>';
  for (const r of rows) {
    html += '<tr>';
    for (const k of keys) html += `<td>${esc(r[k])}</td>`;
    html += '</tr>';
  }
  return html + '</tbody></table></div>';
}

function findingCard(f) {
  return `<div class="finding" id="${esc(f.id)}">
    <div class="fhead">${sevBadge(f.severity)} ${clsBadge(f.classification)} ${fixBadge(f.fixStatus)}
      <b>${esc(f.id)}</b> — ${esc(f.category)} <span class="plat">${esc(f.platform)}</span></div>
    <div class="fbody">
      <p><b>Location:</b> ${esc(f.location)}</p>
      <p><b>Problem:</b> ${esc(f.problem)}</p>
      <p><b>Evidence:</b> ${esc(f.evidence)}</p>
      <p><b>Impact:</b> ${esc(f.impact)}</p>
      <p><b>Root Cause:</b> ${esc(f.rootCause)}</p>
      <p><b>Recommendation:</b> ${esc(f.recommendation)}</p>
    </div>
  </div>`;
}

const t = d.totals;
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --ink:#1f2430; --mut:#667; --line:#e3e6ec; --acc:#0e6f66; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#14171d; --card:#1d2129; --ink:#e8eaf0; --mut:#9aa3b2; --line:#2a303b; }
  }
  * { box-sizing:border-box; }
  body { margin:0; font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif; background:var(--bg); color:var(--ink); line-height:1.5; }
  .wrap { max-width:1080px; margin:0 auto; padding:24px 20px 80px; }
  h1 { font-size:26px; margin:0 0 4px; }
  h2 { font-size:20px; margin:34px 0 10px; border-bottom:2px solid var(--acc); padding-bottom:6px; }
  h3 { font-size:16px; margin:18px 0 6px; }
  .sub { color:var(--mut); margin-bottom:18px; }
  .kpis { display:flex; flex-wrap:wrap; gap:10px; margin:18px 0; }
  .kpi { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:10px 14px; min-width:110px; }
  .kpi b { font-size:22px; display:block; }
  .verdict { background:var(--card); border:1px solid var(--line); border-left:4px solid var(--acc); border-radius:8px; padding:12px 16px; margin:14px 0; }
  .section { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:14px 18px; margin:10px 0; white-space:pre-wrap; }
  .finding { background:var(--card); border:1px solid var(--line); border-radius:8px; margin:12px 0; overflow:hidden; }
  .fhead { background:rgba(14,111,102,.08); padding:10px 14px; font-size:14px; display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .fbody { padding:10px 14px; font-size:13.5px; }
  .fbody p { margin:6px 0; }
  .plat { color:var(--mut); font-size:12px; }
  .tablewrap { overflow-x:auto; background:var(--card); border:1px solid var(--line); border-radius:8px; margin:10px 0; }
  table { border-collapse:collapse; width:100%; font-size:12.5px; }
  th, td { border:1px solid var(--line); padding:6px 8px; text-align:left; vertical-align:top; }
  th { background:rgba(14,111,102,.08); }
  .muted { color:var(--mut); }
  .totals-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(180px,1fr)); gap:8px; margin:14px 0; }
  .totals-grid div { background:var(--card); border:1px solid var(--line); border-radius:6px; padding:8px 12px; }
</style>
</head>
<body>
<div class="wrap">
  <h1>${esc(title)}</h1>
  <div class="sub">Offline audit artifact · ${esc(d.verdict.split('.')[0])} · generated from audit-artifacts/system-findings-v3.json</div>

  <div class="kpis">
    <div class="kpi"><b>${t.critical}</b>Critical</div>
    <div class="kpi"><b>${t.high}</b>High</div>
    <div class="kpi"><b>${t.medium}</b>Medium</div>
    <div class="kpi"><b>${t.low}</b>Low</div>
    <div class="kpi"><b>${F.length}</b>Total</div>
  </div>

  <div class="kpis">
    <div class="kpi"><b>${byFix('FIXED') + byFix('FIXED (runtime proof pending hosted CI)')}</b>FIXED</div>
    <div class="kpi"><b>${byFix('PARTIAL')}</b>Partial</div>
    <div class="kpi"><b>${byFix('DOCUMENTED DECISION')}</b>Documented decision</div>
  </div>

  <div class="verdict"><b>Audit coverage:</b> ${esc(d.verdict)}</div>

  <h2>FINAL SUMMARY</h2>
  <div class="totals-grid">
    <div><b>Critical:</b> ${t.critical}</div><div><b>High:</b> ${t.high}</div>
    <div><b>Medium:</b> ${t.medium}</div><div><b>Low:</b> ${t.low}</div>
    <div><b>Broken Workflows:</b> ${t.brokenWorkflows}</div><div><b>Dead Workflows:</b> ${t.deadWorkflows}</div>
    <div><b>Dead Features/Code:</b> ${t.deadFeaturesCode}</div><div><b>Dead Links/Routes/Screens:</b> ${t.deadLinksRoutesScreens}</div>
    <div><b>Missing Features:</b> ${t.missingFeatures}</div><div><b>API Issues:</b> ${t.apiIssues}</div>
    <div><b>Data Issues:</b> ${t.dataIssues}</div><div><b>Security Issues:</b> ${t.securityIssues}</div>
    <div><b>Performance Issues:</b> ${t.performanceIssues}</div><div><b>Cross-System Conflicts:</b> ${t.crossSystemConflicts}</div>
    <div><b>Testing Gaps:</b> ${t.testingGaps}</div>
  </div>

  <h2>REQUIRED MATRICES</h2>
  ${matrixDefs.map(([name, rows]) => `<h3>${esc(name)}</h3>${matrixTable(rows)}`).join('\n')}

  <h2>FINAL REPORT</h2>
  ${sections.map(([name, body]) => `<h3>${esc(name)}</h3><div class="section">${esc(body)}</div>`).join('\n')}

  <h2>REMEDIATION PRIORITY</h2>
  ${[['Phase 0 — Critical / Production Blocking', d.phases.phase0], ['Phase 1 — Stability', d.phases.phase1], ['Phase 2 — Completeness', d.phases.phase2], ['Phase 3 — Consistency', d.phases.phase3], ['Phase 4 — Performance & Scalability', d.phases.phase4], ['Phase 5 — UX/Design Optimization', d.phases.phase5], ['Phase 6 — Technical Debt & Refactoring', d.phases.phase6]]
    .map(([name, body]) => `<h3>${esc(name)}</h3><div class="section">${esc(body)}</div>`).join('\n')}

  <h2>ALL FINDINGS (${F.length})</h2>
  ${F.map(findingCard).join('\n')}
</div>
</body>
</html>`;

writeFileSync(outPath, html, 'utf8');
console.log('wrote ' + outPath + ' (' + html.length + ' bytes, ' + F.length + ' findings)');
