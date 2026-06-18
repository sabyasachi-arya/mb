#!/usr/bin/env node
/**
 * mBoost Template Extraction - Stage 5: Debloat
 *
 * Removes analytics, tracking, payment, and consent scripts from the template
 * without affecting layout, functionality, or the population script.
 *
 * Usage: node stage5-debloat.js "brand" "template"
 * Example: node stage5-debloat.js "livepadel" "PDP"
 *
 * Input:  templates/Working file/extracted/{brand}/{template}/output/template_lean_v1.html
 * Output: overwrites the same file
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

// ─── Configuration ───────────────────────────────────────────────────────────

// Script src patterns to remove (analytics, tracking, domain-locked services)
const SCRIPT_SRC_PATTERNS = [
  'wpm/',                                    // Shopify web pixels manager
  'shop_events_listener',                    // Shopify analytics
  'perf-kit',                                // Shopify performance monitoring
  'gsc-instafeed',                           // Instagram feed
  'storefront-banner',                       // Storefront banner
  'storefront/assets/shop_events',           // Shopify shop events
  'awin-shopify-integration',                // Awin affiliate tracking
  'tangooserver.com',                        // Tangoo tracking pixels
  'consent.cookiebot.com',                   // Cookiebot consent (hidden on non-shop)
  'app.varify.io',                           // A/B testing
  'id.optivo.digital',                       // Optivo email tracking
  'sentry-cdn.com',                          // Sentry error monitoring
  'checkouts/internal/preloads',             // Checkout preloads (won't work off-domain)
  'shop.app/checkouts',                      // Shop app checkout preloads
  'origin_trials',                           // Chrome origin trials
  'content.9gtb.com',                        // Ad/tracking
  // OneSignal KEPT — powers the notification bell widget (visible UI element)
  '/apps/awin/',                             // Awin affiliate (relative path)
  'nunami.ai',                               // Nunami recovery tracking
  'ban.tangooserver.com',                    // Tangoo audit beacon
];

// Script IDs to remove
const SCRIPT_IDS = [
  'captcha-bootstrap',                       // hCaptcha (domain-locked)
  'apple-pay-shop-capabilities',             // Apple Pay config
  'shop-js-analytics',                       // Analytics only (not cart sync)
  '__st',                                    // Shopify tracking (already cleared)
  'scb4127',                                 // Shopify consent banner
  'shopify-cfh-end',                         // Performance mark
  'CybotCookiebotDialog',                    // Cookiebot dialog element
];

// Inline script content patterns to remove (if no src, check textContent)
const INLINE_SCRIPT_PATTERNS = [
  "performance.mark('shopify",               // Shopify performance beacons
  "Sentry.init(",                            // Sentry error monitoring init
  "window.varify =",                         // Varify A/B testing config
  "optivoScript",                            // Optivo email tracking loader
  // OneSignal init KEPT — powers the notification bell widget
  "window.data_10450",                       // Tangoo tracking data
  "TangooScript",                            // Tangoo script loader
];

// data-source-attribution patterns to remove
const DATA_SOURCE_PATTERNS = [];

// Style/link element IDs to remove
const STYLE_IDS = [
  'CookieConsentStateDisplayStyles',         // Cookiebot state CSS
];

// Style data-description to remove
const STYLE_DATA_DESCRIPTIONS = [
  'gravity-font-faces',
];

// Link href patterns to remove
const LINK_HREF_PATTERNS = [
  'shop.app',                                // Shop app preconnect
  'monorail-edge',                           // Shopify telemetry
  // OneSignal CSS KEPT — notification bell styling
];

// DOM element selectors to remove
const DOM_SELECTORS = [
  '#shopify-pc__banner',                     // Shopify privacy banner
  '#web-pixels-manager-sandbox-container',   // Web pixels sandbox
  '#CybotCookiebotDialog',                   // Cookiebot dialog
  '#CybotCookiebotDialogBodyUnderlay',       // Cookiebot overlay
];

// ─── Main ────────────────────────────────────────────────────────────────────

function main() {
  const brand = process.argv[2];
  const template = process.argv[3];

  if (!brand || !template) {
    console.error('Usage: node stage5-debloat.js "brand" "template"');
    console.error('Example: node stage5-debloat.js "livepadel" "PDP"');
    process.exit(1);
  }

  const stage5Dir = path.resolve(__dirname, '..', '..', 'templates', 'Working file', 'extracted', brand, template, 'stage5');
  const inputPath = path.join(stage5Dir, 'input', 'template_v1.html');
  const outputPath = path.join(stage5Dir, 'output', 'template_lean_v1.html');

  if (!fs.existsSync(inputPath)) {
    console.error(`File not found: ${inputPath}`);
    process.exit(1);
  }

  console.log('════════════════════════════════════════════════════════════');
  console.log('mBoost Template Extraction - Stage 5: Debloat');
  console.log('════════════════════════════════════════════════════════════');
  console.log(`Brand: ${brand} | Template: ${template}`);
  console.log('════════════════════════════════════════════════════════════\n');

  const originalHtml = fs.readFileSync(inputPath, 'utf8');
  const originalSize = Buffer.byteLength(originalHtml, 'utf8');
  console.log(`[Input] ${inputPath}`);
  console.log(`[Size]  ${(originalSize / 1024).toFixed(1)} KB\n`);

  const dom = new JSDOM(originalHtml);
  const doc = dom.window.document;
  let removedCount = 0;
  let removedBytes = 0;
  const removals = [];

  function remove(el, reason) {
    const html = el.outerHTML || '';
    const bytes = Buffer.byteLength(html, 'utf8');
    const preview = (el.id || el.getAttribute('src') || el.getAttribute('href') || el.textContent || '').substring(0, 80);
    console.log(`  [DEL] ${reason} (${(bytes / 1024).toFixed(1)} KB) ${preview}`);
    removals.push({ reason, bytes, preview });
    el.remove();
    removedCount++;
    removedBytes += bytes;
  }

  // ── 1. Scripts by src pattern ────────────────────────────────────────────
  console.log('--- Scripts by src pattern ---');
  doc.querySelectorAll('script[src]').forEach(script => {
    const src = script.getAttribute('src') || '';
    for (const pattern of SCRIPT_SRC_PATTERNS) {
      if (src.includes(pattern)) {
        remove(script, `src: ${pattern}`);
        return;
      }
    }
  });

  // ── 2. Scripts by ID ─────────────────────────────────────────────────────
  console.log('\n--- Scripts by ID ---');
  for (const id of SCRIPT_IDS) {
    const el = doc.getElementById(id);
    if (el) remove(el, `id: ${id}`);
  }

  // ── 3. Inline scripts by content ─────────────────────────────────────────
  console.log('\n--- Inline scripts by content ---');
  doc.querySelectorAll('script:not([src])').forEach(script => {
    const text = script.textContent || '';
    // Skip mBoost scripts
    if (text.includes('mBoost Population Script') || text.includes('mBoost')) return;
    // Skip theme config scripts
    if (text.includes('window.shopUrl') || text.includes('window.routes')) return;

    for (const pattern of INLINE_SCRIPT_PATTERNS) {
      if (text.includes(pattern)) {
        remove(script, `content: ${pattern}`);
        return;
      }
    }

    // Remove empty/near-empty scripts (e.g. just "{}" or whitespace)
    if (text.replace(/\s/g, '').length <= 2) {
      remove(script, 'empty script');
      return;
    }
  });

  // ── 4. Scripts by data-source-attribution ────────────────────────────────
  console.log('\n--- Scripts by data-source-attribution ---');
  doc.querySelectorAll('script[data-source-attribution]').forEach(script => {
    const attr = script.getAttribute('data-source-attribution') || '';
    for (const pattern of DATA_SOURCE_PATTERNS) {
      if (attr.includes(pattern)) {
        remove(script, `data-source: ${attr}`);
        return;
      }
    }
  });

  // ── 5. Styles by ID ─────────────────────────────────────────────────────
  console.log('\n--- Styles by ID ---');
  for (const id of STYLE_IDS) {
    const el = doc.getElementById(id);
    if (el) remove(el, `style id: ${id}`);
  }

  // ── 6. Styles by data-description ────────────────────────────────────────
  console.log('\n--- Styles by data-description ---');
  doc.querySelectorAll('style[data-description]').forEach(style => {
    const desc = style.getAttribute('data-description') || '';
    for (const pattern of STYLE_DATA_DESCRIPTIONS) {
      if (desc.includes(pattern)) {
        remove(style, `style data-desc: ${desc}`);
        return;
      }
    }
  });

  // ── 7. Link tags by href pattern ─────────────────────────────────────────
  console.log('\n--- Link tags ---');
  doc.querySelectorAll('link').forEach(link => {
    const href = link.getAttribute('href') || '';
    // Remove shop.app and monorail links
    for (const pattern of LINK_HREF_PATTERNS) {
      if (href.includes(pattern)) {
        remove(link, `link href: ${pattern}`);
        return;
      }
    }
    // Remove oembed alternate
    if (link.getAttribute('rel') === 'alternate' && (link.getAttribute('type') || '').includes('oembed')) {
      remove(link, 'oembed alternate link');
    }
  });

  // ── 8. DOM elements by selector ──────────────────────────────────────────
  console.log('\n--- DOM elements ---');
  for (const selector of DOM_SELECTORS) {
    const el = doc.querySelector(selector);
    if (el) remove(el, `element: ${selector}`);
  }

  // ── 9. Style blocks containing removed service CSS ─────────────────────
  console.log('\n--- Style blocks by content ---');
  doc.querySelectorAll('style').forEach(style => {
    const text = style.textContent || '';
    // Cookiebot CSS (massive block of #CybotCookiebotDialog rules)
    if (text.includes('#CybotCookiebotDialog')) {
      remove(style, 'Cookiebot CSS');
      return;
    }
  });

  // ── 10. Sanitize inline scripts that dynamically load removed services ──
  // The asyncLoad function and featureAssets config contain URLs that create
  // <script> tags at runtime. If we removed the direct <script src> tags for
  // a service, we must also strip its URL from these dynamic loaders.
  console.log('\n--- Sanitize dynamic loaders ---');
  const DYNAMIC_URL_PATTERNS = SCRIPT_SRC_PATTERNS.filter(p => !p.startsWith('//'));
  doc.querySelectorAll('script:not([src])').forEach(script => {
    const text = script.textContent || '';
    if (!text.includes('asyncLoad') && !text.includes('featureAssets') && !text.includes('var urls')) return;
    if (text.includes('mBoost') || text.includes('mboost')) return;

    let modified = text;
    let changes = 0;
    for (const pattern of DYNAMIC_URL_PATTERNS) {
      // Remove array entries containing the pattern (e.g. "https://...awin...","https://...tangoo...")
      const before = modified.length;
      // Match quoted URLs containing the pattern, with optional trailing comma
      modified = modified.replace(new RegExp(`"[^"]*${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^"]*"\\s*,?`, 'g'), '');
      // Also match escaped URL variants (Shopify uses \/ in JSON)
      modified = modified.replace(new RegExp(`"[^"]*${pattern.replace(/\//g, '\\\\\\/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^"]*"\\s*,?`, 'g'), '');
      if (modified.length < before) changes++;
    }
    if (changes > 0) {
      script.textContent = modified;
      console.log(`  [Sanitize] Removed ${changes} tracking URLs from dynamic loader script`);
      removals.push({ reason: 'dynamic-loader-sanitize', bytes: text.length - modified.length, preview: `${changes} URLs removed` });
      removedBytes += text.length - modified.length;
    }
  });

  // ── Summary ──────────────────────────────────────────────────────────────
  const outputHtml = dom.serialize();
  const outputSize = Buffer.byteLength(outputHtml, 'utf8');

  // Write debloated template to output/
  fs.writeFileSync(outputPath, outputHtml, 'utf8');

  // ── Save audit trail to stage5/processing/ ─────────────────────────────
  const processingDir = path.join(stage5Dir, 'processing');
  if (!fs.existsSync(processingDir)) fs.mkdirSync(processingDir, { recursive: true });

  // Save debloat report
  const report = {
    timestamp: new Date().toISOString(),
    brand,
    template,
    input: inputPath,
    originalSize,
    outputSize,
    savedBytes: originalSize - outputSize,
    savedPercent: parseFloat((((originalSize - outputSize) / originalSize) * 100).toFixed(1)),
    elementsRemoved: removedCount,
    removals
  };
  fs.writeFileSync(path.join(processingDir, 'debloat_report.json'), JSON.stringify(report, null, 2), 'utf8');

  console.log('\n════════════════════════════════════════════════════════════');
  console.log('Stage 5 Complete');
  console.log('════════════════════════════════════════════════════════════');
  console.log(`Elements removed: ${removedCount}`);
  console.log(`Before: ${(originalSize / 1024).toFixed(1)} KB`);
  console.log(`After:  ${(outputSize / 1024).toFixed(1)} KB`);
  console.log(`Saved:  ${((originalSize - outputSize) / 1024).toFixed(1)} KB (${(((originalSize - outputSize) / originalSize) * 100).toFixed(1)}%)`);
  console.log(`\nOutput: ${inputPath}`);
  console.log(`Audit:  ${stage5Dir}/`);
}

main();
