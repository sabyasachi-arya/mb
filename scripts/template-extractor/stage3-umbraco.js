#!/usr/bin/env node
/**
 * Stage 3 — Strip Dynamic Content (Umbraco/Frontmedia)
 *
 * Takes page 1's normalized HTML and creates a template shell by:
 *   1. Clearing article.wrap.content inner content
 *   2. Injecting hide CSS for product area
 *   3. Clearing meta tags (title, og:*, description, canonical)
 *   4. Cleaning Slick slider state on any elements outside the article
 *   5. Removing remaining tracking pixels
 *
 * Usage: node stage3-umbraco.js --brand pooleys --type PDP
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

// Parse args
const args = process.argv.slice(2);
let brand, type;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--brand') brand = args[++i];
  if (args[i] === '--type') type = args[++i];
}
if (!brand || !type) {
  console.error('Usage: node stage3-umbraco.js --brand <brand> --type <type>');
  process.exit(1);
}

const baseDir = path.join(__dirname, '..', '..', 'templates', 'Working file', 'extracted', brand, type);
const stage2Dir = path.join(baseDir, 'stage2');
const stage3Dir = path.join(baseDir, 'stage3');

console.log('════════════════════════════════════════════════════════════');
console.log('mBoost Template Extraction - Stage 3: Strip Dynamic Content (Umbraco)');
console.log('════════════════════════════════════════════════════════════');
console.log(`Brand: ${brand} | Type: ${type}`);
console.log('════════════════════════════════════════════════════════════\n');

// Read page 1 normalized HTML
const inputFile = path.join(stage2Dir, 'page1_normalized.html');
if (!fs.existsSync(inputFile)) {
  console.error(`[ERROR] page1_normalized.html not found at ${inputFile}`);
  process.exit(1);
}

// Copy input to stage3/input for audit trail
const inputDir = path.join(stage3Dir, 'input');
fs.mkdirSync(inputDir, { recursive: true });
fs.copyFileSync(inputFile, path.join(inputDir, 'page1_normalized.html'));
console.log('[Input] Copied page1_normalized.html to stage3/input/');

const html = fs.readFileSync(inputFile, 'utf-8');
const dom = new JSDOM(html);
const doc = dom.window.document;

const changes = [];

// 0. Clean ALL baked-in JS state from Puppeteer capture

// 0a. Remove baked-in visibility:visible from <html> (Puppeteer captures post-JS state)
// The site uses html{visibility:hidden} + JS sets visible after init (including Slick).
// Leaving the inline style overrides the CSS and shows unstyled/uninitialised content.
const htmlEl = doc.documentElement;
if (htmlEl.style.visibility === 'visible') {
  htmlEl.style.removeProperty('visibility');
  // Clean up empty style attribute
  if (!htmlEl.getAttribute('style') || htmlEl.getAttribute('style').trim() === '') {
    htmlEl.removeAttribute('style');
  }
  changes.push('Removed baked-in style="visibility:visible" from <html> (prevents image flicker before Slick init)');
  console.log('[Stage 3] Removed baked-in visibility:visible from <html>');
}

// 0b. Remove baked-in body height (fixed to page 1's rendered height)
if (doc.body.style.height) {
  doc.body.style.removeProperty('height');
  if (!doc.body.getAttribute('style') || doc.body.getAttribute('style').trim() === '') {
    doc.body.removeAttribute('style');
  }
  changes.push('Removed baked-in body height (was fixed to page 1 rendered height)');
  console.log('[Stage 3] Removed baked-in body height');
}

// 0c. Remove baked-in luxy smooth-scroll state (position:fixed + transform breaks slider swipe)
const luxy = doc.querySelector('#luxy, .smoothscroll');
if (luxy) {
  luxy.removeAttribute('style');
  changes.push('Removed baked-in #luxy smooth-scroll inline styles (position:fixed + transform breaks slider)');
  console.log('[Stage 3] Removed baked-in #luxy inline styles');
}

// 0d. Remove baked-in skip-to tooltip positioning
doc.querySelectorAll('.skip-to-tooltip').forEach(el => {
  el.removeAttribute('style');
});

// 0e. Move main CSS and Google Fonts to <head> (Pooleys loads them at end of <body>, causing FOUC)
doc.querySelectorAll('link[href*="/sb/main-css"]').forEach(link => {
  doc.head.appendChild(link);
  changes.push('Moved /sb/main-css.css.v30 from end of <body> to <head> (prevents FOUC)');
  console.log('[Stage 3] Moved main-css.css to <head>');
});
doc.querySelectorAll('link[href*="fonts.googleapis.com"]').forEach(link => {
  doc.head.appendChild(link);
  changes.push('Moved Google Fonts stylesheet to <head>');
  console.log('[Stage 3] Moved Google Fonts to <head>');
});
doc.querySelectorAll('link[rel="preconnect"]').forEach(link => {
  const href = link.getAttribute('href') || '';
  if (href.includes('fonts.googleapis.com') || href.includes('fonts.gstatic.com')) {
    doc.head.appendChild(link);
  }
});

// 1. Inject hide CSS for product area
const hideStyle = doc.createElement('style');
hideStyle.setAttribute('id', 'mboost-hide');
hideStyle.textContent = `
  article.wrap.content { opacity: 0; transition: opacity 0.15s ease; }
  body.pmb-ready article.wrap.content { opacity: 1; }
  #cookie-law { display: none !important; }
`;
doc.head.appendChild(hideStyle);
changes.push('Injected hide CSS (opacity:0 on article.wrap.content, revealed by body.pmb-ready)');
console.log('[Stage 3] Injected hide CSS');

// 2. Clear article.wrap.content inner content
const article = doc.querySelector('article.wrap.content');
if (article) {
  const container = article.querySelector('.container');
  if (container) {
    const originalSize = container.innerHTML.length;
    container.innerHTML = '<!-- mboost: product content injected client-side -->';
    changes.push(`Cleared article.wrap.content > .container innerHTML (${originalSize} chars → placeholder comment)`);
    console.log(`[Stage 3] Cleared article.wrap.content > .container (${(originalSize / 1024).toFixed(1)} KB removed)`);
  } else {
    // Fallback: clear article itself
    const originalSize = article.innerHTML.length;
    article.innerHTML = '<div class="container"><!-- mboost: product content injected client-side --></div>';
    changes.push(`Cleared article.wrap.content innerHTML (${originalSize} chars → empty container)`);
    console.log(`[Stage 3] Cleared article.wrap.content (${(originalSize / 1024).toFixed(1)} KB removed)`);
  }
} else {
  console.error('[ERROR] article.wrap.content not found in DOM!');
  process.exit(1);
}

// 3. Clear meta tags
const metaClearings = [
  { sel: 'title', attr: 'textContent', val: 'Pooleys Flight Equipment' },
  { sel: 'meta[property="og:title"]', attr: 'content', val: '' },
  { sel: 'meta[property="og:description"]', attr: 'content', val: '' },
  { sel: 'meta[property="og:image"]', attr: 'content', val: '' },
  { sel: 'meta[property="og:url"]', attr: 'content', val: '' },
  { sel: 'meta[name="description"]', attr: 'content', val: '' },
  { sel: 'meta[name="twitter:title"]', attr: 'content', val: '' },
  { sel: 'meta[name="twitter:description"]', attr: 'content', val: '' },
  { sel: 'link[rel="canonical"]', attr: 'href', val: '' },
];

metaClearings.forEach(({ sel, attr, val }) => {
  const el = doc.querySelector(sel);
  if (el) {
    const oldVal = attr === 'textContent' ? el.textContent : el.getAttribute(attr);
    if (attr === 'textContent') {
      el.textContent = val;
    } else {
      el.setAttribute(attr, val);
    }
    if (oldVal && oldVal !== val) {
      changes.push(`Cleared ${sel} (was: "${oldVal.substring(0, 80)}...")`);
    }
  }
});
console.log('[Stage 3] Cleared meta tags (title, og:*, description, canonical)');

// 4. Clean Slick state on elements OUTSIDE article (header carousels, promo bars)
let slickCleans = 0;
doc.querySelectorAll('.slick-initialized').forEach(el => {
  // Only clean if outside the article (article is already cleared)
  if (!article.contains(el)) {
    el.classList.remove('slick-initialized', 'slick-slider', 'slick-dotted');
    slickCleans++;
  }
});
doc.querySelectorAll('.slick-cloned').forEach(el => {
  if (!article.contains(el)) { el.remove(); slickCleans++; }
});
doc.querySelectorAll('.slick-slide').forEach(el => {
  if (!article.contains(el)) {
    el.classList.remove('slick-slide', 'slick-current', 'slick-active');
    el.removeAttribute('style');
    el.removeAttribute('data-slick-index');
    slickCleans++;
  }
});
if (slickCleans > 0) {
  changes.push(`Cleaned Slick state on ${slickCleans} elements outside article`);
  console.log(`[Stage 3] Cleaned Slick state on ${slickCleans} elements outside article`);
} else {
  console.log('[Stage 3] No Slick elements found outside article');
}

// 5. Remove remaining tracking pixels (noscript, tracking images)
let pixelsRemoved = 0;
doc.querySelectorAll('noscript').forEach(el => {
  if (el.innerHTML.includes('facebook.com/tr') || el.innerHTML.includes('googletagmanager.com/ns')) {
    el.remove();
    pixelsRemoved++;
  }
});
// Remove GTM noscript iframe
doc.querySelectorAll('iframe[src*="googletagmanager.com"]').forEach(el => {
  el.remove();
  pixelsRemoved++;
});
if (pixelsRemoved > 0) {
  changes.push(`Removed ${pixelsRemoved} tracking pixels/noscript elements`);
  console.log(`[Stage 3] Removed ${pixelsRemoved} tracking pixels`);
}

// 6. Remove the inline Slick init script (it references productSlider which is inside the cleared article)
// The Slick init will come from the live page content after merge
doc.querySelectorAll('script').forEach(script => {
  if (!script.src && script.textContent.includes("$('.productSlider').slick(")) {
    // Keep this script — it initialises the gallery AFTER merge injects content
    // The $(document).ready wrapper means it runs after DOM parsing
    // BUT: if article is empty, Slick just does nothing (no .productSlider found)
    // After merge injects content, $(document).ready may have already fired
    // DECISION: Keep it. If merge uses sync XHR before main-js.js, the Slick init
    // in $(document).ready hasn't fired yet. The gallery is re-injected, then
    // when ready fires, it finds .productSlider and inits correctly.
  }
});

// Serialize
const outputDir = path.join(stage3Dir, 'output');
fs.mkdirSync(outputDir, { recursive: true });
const outputHtml = dom.serialize();
const outputFile = path.join(outputDir, 'template_v1.html');
fs.writeFileSync(outputFile, outputHtml);

// Write processing README
const processingDir = path.join(stage3Dir, 'processing');
fs.mkdirSync(processingDir, { recursive: true });
const readmeContent = `# Stage 3 Processing — ${brand} ${type}

## Date: ${new Date().toISOString()}

## Changes Applied:
${changes.map((c, i) => `${i + 1}. ${c}`).join('\n')}

## Approach: Full Container Clear (Umbraco)
Unlike Shopify (surgical element clearing), Umbraco templates use a full container
swap approach. The entire \`article.wrap.content > .container\` innerHTML is cleared.
Product content is injected client-side (Stage 4) or server-side (serve.js) before
theme JS initialises.

## Key Container: article.wrap.content
- Contains: product gallery, title, price, form, description, related products
- Siblings: header (.wrap.header), nav (.wrap.nav), footer (.wrap.footer)
- Clean separation — no product content leaks outside this container
`;
fs.writeFileSync(path.join(processingDir, 'README.md'), readmeContent);

console.log(`\n[Saved] template_v1.html (${(outputHtml.length / 1024).toFixed(1)} KB)`);
console.log('════════════════════════════════════════════════════════════');
console.log('Stage 3 Complete');
console.log('════════════════════════════════════════════════════════════');
console.log(`Output: ${outputFile}`);
