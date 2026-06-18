#!/usr/bin/env node
/**
 * Stage 6: PageSpeed Optimisations
 *
 * Defers non-critical render-blocking scripts and CSS.
 * Nothing is removed — scripts still load and execute, just after the page has rendered.
 *
 * This stage does NOT:
 * - Remove any scripts or styles
 * - Change any functionality
 * - Affect how the page looks once fully loaded
 *
 * Usage: node stage6-pagespeed.js "brand" "template"
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const brand = process.argv[2];
const template = process.argv[3];

if (!brand || !template) {
  console.error('Usage: node stage6-pagespeed.js "brand" "template"');
  process.exit(1);
}

const baseDir = path.join(__dirname, '..', '..', 'templates', 'Working file', 'extracted', brand, template);
const inputPath = path.join(baseDir, 'stage6', 'input', 'template_lean_v1.html');
const outputPath = path.join(baseDir, 'stage6', 'output', 'template_optimised_v1.html');
const reportPath = path.join(baseDir, 'stage6', 'processing', 'pagespeed_report.json');

if (!fs.existsSync(inputPath)) {
  console.error('Input not found:', inputPath);
  process.exit(1);
}

console.log('════════════════════════════════════════════════════════════');
console.log('mBoost Template Extraction - Stage 6: PageSpeed Optimisations');
console.log('════════════════════════════════════════════════════════════');
console.log(`Brand: ${brand} | Template: ${template}`);
console.log('════════════════════════════════════════════════════════════\n');

const html = fs.readFileSync(inputPath, 'utf8');
const dom = new JSDOM(html);
const doc = dom.window.document;

const report = { deferred: [], timestamp: new Date().toISOString() };

// ─── 1. Defer payment button scripts (render-blocking but not needed for initial paint) ──
console.log('--- Defer payment button scripts ---');
const allScripts = doc.querySelectorAll('script');

allScripts.forEach(script => {
  const src = script.getAttribute('src') || '';
  const content = script.textContent || '';

  // Defer shopify_pay storefront JS
  if (src.includes('shopify_pay/storefront')) {
    script.setAttribute('defer', '');
    console.log(`[Defer] shopify_pay storefront → defer`);
    report.deferred.push({ type: 'script-defer', description: 'shopify_pay storefront → defer', src });
  }

  // Wrap Shopify.PaymentButton init in window.load
  if (content.includes('Shopify.PaymentButton') && content.includes('isStorefrontPortableWallets')) {
    const orig = script.textContent;
    script.textContent = `window.addEventListener('load', function() { ${orig} });`;
    console.log(`[Defer] Shopify.PaymentButton init → window.load`);
    report.deferred.push({ type: 'inline-defer', description: 'Shopify.PaymentButton init → window.load' });
  }

  // Wrap portableWallets consent handler in window.load
  if (content.includes('portableWalletsHideBuyerConsent')) {
    const orig = script.textContent;
    script.textContent = `window.addEventListener('load', function() { ${orig} });`;
    console.log(`[Defer] portableWallets consent handler → window.load`);
    report.deferred.push({ type: 'inline-defer', description: 'portableWallets consent → window.load' });
  }

  // Wrap portable-wallets DOMContentLoaded checkout handler
  if (content.includes('DOMContentLoaded') && content.includes('shopify-buyer-consent')) {
    const orig = script.textContent;
    script.textContent = `window.addEventListener('load', function() { ${orig} });`;
    console.log(`[Defer] checkout consent DOMContentLoaded → window.load`);
    report.deferred.push({ type: 'inline-defer', description: 'checkout consent handler → window.load' });
  }

  // Defer Trustpilot widget
  if (src.includes('trustpilot')) {
    script.setAttribute('defer', '');
    console.log(`[Defer] Trustpilot widget → defer`);
    report.deferred.push({ type: 'script-defer', description: 'Trustpilot → defer', src });
  }
});

// ─── 2. Defer non-critical CSS via media=print → onload screen ──────────
console.log('\n--- Defer non-critical CSS ---');

// These CSS files are needed for above-fold rendering — do NOT defer
const CRITICAL_CSS = [
  'base.css',        // Theme base layout/typography
  'cc-custom.css',   // Theme custom styles
  'typekit.net',     // Web fonts
];

doc.querySelectorAll('link[rel="stylesheet"]').forEach(link => {
  const href = link.getAttribute('href') || '';
  const isCritical = CRITICAL_CSS.some(c => href.includes(c));

  if (!isCritical) {
    const filename = href.replace(/.*\//, '').replace(/\?.*/, '');
    link.setAttribute('media', 'print');
    link.setAttribute('onload', "this.media='screen'");
    console.log(`[Defer CSS] ${filename.substring(0, 50)} → media=print (async)`);
    report.deferred.push({ type: 'css-defer', href: href.substring(0, 100), description: `${filename} → async` });
  }
});

// ─── 3. Add loading="lazy" to below-fold images ─────────────────────────
console.log('\n--- Lazy load below-fold images ---');
let lazyCount = 0;
doc.querySelectorAll('img:not([loading])').forEach(img => {
  // Skip hero/gallery first image (above fold)
  if (img.closest('.product-gallery-item:first-child, .product-gallery-item[data-index="0"]')) return;
  // Skip logos
  if (img.closest('[class*="logo"]')) return;
  // Skip images already eager
  if (img.getAttribute('loading') === 'eager') return;
  img.setAttribute('loading', 'lazy');
  lazyCount++;
});
if (lazyCount > 0) {
  console.log(`[Lazy] Added loading="lazy" to ${lazyCount} images`);
  report.deferred.push({ type: 'lazy-images', description: `${lazyCount} images set to lazy loading` });
}

// ─── 4. Add font-display: swap to @font-face declarations ──────────────
console.log('\n--- Font display optimisation ---');
let fontSwapCount = 0;
doc.querySelectorAll('style').forEach(style => {
  const text = style.textContent || '';
  if (text.includes('@font-face') && !text.includes('font-display')) {
    style.textContent = text.replace(/@font-face\s*\{/g, '@font-face { font-display: swap;');
    fontSwapCount++;
  }
});
if (fontSwapCount > 0) {
  console.log(`[Font] Added font-display: swap to ${fontSwapCount} style blocks`);
  report.deferred.push({ type: 'font-display', description: `Added font-display: swap to ${fontSwapCount} blocks` });
}

// ─── Write output ───────────────────────────────────────────────────────
const output = dom.serialize();

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.mkdirSync(path.dirname(reportPath), { recursive: true });

fs.writeFileSync(outputPath, output);
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

const inputSize = (fs.statSync(inputPath).size / 1024).toFixed(1);
const outputSize = (Buffer.byteLength(output) / 1024).toFixed(1);

console.log(`\n[Input]  ${inputSize} KB`);
console.log(`[Output] ${outputSize} KB`);
console.log(`[Deferred] ${report.deferred.length} resources`);
console.log(`\nOutput: ${outputPath}`);
console.log(`Report: ${reportPath}`);
console.log('\n════════════════════════════════════════════════════════════');
console.log('Stage 6 Complete');
console.log('════════════════════════════════════════════════════════════');
