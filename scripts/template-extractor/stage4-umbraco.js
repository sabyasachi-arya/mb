#!/usr/bin/env node
/**
 * Stage 4 — Client-Side Merge Script (Umbraco/Frontmedia)
 *
 * Takes the Stage 3 template shell and injects the mboost-merge script
 * that fetches the origin page and injects product content client-side.
 *
 * The merge script is placed BEFORE /sb/main-js.js so that product content
 * is in the DOM before $(document).ready fires and Slick/accordions init.
 *
 * Usage: node stage4-umbraco.js --brand pooleys --type PDP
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
  console.error('Usage: node stage4-umbraco.js --brand <brand> --type <type>');
  process.exit(1);
}

const baseDir = path.join(__dirname, '..', '..', 'templates', 'Working file', 'extracted', brand, type);
const stage3Dir = path.join(baseDir, 'stage3');
const stage4Dir = path.join(baseDir, 'stage4');

console.log('════════════════════════════════════════════════════════════');
console.log('mBoost Template Extraction - Stage 4: Client-Side Merge (Umbraco)');
console.log('════════════════════════════════════════════════════════════');
console.log(`Brand: ${brand} | Type: ${type}`);
console.log('════════════════════════════════════════════════════════════\n');

// Read Stage 3 template shell
const inputFile = path.join(stage3Dir, 'output', 'template_v1.html');
if (!fs.existsSync(inputFile)) {
  console.error(`[ERROR] template_v1.html not found at ${inputFile}`);
  process.exit(1);
}

// Copy input for audit trail
const inputDir = path.join(stage4Dir, 'input');
fs.mkdirSync(inputDir, { recursive: true });
fs.copyFileSync(inputFile, path.join(inputDir, 'template_v1.html'));
console.log('[Input] Copied template_v1.html to stage4/input/');

const html = fs.readFileSync(inputFile, 'utf-8');
const dom = new JSDOM(html);
const doc = dom.window.document;

// The mboost-merge script
const mergeScript = `
(function() {
  // Build origin URL: same path, strip mBoost params
  var params = new URLSearchParams(window.location.search);
  ['mbc','pmb','mbid','mb_sid'].forEach(function(k){ params.delete(k); });
  var qs = params.toString();
  var originUrl = window.location.origin + window.location.pathname + (qs ? '?' + qs : '');

  function cleanSlickState(root) {
    root.querySelectorAll('.slick-initialized').forEach(function(el) {
      el.classList.remove('slick-initialized', 'slick-slider', 'slick-dotted', 'visible');
    });
    root.querySelectorAll('.slick-cloned').forEach(function(el) { el.remove(); });
    root.querySelectorAll('.slick-slide').forEach(function(el) {
      el.classList.remove('slick-slide', 'slick-current', 'slick-active');
      el.removeAttribute('style');
      el.removeAttribute('data-slick-index');
      el.removeAttribute('aria-hidden');
      el.removeAttribute('tabindex');
      el.removeAttribute('role');
      el.removeAttribute('aria-describedby');
    });
    root.querySelectorAll('.slick-track').forEach(function(el) {
      el.removeAttribute('style');
      el.removeAttribute('role');
    });
    root.querySelectorAll('.slick-list').forEach(function(el) {
      el.classList.remove('draggable');
    });
    root.querySelectorAll('.slick-prev, .slick-next').forEach(function(el) { el.remove(); });
    root.querySelectorAll('.slick-dots').forEach(function(el) { el.remove(); });
  }

  try {
    var xhr = new XMLHttpRequest();
    xhr.open('GET', originUrl, false);
    xhr.send();
  } catch(e) {
    console.error('[mboost-merge] XHR error:', e.message);
    return;
  }

  if (xhr.status < 200 || xhr.status >= 300) {
    console.error('[mboost-merge] Fetch failed:', xhr.status);
    return;
  }

  var liveDoc = new DOMParser().parseFromString(xhr.responseText, 'text/html');
  var liveArticle = liveDoc.querySelector('article.wrap.content');
  var templateArticle = document.querySelector('article.wrap.content');

  if (liveArticle && templateArticle) {
    cleanSlickState(liveArticle);
    templateArticle.innerHTML = liveArticle.innerHTML;

    // innerHTML doesn't execute <script> tags — re-create them so they run
    templateArticle.querySelectorAll('script').forEach(function(old) {
      var s = document.createElement('script');
      if (old.src) { s.src = old.src; }
      else { s.textContent = old.textContent; }
      Array.from(old.attributes).forEach(function(a) {
        if (a.name !== 'src') s.setAttribute(a.name, a.value);
      });
      old.parentNode.replaceChild(s, old);
    });
  } else {
    console.error('[mboost-merge] Could not find article.wrap.content in', liveArticle ? 'template' : 'live page');
    return;
  }

  // Update metadata from live page
  var lt = liveDoc.querySelector('title');
  if (lt) document.title = lt.textContent;

  ['og:title','og:description','og:image','og:url'].forEach(function(p) {
    var l = liveDoc.querySelector('meta[property="' + p + '"]');
    var t = document.querySelector('meta[property="' + p + '"]');
    if (l && t) t.setAttribute('content', l.getAttribute('content') || '');
  });

  var ld = liveDoc.querySelector('meta[name="description"]');
  var td = document.querySelector('meta[name="description"]');
  if (ld && td) td.setAttribute('content', ld.getAttribute('content') || '');

  var lc = liveDoc.querySelector('link[rel="canonical"]');
  var tc = document.querySelector('link[rel="canonical"]');
  if (lc && tc) tc.setAttribute('href', lc.getAttribute('href') || '');

  // Rewrite product links to carry mBoost params
  var mbParams = new URLSearchParams();
  ['mbc','pmb','mbid','mb_sid'].forEach(function(k) {
    var v = new URLSearchParams(window.location.search).get(k);
    if (v) mbParams.set(k, v);
  });
  var mbParamStr = mbParams.toString();

  function rewriteLinks(root) {
    if (!mbParamStr || !root) return;
    root.querySelectorAll('a[href]').forEach(function(a) {
      var href = a.getAttribute('href');
      if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:') || href.startsWith('tel:')) return;
      if (href.startsWith('http') && new URL(href).host !== window.location.host) return;
      if (/^\\/(images|fonts|media|sb|umbraco)\\b/.test(href)) return;
      if (href.indexOf(mbParamStr) !== -1) return;
      a.setAttribute('href', href + (href.indexOf('?') === -1 ? '?' : '&') + mbParamStr);
    });
  }
  rewriteLinks(templateArticle);

  // Show content
  document.body.classList.add('pmb-ready');
  console.log('[mboost-merge] Content injected from ' + originUrl);
})();
`;

// Find the /sb/main-js.js script tag and insert merge script BEFORE it
const allScripts = doc.querySelectorAll('script[src]');
let mainJsScript = null;
for (const s of allScripts) {
  if (s.getAttribute('src') && s.getAttribute('src').includes('/sb/main-js')) {
    mainJsScript = s;
    break;
  }
}

const mergeScriptEl = doc.createElement('script');
mergeScriptEl.setAttribute('id', 'mboost-merge');
mergeScriptEl.textContent = mergeScript;

if (mainJsScript) {
  mainJsScript.parentNode.insertBefore(mergeScriptEl, mainJsScript);
  console.log('[Stage 4] Inserted mboost-merge script BEFORE /sb/main-js.js.v30');
} else {
  // Fallback: insert before </body>
  doc.body.appendChild(mergeScriptEl);
  console.log('[Stage 4] WARNING: /sb/main-js.js not found — appended merge script to body');
}

// Serialize and save
const outputDir = path.join(stage4Dir, 'output');
fs.mkdirSync(outputDir, { recursive: true });
const outputHtml = dom.serialize();
fs.writeFileSync(path.join(outputDir, 'template_v1.html'), outputHtml);

// Write processing README
const processingDir = path.join(stage4Dir, 'processing');
fs.mkdirSync(processingDir, { recursive: true });
fs.writeFileSync(path.join(processingDir, 'README.md'), `# Stage 4 Processing — ${brand} ${type}

## Date: ${new Date().toISOString()}

## Merge Script Placement
The mboost-merge script was inserted BEFORE \`/sb/main-js.js.v30\`.

This ensures the product content is in the DOM before \$(document).ready fires,
so Slick gallery, accordions, and other jQuery widgets initialise with correct content.

## Merge Flow
1. Browser loads template (empty article.wrap.content)
2. mboost-merge script runs (inline, before theme JS)
3. Synchronous XHR fetches origin page (same domain)
4. DOMParser parses response
5. cleanSlickState removes baked-in Slick init state
6. article.wrap.content innerHTML replaced with live content
7. Inline scripts re-executed (createElement trick)
8. Metadata updated (title, og:*, canonical)
9. Product links rewritten with mBoost params
10. body.pmb-ready class added (CSS transition reveals content)
11. /sb/main-js.js loads → \$(document).ready fires → Slick/accordions init naturally

## Key Design Decision: Synchronous XHR
- Blocks until response arrives (deprecated but functional for same-origin)
- Guarantees content is in DOM before deferred/ready handlers fire
- Async alternatives break because theme JS runs before content arrives
`);

console.log(`\n[Saved] template_v1.html (${(outputHtml.length / 1024).toFixed(1)} KB)`);
console.log(`Output: ${path.join(outputDir, 'template_v1.html')}`);
console.log('\n════════════════════════════════════════════════════════════');
console.log('Stage 4 Complete');
console.log('════════════════════════════════════════════════════════════');
