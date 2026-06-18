#!/usr/bin/env node
/**
 * Stage 7 — mBoost Content Infrastructure (Umbraco/Frontmedia)
 *
 * Adds mBoost content slots, GA4 tracking, and mboost.js to the optimised template.
 * All slots are placed OUTSIDE article.wrap.content (merge replaces its innerHTML).
 *
 * Usage: node stage7-umbraco.js --brand pooleys --type PDP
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
  console.error('Usage: node stage7-umbraco.js --brand <brand> --type <type>');
  process.exit(1);
}

const baseDir = path.join(__dirname, '..', '..', 'templates', 'Working file', 'extracted', brand, type);
const stage6Dir = path.join(baseDir, 'stage6');
const stage7Dir = path.join(baseDir, 'stage7');

// Read GA4 ID from manifest
const manifest = JSON.parse(fs.readFileSync(path.join(baseDir, 'manifest.json'), 'utf-8'));
const ga4Id = manifest.ga4MeasurementId || 'G-7CCQ47TNB1'; // Pooleys GA4 ID

console.log('════════════════════════════════════════════════════════════');
console.log('mBoost Template Extraction - Stage 7: mBoost Infrastructure (Umbraco)');
console.log('════════════════════════════════════════════════════════════');
console.log(`Brand: ${brand} | Type: ${type} | GA4: ${ga4Id}`);
console.log('════════════════════════════════════════════════════════════\n');

// Read Stage 6 output
const inputFile = path.join(stage6Dir, 'output', 'template_optimised_v1.html');
if (!fs.existsSync(inputFile)) {
  console.error(`[ERROR] template_optimised_v1.html not found at ${inputFile}`);
  process.exit(1);
}

// Copy input for audit trail
const inputDir = path.join(stage7Dir, 'input');
fs.mkdirSync(inputDir, { recursive: true });
fs.copyFileSync(inputFile, path.join(inputDir, 'template_optimised_v1.html'));
console.log('[Input] Copied template_optimised_v1.html to stage7/input/');

const html = fs.readFileSync(inputFile, 'utf-8');
const dom = new JSDOM(html);
const doc = dom.window.document;

const additions = [];

// 1. Add styles.css link in <head>
const stylesLink = doc.createElement('link');
stylesLink.setAttribute('rel', 'stylesheet');
stylesLink.setAttribute('href', 'styles.css');
doc.head.appendChild(stylesLink);
additions.push('Added <link rel="stylesheet" href="styles.css"> in <head>');
console.log('[Stage 7] Added styles.css link');

// 2. Add GA4 tracking with mBoost parameter capture
const ga4Script1 = doc.createElement('script');
ga4Script1.setAttribute('async', '');
ga4Script1.setAttribute('src', `https://www.googletagmanager.com/gtag/js?id=${ga4Id}`);

const ga4Script2 = doc.createElement('script');
ga4Script2.textContent = `
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', '${ga4Id}', { send_page_view: false });
  (function() {
    function getParam(n) { return new URLSearchParams(location.search).get(n); }
    var p = { mbc: getParam('mbc'), pmb: getParam('pmb'), mbid: getParam('mbid'), mb_sid: getParam('mb_sid') };
    Object.keys(p).forEach(function(k) { if (!p[k]) delete p[k]; });
    if (Object.keys(p).length) gtag('event', 'page_view', p);
  })();
`;

// Insert GA4 after the mboost-hide style in <head>
const mboostHide = doc.querySelector('#mboost-hide');
if (mboostHide) {
  mboostHide.after(ga4Script2);
  mboostHide.after(ga4Script1);
  // Add comment before GA4
  const ga4Comment = doc.createComment(' Google tag (gtag.js) — mBoost ');
  ga4Script1.before(ga4Comment);
} else {
  doc.head.appendChild(ga4Script1);
  doc.head.appendChild(ga4Script2);
}
additions.push(`Added GA4 tracking (${ga4Id}) with mBoost parameter capture`);
console.log(`[Stage 7] Added GA4 tracking (${ga4Id})`);

// 3. Add content slots OUTSIDE article.wrap.content
const article = doc.querySelector('article.wrap.content');
const header = doc.querySelector('.wrap.header') || doc.querySelector('header');
const footer = doc.querySelector('footer') || doc.querySelector('.wrap.footer');

// Slot 1: Inside header area (announcement banners)
if (header) {
  const slot1 = doc.createElement('div');
  slot1.className = 'pmb-slot pmb-slot-1';
  slot1.innerHTML = '{{SLOT_1_CONTENT}}';
  header.appendChild(slot1);
  additions.push('Added Slot 1 (pmb-slot-1) inside header');
  console.log('[Stage 7] Added Slot 1 inside header');
}

// Slot 2: After nav, before article
if (article) {
  const slot2 = doc.createElement('div');
  slot2.className = 'pmb-slot pmb-slot-2';
  slot2.innerHTML = '{{SLOT_2_CONTENT}}';
  article.before(slot2);
  additions.push('Added Slot 2 (pmb-slot-2) before article');
  console.log('[Stage 7] Added Slot 2 before article');
}

// Slot 3: Before article (secondary position)
if (article) {
  const slot3 = doc.createElement('div');
  slot3.className = 'pmb-slot pmb-slot-3';
  slot3.innerHTML = '{{SLOT_3_CONTENT}}';
  article.before(slot3);
  additions.push('Added Slot 3 (pmb-slot-3) before article');
  console.log('[Stage 7] Added Slot 3 before article');
}

// Slot 4: After article, before footer
if (article && footer) {
  const slot4 = doc.createElement('div');
  slot4.className = 'pmb-slot pmb-slot-4';
  slot4.innerHTML = '{{SLOT_4_CONTENT}}';
  footer.before(slot4);
  additions.push('Added Slot 4 (pmb-slot-4) before footer');
  console.log('[Stage 7] Added Slot 4 before footer');
}

// 4. Add mboost.js as LAST script before </body>
// First remove any existing mboost.js (shouldn't be any, but safety check)
doc.querySelectorAll('script[src*="mboost.js"]').forEach(el => el.remove());

const mboostComment = doc.createComment(' mBoost Universal Tracking (REQUIRED - always last) ');
const mboostScript = doc.createElement('script');
mboostScript.setAttribute('defer', '');
mboostScript.setAttribute('src', 'https://track.projmb.dev/p/mboost.js');
doc.body.appendChild(mboostComment);
doc.body.appendChild(mboostScript);
additions.push('Added mboost.js as last script before </body>');
console.log('[Stage 7] Added mboost.js (last script)');

// Serialize and save
const outputDir = path.join(stage7Dir, 'output');
fs.mkdirSync(outputDir, { recursive: true });
const outputHtml = dom.serialize();
fs.writeFileSync(path.join(outputDir, 'template_stage7.html'), outputHtml);

// Create styles.css
const stylesCSS = `/* mBoost Slot Styles — Pooleys */

/* All slots hidden by default */
.pmb-slot { display: none; }

/* Slots shown when they have real content (not just placeholder text) */
.pmb-slot-1:has(*:not(template)) { display: block; }
.pmb-slot-2:has(*:not(template)) { display: block; }
.pmb-slot-3:has(*:not(template)) { display: block; }
.pmb-slot-4:has(*:not(template)) { display: block; }
`;
fs.writeFileSync(path.join(outputDir, 'styles.css'), stylesCSS);
additions.push('Created styles.css with slot visibility rules');
console.log('[Stage 7] Created styles.css');

// Write processing report
const processingDir = path.join(stage7Dir, 'processing');
fs.mkdirSync(processingDir, { recursive: true });
fs.writeFileSync(path.join(processingDir, 'README.md'), `# Stage 7 Processing — ${brand} ${type}

## Date: ${new Date().toISOString()}

## Additions: ${additions.length}

${additions.map((a, i) => `${i + 1}. ${a}`).join('\n')}

## Slot Positions (all OUTSIDE article.wrap.content):
- **Slot 1** (pmb-slot-1): Inside header — announcement banners
- **Slot 2** (pmb-slot-2): Before article — hero banners
- **Slot 3** (pmb-slot-3): Before article — secondary content
- **Slot 4** (pmb-slot-4): After article, before footer — bottom content

## CRITICAL: All slots are outside article.wrap.content
The merge script replaces article.wrap.content innerHTML with live product content.
Any slot inside article would be destroyed during merge.

## GA4 Measurement ID: ${ga4Id}
- send_page_view: false
- mBoost params (mbc, pmb, mbid, mb_sid) captured and sent with page_view event

## mboost.js: Last script before </body>
`);

console.log(`\n[Saved] template_stage7.html (${(outputHtml.length / 1024).toFixed(1)} KB)`);
console.log(`[Saved] styles.css`);
console.log('════════════════════════════════════════════════════════════');
console.log('Stage 7 Complete');
console.log('════════════════════════════════════════════════════════════');
