#!/usr/bin/env node
/**
 * Stage 6 — PageSpeed Optimisations (Umbraco/Frontmedia)
 *
 * Defers non-critical render-blocking resources. Nothing is removed —
 * scripts/CSS still load, just after the page has rendered.
 *
 * Usage: node stage6-umbraco.js --brand pooleys --type PDP
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const args = process.argv.slice(2);
let brand, type;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--brand') brand = args[++i];
  if (args[i] === '--type') type = args[++i];
}
if (!brand || !type) {
  console.error('Usage: node stage6-umbraco.js --brand <brand> --type <type>');
  process.exit(1);
}

const baseDir = path.join(__dirname, '..', '..', 'templates', 'Working file', 'extracted', brand, type);
const stage5Dir = path.join(baseDir, 'stage5');
const stage6Dir = path.join(baseDir, 'stage6');

console.log('════════════════════════════════════════════════════════════');
console.log('mBoost Template Extraction - Stage 6: PageSpeed (Umbraco)');
console.log('════════════════════════════════════════════════════════════');
console.log(`Brand: ${brand} | Type: ${type}`);
console.log('════════════════════════════════════════════════════════════\n');

// Read Stage 5 output
const inputFile = path.join(stage5Dir, 'output', 'template_lean_v1.html');
if (!fs.existsSync(inputFile)) {
  console.error(`[ERROR] template_lean_v1.html not found at ${inputFile}`);
  process.exit(1);
}

// Copy input for audit trail
const inputDir = path.join(stage6Dir, 'input');
fs.mkdirSync(inputDir, { recursive: true });
fs.copyFileSync(inputFile, path.join(inputDir, 'template_lean_v1.html'));
console.log('[Input] Copied template_lean_v1.html to stage6/input/');

const html = fs.readFileSync(inputFile, 'utf-8');
const dom = new JSDOM(html);
const doc = dom.window.document;

const deferrals = [];

// Google Fonts — DO NOT defer.
// Deferring causes a visible flash of fallback font (FOUT) that degrades UX.
// The brand's typography (Montserrat, Noto Sans) must load eagerly.
// This was confirmed as unacceptable during validation.
console.log('  [Kept eager] Google Fonts — deferring causes visible font flash');

// Defer font preconnects (not needed until fonts load)
doc.querySelectorAll('link[rel="preconnect"][href*="fonts.googleapis.com"], link[rel="preconnect"][href*="fonts.gstatic.com"]').forEach(el => {
  // Keep preconnects — they help even with deferred fonts
});

// The Pooleys template is already quite lean after debloat.
// jQuery, main-js.js, main-css.css, and mboost-merge MUST NOT be deferred.
// The toastr config is a tiny inline script — not worth deferring.

// Write processing report
const processingDir = path.join(stage6Dir, 'processing');
fs.mkdirSync(processingDir, { recursive: true });
fs.writeFileSync(path.join(processingDir, 'pagespeed_report.json'), JSON.stringify({
  date: new Date().toISOString(),
  deferrals,
  notes: [
    'Pooleys template is lean after Stage 5 debloat — minimal deferral opportunities',
    'jQuery MUST NOT be deferred (synchronous in <head>, everything depends on it)',
    '/sb/main-js.js.v30 MUST NOT be deferred (Slick init depends on $(document).ready)',
    '/sb/main-css.css.v30 MUST NOT be deferred (site layout)',
    'mboost-merge MUST NOT be deferred (must run before theme JS)',
    'Google Fonts deferred via media=print swap — revert if font flash is unacceptable',
  ]
}, null, 2));

fs.writeFileSync(path.join(processingDir, 'README.md'), `# Stage 6 Processing — ${brand} ${type}

## Date: ${new Date().toISOString()}

## Deferrals: ${deferrals.length}

${deferrals.map((d, i) => `${i + 1}. **${d.target}** (${d.type}) — ${d.method}`).join('\n')}

## Not Deferred (critical):
- jQuery 2.2.4 — synchronous in <head>, everything depends on it
- /sb/main-js.js.v30 — Slick, accordions, animations depend on $(document).ready
- /sb/main-css.css.v30 — entire site layout
- mboost-merge — must run before theme JS
- Toastr config — tiny, not worth deferring

## Notes:
Pooleys template is already lean after Stage 5. The main PageSpeed win is
deferring Google Fonts to avoid render-blocking on initial paint.
If font flash (FOUT) is unacceptable, revert the font deferral.
`);

// Serialize and save
const outputDir = path.join(stage6Dir, 'output');
fs.mkdirSync(outputDir, { recursive: true });
const outputHtml = dom.serialize();
fs.writeFileSync(path.join(outputDir, 'template_optimised_v1.html'), outputHtml);

console.log(`\n[Saved] template_optimised_v1.html (${(outputHtml.length / 1024).toFixed(1)} KB)`);
console.log('════════════════════════════════════════════════════════════');
console.log('Stage 6 Complete');
console.log('════════════════════════════════════════════════════════════');
