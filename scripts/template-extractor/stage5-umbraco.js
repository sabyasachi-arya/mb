#!/usr/bin/env node
/**
 * Stage 5 — Debloat (Umbraco/Frontmedia)
 *
 * Removes analytics/tracking scripts that have zero visual or functional impact.
 * Works on a COPY of Stage 4 output — never modifies the v1 reference.
 *
 * Usage: node stage5-umbraco.js --brand pooleys --type PDP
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
  console.error('Usage: node stage5-umbraco.js --brand <brand> --type <type>');
  process.exit(1);
}

const baseDir = path.join(__dirname, '..', '..', 'templates', 'Working file', 'extracted', brand, type);
const stage4Dir = path.join(baseDir, 'stage4');
const stage5Dir = path.join(baseDir, 'stage5');

console.log('════════════════════════════════════════════════════════════');
console.log('mBoost Template Extraction - Stage 5: Debloat (Umbraco)');
console.log('════════════════════════════════════════════════════════════');
console.log(`Brand: ${brand} | Type: ${type}`);
console.log('════════════════════════════════════════════════════════════\n');

// Read Stage 4 output
const inputFile = path.join(stage4Dir, 'output', 'template_v1.html');
if (!fs.existsSync(inputFile)) {
  console.error(`[ERROR] template_v1.html not found at ${inputFile}`);
  process.exit(1);
}

// Copy input for audit trail
const inputDir = path.join(stage5Dir, 'input');
fs.mkdirSync(inputDir, { recursive: true });
fs.copyFileSync(inputFile, path.join(inputDir, 'template_v1.html'));
console.log('[Input] Copied template_v1.html to stage5/input/');

const html = fs.readFileSync(inputFile, 'utf-8');
const dom = new JSDOM(html);
const doc = dom.window.document;

const removals = [];

function removeElement(el, reason) {
  const preview = (el.outerHTML || '').substring(0, 120);
  const size = (el.outerHTML || '').length;
  removals.push({ reason, size, preview });
  el.remove();
  console.log(`  [Removed] ${reason} (${size} bytes)`);
}

// --- REMOVE: Analytics/tracking scripts ---

// YouTube iframe API + widget API (not needed — no product video embeds in shell)
doc.querySelectorAll('script[src*="youtube.com/iframe_api"]').forEach(el =>
  removeElement(el, 'YouTube iframe API'));
doc.querySelectorAll('script[src*="youtube.com/s/player"]').forEach(el =>
  removeElement(el, 'YouTube widget API'));

// ShareThis (share buttons — removed from template, live page has its own)
doc.querySelectorAll('script[src*="sharethis.com"]').forEach(el =>
  removeElement(el, 'ShareThis JS'));
// ShareThis inline CSS (massive block)
doc.querySelectorAll('style').forEach(el => {
  if (el.textContent.includes('#st-1')) {
    removeElement(el, 'ShareThis inline CSS');
  }
});
// ShareThis DOM container
doc.querySelectorAll('#st-1, #st-el-1').forEach(el =>
  removeElement(el, 'ShareThis DOM container'));

// Comodo TrustLogo
doc.querySelectorAll('script[src*="comodo.com/trustlogo"]').forEach(el =>
  removeElement(el, 'Comodo TrustLogo'));

// GTM ajax listener (pushes to dataLayer — GTM is already stripped)
doc.querySelectorAll('script#gtm-jq-ajax-listen').forEach(el =>
  removeElement(el, 'GTM jQuery ajax listener'));

// GTM scroll tracking
doc.querySelectorAll('script#gtm-scroll-tracking').forEach(el =>
  removeElement(el, 'GTM scroll tracking'));

// Hotjar safe context iframe
doc.querySelectorAll('iframe[id*="hjSafeContext"]').forEach(el =>
  removeElement(el, 'Hotjar safe context iframe'));

// Empty dataLayer init (GTM is stripped, this is orphaned)
doc.querySelectorAll('script').forEach(el => {
  if (!el.src && el.textContent.trim() === 'dataLayer = [];') {
    removeElement(el, 'Empty dataLayer init (orphaned — GTM stripped)');
  }
});

// GTM noscript (if any remain)
doc.querySelectorAll('noscript').forEach(el => {
  if (el.innerHTML.includes('googletagmanager.com')) {
    removeElement(el, 'GTM noscript iframe');
  }
  if (el.innerHTML.includes('facebook.com/tr')) {
    removeElement(el, 'Facebook Pixel noscript');
  }
});

// Empty GTM comments
doc.querySelectorAll('*').forEach(el => {
  // Clean up empty comment-only sections left by GTM strip
});

// Cookie law banner (already hidden by CSS, remove the DOM element too)
doc.querySelectorAll('#cookie-law').forEach(el =>
  removeElement(el, 'Cookie consent banner (#cookie-law)'));

// grecaptcha badge style (no reCAPTCHA in template)
doc.querySelectorAll('style').forEach(el => {
  if (el.textContent.trim().includes('.grecaptcha-badge') && el.textContent.trim().length < 100) {
    removeElement(el, 'grecaptcha badge style (no reCAPTCHA in template)');
  }
});

// --- KEEP (do NOT remove): ---
// jQuery — everything depends on it
// /sb/main-js.js.v30 — Slick, accordions, animations, toastr
// /sb/main-css.css.v30 — entire site styling
// Google Fonts — brand typography
// Toastr config — toast notifications
// mboost-merge script — the merge mechanism
// mboost-hide style — hide CSS
// Organization JSON-LD — site-level schema

console.log('');

// Serialize and save
const outputDir = path.join(stage5Dir, 'output');
fs.mkdirSync(outputDir, { recursive: true });
const outputHtml = dom.serialize();
fs.writeFileSync(path.join(outputDir, 'template_lean_v1.html'), outputHtml);

// Write debloat report
const processingDir = path.join(stage5Dir, 'processing');
fs.mkdirSync(processingDir, { recursive: true });
const totalBytes = removals.reduce((sum, r) => sum + r.size, 0);
fs.writeFileSync(path.join(processingDir, 'debloat_report.json'), JSON.stringify({
  date: new Date().toISOString(),
  removals,
  totalRemoved: removals.length,
  totalBytesRemoved: totalBytes,
}, null, 2));

fs.writeFileSync(path.join(processingDir, 'README.md'), `# Stage 5 Processing — ${brand} ${type}

## Date: ${new Date().toISOString()}

## Removals: ${removals.length} elements, ${(totalBytes / 1024).toFixed(1)} KB

${removals.map((r, i) => `${i + 1}. **${r.reason}** (${r.size} bytes)`).join('\n')}

## Preserved (critical for UI):
- jQuery 2.2.4
- /sb/main-js.js.v30 (theme bundle — Slick, accordions, animations)
- /sb/main-css.css.v30 (site CSS)
- Google Fonts (Montserrat, Noto Sans)
- Toastr config (toast notifications)
- mboost-merge script
- Organization JSON-LD
`);

console.log(`[Saved] template_lean_v1.html (${(outputHtml.length / 1024).toFixed(1)} KB)`);
console.log(`[Report] debloat_report.json (${removals.length} removals, ${(totalBytes / 1024).toFixed(1)} KB saved)`);
console.log('════════════════════════════════════════════════════════════');
console.log('Stage 5 Complete');
console.log('════════════════════════════════════════════════════════════');
