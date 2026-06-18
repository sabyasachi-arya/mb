#!/usr/bin/env node
/**
 * Template Extractor v2 - Differential Analysis
 *
 * Core Logic:
 * - Content IDENTICAL across all pages = STATIC → keep as-is
 * - Content DIFFERENT across pages = DYNAMIC → replace with placeholder
 *
 * Usage: node extract-template.js '["url1", "url2", "url3"]'
 */

const puppeteer = require('puppeteer');
const { JSDOM } = require('jsdom');

async function renderPage(browser, url) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });

  // Capture network requests that might contain product data
  const dataRequests = [];
  page.on('response', async (response) => {
    const url = response.url();
    const contentType = response.headers()['content-type'] || '';

    // Capture JSON API responses
    if (contentType.includes('application/json') ||
        url.includes('.json') ||
        url.includes('/api/') ||
        url.includes('/products/') && url.includes('.json')) {
      try {
        const body = await response.text();
        if (body.length < 100000) { // Skip very large responses
          dataRequests.push({
            url,
            method: response.request().method(),
            status: response.status(),
            contentType,
            body: body.slice(0, 10000), // Truncate for safety
            containsProductData: body.includes('title') && (body.includes('price') || body.includes('variants'))
          });
        }
      } catch {}
    }
  });

  try {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 });
    await new Promise(r => setTimeout(r, 3000));

    const jsonLd = await page.evaluate(() => {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      return Array.from(scripts).map(s => {
        try { return JSON.parse(s.textContent); } catch { return null; }
      }).filter(Boolean);
    });

    // Also capture any inline product data
    const inlineData = await page.evaluate(() => {
      const data = {};
      if (window.product) data.windowProduct = window.product;
      if (window.ShopifyAnalytics?.meta?.product) data.shopifyMeta = window.ShopifyAnalytics.meta.product;
      if (window.meta?.product) data.meta = window.meta.product;

      // Look for product data in script tags
      document.querySelectorAll('script:not([src])').forEach(script => {
        const text = script.textContent;
        if (text.includes('"product"') || text.includes("'product'")) {
          const match = text.match(/(?:var|let|const)\s+(\w+)\s*=\s*(\{[^;]+\})/);
          if (match) {
            try {
              data[match[1]] = JSON.parse(match[2]);
            } catch {}
          }
        }
      });

      return data;
    });

    const html = await page.content();
    await page.close();

    // Filter to only product-related API calls
    const productApiCalls = dataRequests.filter(r => r.containsProductData);

    return {
      url,
      success: true,
      html,
      jsonLd,
      dataRequests: productApiCalls,
      inlineData
    };
  } catch (error) {
    await page.close();
    return { url, success: false, error: error.message };
  }
}

/**
 * Build a map of element paths to their content across all pages
 */
function buildContentMap(pages) {
  const contentMap = new Map(); // path -> { values: [page1Val, page2Val, page3Val], type: 'text'|'attr', attr?: string }

  pages.forEach((page, pageIndex) => {
    const dom = new JSDOM(page.html);
    const doc = dom.window.document;

    // Walk all elements
    function walkElement(el, pathParts = []) {
      if (!el || el.nodeType !== 1) return;

      // Build path for this element
      const tagName = el.tagName.toLowerCase();
      if (['script', 'style', 'noscript'].includes(tagName)) return;

      let selector = tagName;
      if (el.id && !el.id.match(/\d{5,}/)) { // Skip IDs with long numbers (likely dynamic)
        selector += `#${el.id}`;
      } else if (el.className && typeof el.className === 'string') {
        const stableClass = el.className.split(/\s+/).find(c =>
          c && c.length > 2 && !c.match(/\d/) && !c.match(/^(js-|is-|has-)/)
        );
        if (stableClass) selector += `.${stableClass}`;
      }

      // Add nth-child for disambiguation
      if (el.parentElement) {
        const siblings = Array.from(el.parentElement.children).filter(s => s.tagName === el.tagName);
        if (siblings.length > 1) {
          selector += `:nth-of-type(${siblings.indexOf(el) + 1})`;
        }
      }

      const currentPath = [...pathParts, selector].join(' > ');

      // Record text content (direct text only, not from children)
      for (const child of el.childNodes) {
        if (child.nodeType === 3) { // Text node
          const text = child.textContent.trim();
          if (text && text.length > 0) {
            const textPath = currentPath + '::text';
            if (!contentMap.has(textPath)) {
              contentMap.set(textPath, { type: 'text', values: new Array(pages.length).fill(null) });
            }
            contentMap.get(textPath).values[pageIndex] = text;
          }
        }
      }

      // Record important attributes
      const attrsToTrack = ['src', 'srcset', 'data-srcset', 'data-src', 'href', 'alt', 'content', 'title', 'aria-label', 'value'];
      for (const attr of attrsToTrack) {
        if (el.hasAttribute(attr)) {
          const val = el.getAttribute(attr);
          if (val && val.length > 0 && val.length < 2000) {
            const attrPath = currentPath + `@${attr}`;
            if (!contentMap.has(attrPath)) {
              contentMap.set(attrPath, { type: 'attr', attr, values: new Array(pages.length).fill(null) });
            }
            contentMap.get(attrPath).values[pageIndex] = val;
          }
        }
      }

      // Recurse to children
      for (const child of el.children) {
        walkElement(child, [...pathParts, selector]);
      }
    }

    walkElement(doc.body);
  });

  return contentMap;
}

/**
 * Analyze content map to identify static vs dynamic content
 */
function analyzeContent(contentMap, pages) {
  const analysis = {
    static: [],   // Same across all pages - keep as-is
    dynamic: []   // Different across pages - needs placeholder
  };

  for (const [path, data] of contentMap) {
    const values = data.values.filter(v => v !== null);

    // Must have value from all pages to analyze
    if (values.length < pages.length) continue;

    const uniqueValues = [...new Set(values)];

    if (uniqueValues.length === 1) {
      // All pages have same value - STATIC
      analysis.static.push({ path, value: uniqueValues[0], ...data });
    } else {
      // Values differ - DYNAMIC
      analysis.dynamic.push({ path, values: data.values, ...data });
    }
  }

  return analysis;
}

/**
 * Suggest placeholder name based on content and path
 */
function suggestPlaceholder(path, values, jsonLdData) {
  const pathLower = path.toLowerCase();
  const sampleValue = values.find(v => v) || '';

  // Check JSON-LD for matching values
  const jsonLdMap = new Map();
  function extractJsonLd(obj, prefix = '') {
    if (!obj) return;
    if (typeof obj === 'string' || typeof obj === 'number') {
      jsonLdMap.set(String(obj), prefix);
    } else if (Array.isArray(obj)) {
      obj.forEach((item, i) => extractJsonLd(item, `${prefix}[${i}]`));
    } else if (typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) {
        extractJsonLd(v, prefix ? `${prefix}.${k}` : k);
      }
    }
  }
  jsonLdData.forEach(ld => extractJsonLd(ld));

  // Try to match value to JSON-LD
  for (const val of values) {
    if (val && jsonLdMap.has(val)) {
      return `{{${jsonLdMap.get(val)}}}`;
    }
  }

  // Infer from path/content
  if (pathLower.includes('title') || path.includes('h1')) return '{{product.title}}';
  if (pathLower.includes('price') || sampleValue.match(/^[\$£€]?\d+[\d,.]*$/)) return '{{product.price}}';
  if (pathLower.includes('description')) return '{{product.description}}';
  if (path.includes('@src') || path.includes('@data-src')) return '{{product.image}}';
  if (path.includes('@srcset') || path.includes('@data-srcset')) return '{{product.images.srcset}}';
  if (path.includes('@href') && sampleValue.includes('/products/')) return '{{product.url}}';
  if (pathLower.includes('@alt')) return '{{product.title}}';
  if (path.includes('@content') && pathLower.includes('og:')) {
    const prop = path.match(/og:[a-z:]+/i)?.[0] || 'og:unknown';
    return `{{meta.${prop}}}`;
  }

  return '{{dynamic}}';
}

/**
 * Extract ALL product-specific values from page data
 * This is the key - we need to find ALL dynamic values, not just ones found through path comparison
 */
function extractProductValues(page) {
  const values = new Map(); // value -> placeholder

  // Helper to add value if valid
  function addValue(val, placeholder) {
    if (!val || typeof val !== 'string') return;
    val = val.trim();
    // Skip very short or generic values
    if (val.length < 4) return;
    if (['true', 'false', 'null', 'undefined'].includes(val.toLowerCase())) return;
    if (val.match(/^\d+$/)) return; // Skip pure numbers
    if (!values.has(val)) {
      values.set(val, placeholder);
    }
  }

  // Extract from JSON-LD
  for (const ld of (page.jsonLd || [])) {
    if (ld['@type'] === 'Product' || ld['@type']?.includes('Product')) {
      addValue(ld.name, '{{product.title}}');
      addValue(ld.description, '{{product.description}}');
      addValue(ld.sku, '{{product.sku}}');
      addValue(ld.brand?.name, '{{product.vendor}}');
      addValue(ld.image, '{{product.image}}');
      if (Array.isArray(ld.image)) {
        ld.image.forEach(img => addValue(img, '{{product.image}}'));
      }
      if (ld.offers) {
        const offers = Array.isArray(ld.offers) ? ld.offers : [ld.offers];
        offers.forEach(offer => {
          addValue(offer.price, '{{product.price}}');
          addValue(String(offer.price), '{{product.price}}');
          addValue(offer.url, '{{product.url}}');
        });
      }
    }

    // BreadcrumbList often has product name
    if (ld['@type'] === 'BreadcrumbList' && ld.itemListElement) {
      const last = ld.itemListElement[ld.itemListElement.length - 1];
      if (last?.name) addValue(last.name, '{{product.title}}');
    }
  }

  // Extract from inline data
  const inline = page.inlineData || {};
  for (const key of Object.keys(inline)) {
    const data = inline[key];
    if (!data) continue;

    addValue(data.title, '{{product.title}}');
    addValue(data.name, '{{product.title}}');
    addValue(data.description, '{{product.description}}');
    addValue(data.body_html, '{{product.description}}');
    addValue(data.vendor, '{{product.vendor}}');
    addValue(data.handle, '{{product.handle}}');
    addValue(data.id?.toString(), '{{product.id}}');

    if (data.images) {
      const imgs = Array.isArray(data.images) ? data.images : [data.images];
      imgs.forEach(img => {
        if (typeof img === 'string') addValue(img, '{{product.image}}');
        else if (img?.src) addValue(img.src, '{{product.image}}');
      });
    }

    if (data.variants) {
      data.variants.forEach(v => {
        addValue(v.title, '{{variant.title}}');
        addValue(v.sku, '{{variant.sku}}');
        addValue(String(v.price), '{{product.price}}');
      });
    }
  }

  // Extract product handle from URL
  const urlMatch = page.url.match(/\/products\/([^/?#]+)/);
  if (urlMatch) {
    addValue(urlMatch[1], '{{product.handle}}');
    // Also add URL-decoded version
    addValue(decodeURIComponent(urlMatch[1]), '{{product.handle}}');
  }

  return values;
}

/**
 * Generate template by replacing dynamic content with placeholders
 * PRESERVES all page functionality (scripts, styles, etc.)
 * Only replaces product-specific content with placeholders
 */
function generateTemplate(baseHtml, analysis, jsonLdData, allPages) {
  const dom = new JSDOM(baseHtml);
  const doc = dom.window.document;

  // DO NOT remove scripts - keep full page functionality
  // Only the dynamic product content gets replaced with placeholders

  // Build comprehensive VALUE -> PLACEHOLDER map from ALL pages
  const valueReplacements = new Map();

  // 1. Extract product values from ALL pages (not just the base page)
  for (const page of allPages) {
    const pageValues = extractProductValues(page);
    for (const [val, placeholder] of pageValues) {
      if (!valueReplacements.has(val)) {
        valueReplacements.set(val, placeholder);
      }
    }
  }

  // 2. Also add values from path-based dynamic analysis (as a safety net)
  for (const item of analysis.dynamic) {
    const placeholder = suggestPlaceholder(item.path, item.values, jsonLdData);
    for (const val of item.values) {
      if (val && val.length > 3 && !valueReplacements.has(val)) {
        valueReplacements.set(val, placeholder);
      }
    }
  }

  console.error(`[Extractor] Found ${valueReplacements.size} unique dynamic values to replace`);

  // Sort by length (longest first) to avoid partial replacements
  const sortedReplacements = [...valueReplacements.entries()]
    .sort((a, b) => b[0].length - a[0].length);

  // Helper function to perform replacements on a string
  function replaceValues(str) {
    if (!str) return str;
    for (const [value, placeholder] of sortedReplacements) {
      if (str.includes(value)) {
        str = str.split(value).join(placeholder);
      }
    }
    return str;
  }

  // Replace in text nodes
  function replaceInTextNodes(node) {
    if (node.nodeType === 3) { // Text node
      const original = node.textContent;
      const replaced = replaceValues(original);
      if (replaced !== original) node.textContent = replaced;
    } else if (node.nodeType === 1 && !['SCRIPT', 'STYLE'].includes(node.tagName)) {
      for (const child of Array.from(node.childNodes)) {
        replaceInTextNodes(child);
      }
    }
  }

  replaceInTextNodes(doc.body);

  // Replace in ALL attributes that might contain product data
  const attrsToCheck = [
    'src', 'srcset', 'data-srcset', 'data-src', 'data-image', 'data-img',
    'href', 'alt', 'content', 'title', 'aria-label', 'value', 'data-text',
    'data-product', 'data-product-id', 'data-variant', 'data-handle',
    'data-url', 'data-title', 'data-name', 'data-description', 'data-sku',
    'data-price', 'data-vendor', 'data-media'
  ];

  doc.querySelectorAll('*').forEach(el => {
    // Check all attributes, not just predefined list
    for (const attr of el.getAttributeNames()) {
      let val = el.getAttribute(attr);
      const replaced = replaceValues(val);
      if (replaced !== val) {
        el.setAttribute(attr, replaced);
      }
    }
  });

  // Replace in title
  const title = doc.querySelector('title');
  if (title) {
    title.textContent = replaceValues(title.textContent);
  }

  // Replace in all link tags
  doc.querySelectorAll('link[href]').forEach(link => {
    link.setAttribute('href', replaceValues(link.getAttribute('href')));
  });

  // Replace in JSON-LD scripts
  doc.querySelectorAll('script[type="application/ld+json"]').forEach(script => {
    script.textContent = replaceValues(script.textContent);
  });

  return dom.serialize();
}

/**
 * Validate template against source pages and return leaked content
 */
function validateTemplate(template, pages) {
  const errors = [];

  // Extract all text content from template (excluding placeholders)
  const templateDom = new JSDOM(template);
  const templateTexts = new Set();

  function extractText(node) {
    if (node.nodeType === 3) {
      const text = node.textContent.trim();
      if (text && !text.includes('{{') && text.length > 5) {
        templateTexts.add(text);
      }
    } else if (node.nodeType === 1 && !['SCRIPT', 'STYLE'].includes(node.tagName)) {
      for (const child of node.childNodes) extractText(child);
    }
  }
  extractText(templateDom.window.document.body);

  // Check each template text against all pages
  for (const text of templateTexts) {
    const inPages = pages.map(p => p.html.includes(text));
    const appearsInAll = inPages.every(Boolean);
    const appearsInSome = inPages.some(Boolean) && !appearsInAll;

    if (appearsInSome) {
      errors.push({
        type: 'dynamic_content_leaked',
        text: text.slice(0, 100),
        fullText: text,
        inPages: inPages
      });
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Clean template by removing any content that appears in only SOME pages
 * This catches dynamic content missed by the initial value-based replacement
 */
function cleanLeakedContent(template, pages, maxIterations = 3) {
  let cleaned = template;
  let iteration = 0;

  while (iteration < maxIterations) {
    iteration++;
    const validation = validateTemplate(cleaned, pages);

    if (validation.valid) {
      console.error(`[Extractor] Template cleaned after ${iteration} iteration(s)`);
      break;
    }

    console.error(`[Extractor] Cleanup iteration ${iteration}: removing ${validation.errors.length} leaked items`);

    const dom = new JSDOM(cleaned);
    const doc = dom.window.document;

    // Sort errors by text length (longest first)
    const sortedErrors = [...validation.errors].sort((a, b) =>
      (b.fullText?.length || b.text.length) - (a.fullText?.length || a.text.length)
    );

    // Remove leaked content by finding text nodes containing it
    for (const error of sortedErrors) {
      const textToRemove = error.fullText || error.text;

      // Find and remove/replace text nodes containing this content
      function cleanNode(node) {
        if (node.nodeType === 3) { // Text node
          if (node.textContent.includes(textToRemove)) {
            // Replace with placeholder
            node.textContent = node.textContent.replace(textToRemove, '{{product.content}}');
          }
        } else if (node.nodeType === 1 && !['SCRIPT', 'STYLE'].includes(node.tagName)) {
          for (const child of Array.from(node.childNodes)) {
            cleanNode(child);
          }
        }
      }
      cleanNode(doc.body);

      // Also clean attributes
      doc.querySelectorAll('*').forEach(el => {
        for (const attr of el.getAttributeNames()) {
          let val = el.getAttribute(attr);
          if (val.includes(textToRemove)) {
            val = val.replace(textToRemove, '{{product.content}}');
            el.setAttribute(attr, val);
          }
        }
      });
    }

    cleaned = dom.serialize();
  }

  return cleaned;
}

/**
 * Extract URL pattern from specific URL (replace product handle/ID with placeholder)
 */
function extractUrlPattern(url) {
  try {
    const u = new URL(url);
    let path = u.pathname;

    // Replace product handles with placeholder
    path = path.replace(/\/products\/[^/]+/, '/products/{handle}');
    // Replace numeric IDs
    path = path.replace(/\/\d+\.json/, '/{id}.json');
    path = path.replace(/\/\d+$/, '/{id}');

    return u.origin + path;
  } catch {
    return url;
  }
}

/**
 * Generate hydration code - matches working pre-render-template.html approach
 * Uses CSS selectors to find elements, fetches from full Shopify URL
 */
function generateHydrateCode(analysis) {
  return `// mBoost Template Hydrator v2 - CSS selector based
(function() {
  'use strict';

  // Get handle from URL path (/products/xxx) or query param (?handle=xxx)
  var pathMatch = window.location.pathname.match(/\\/products\\/([^\\/?#]+)/);
  var handle = pathMatch ? pathMatch[1] : new URLSearchParams(window.location.search).get('handle');

  if (!handle) {
    console.log('[mBoost] No product handle found in URL');
    return;
  }

  // Detect shop domain from current page or use default
  var shop = window.location.hostname;
  if (shop === 'localhost' || shop === '127.0.0.1') {
    shop = 'livepadel.ai'; // Default for local testing
  }

  console.log('[mBoost] Loading product:', handle, 'from', shop);

  // Format price in GBP
  function formatPrice(price) {
    var num = parseFloat(price);
    if (isNaN(num)) return '';
    return '£' + num.toFixed(2);
  }

  // Build srcset for responsive images
  function buildSrcset(src, widths) {
    if (!src) return '';
    return widths.map(function(w) {
      var url = src.indexOf('?') > -1 ? src + '&width=' + w : src + '?width=' + w;
      return url + ' ' + w + 'w';
    }).join(', ');
  }

  // Update image element with new src and srcset
  function updateImage(img, src, alt, widths) {
    if (!img || !src) return;
    var srcset = buildSrcset(src, widths || [400, 800, 1200]);
    img.src = src;
    img.srcset = srcset;
    if (img.dataset) {
      img.dataset.src = src;
      img.dataset.srcset = srcset;
    }
    if (alt) img.alt = alt;
    img.style.visibility = 'visible';
  }

  // Fetch from Shopify Product JSON API
  fetch('https://' + shop + '/products/' + handle + '.json')
    .then(function(r) {
      console.log('[mBoost] Response:', r.status);
      if (!r.ok) throw new Error('Product not found: ' + r.status);
      return r.json();
    })
    .then(function(data) {
      var product = data.product;
      var variant = product.variants && product.variants[0] || {};
      var images = product.images || [];
      var primaryImage = images[0] ? images[0].src : '';

      console.log('[mBoost] Rendering:', product.title, '(' + images.length + ' images)');

      // Update title elements
      document.querySelectorAll('.product-title-heading, h1.product-title').forEach(function(el) {
        el.textContent = product.title;
        el.style.visibility = 'visible';
      });

      // Update breadcrumb
      var breadcrumb = document.querySelector('.product-breadcrumb .page-current a, .breadcrumb-current');
      if (breadcrumb) {
        breadcrumb.textContent = product.title;
      }

      // Update prices
      var price = formatPrice(variant.price);
      document.querySelectorAll('.price-item--regular, .product-price, [data-product-price]').forEach(function(el) {
        el.textContent = price;
        el.style.visibility = 'visible';
      });

      // Update vendor
      document.querySelectorAll('.product-vendor, [data-product-vendor]').forEach(function(el) {
        el.textContent = product.vendor || '';
      });

      // Update main product images
      document.querySelectorAll('.product-media img, .product-preview-image').forEach(function(img, i) {
        var imgData = images[i] || images[0];
        if (imgData) {
          updateImage(img, imgData.src, product.title, [493, 990, 1206]);
        }
      });

      // Update thumbnails
      document.querySelectorAll('.thumbnail-list-item img, .product-thumbnail-image').forEach(function(img, i) {
        var imgData = images[i];
        if (imgData) {
          updateImage(img, imgData.src, product.title, [54, 104]);
        }
      });

      // Update page title
      document.title = product.title + ' – ' + shop.replace(/\\..*/, '');

      // Update meta tags
      var ogTitle = document.querySelector('meta[property="og:title"]');
      if (ogTitle) ogTitle.content = product.title;

      var ogImage = document.querySelector('meta[property="og:image"]');
      if (ogImage && primaryImage) ogImage.content = primaryImage;

      // Reveal product area
      var container = document.querySelector('.product-container-main');
      if (container) container.classList.add('pmb-ready');

      console.log('[mBoost] Render complete');
    })
    .catch(function(e) {
      console.error('[mBoost] Error:', e.message);
      console.error('[mBoost] Try: https://' + shop + '/products/' + handle + '.json');
    });
})();`;
}

/**
 * Inject hydration script and CSS into the template
 */
function injectHydrationScript(template, hydrateCode) {
  const dom = new JSDOM(template);
  const doc = dom.window.document;

  // Add CSS to hide content until ready (prevents flash of placeholder content)
  const style = doc.createElement('style');
  style.id = 'mboost-prerender-hide';
  style.textContent = `
/* mBoost: Hide product area until JS populates it */
.product-container-main {
  opacity: 0;
  transition: opacity 0.15s ease;
}
.product-container-main.pmb-ready {
  opacity: 1;
}
`;
  // Insert CSS at start of head
  if (doc.head.firstChild) {
    doc.head.insertBefore(style, doc.head.firstChild);
  } else {
    doc.head.appendChild(style);
  }

  // Wrap hydration in DOMContentLoaded
  const wrappedCode = `
// mBoost Hydrator v2
console.log('[mBoost] Script loaded');
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', function() {
    ${hydrateCode}
  });
} else {
  ${hydrateCode}
}
`;

  // Create script element
  const script = doc.createElement('script');
  script.id = 'mboost-render-script';
  script.textContent = wrappedCode;

  // Insert at END of body (after all elements exist)
  doc.body.appendChild(script);

  return dom.serialize();
}

async function main() {
  const input = process.argv[2];
  if (!input) {
    console.error(JSON.stringify({ error: 'Usage: node extract-template.js \'["url1", "url2", "url3"]\'' }));
    process.exit(1);
  }

  let urls;
  try {
    urls = JSON.parse(input);
  } catch {
    console.error(JSON.stringify({ error: 'Invalid JSON input' }));
    process.exit(1);
  }

  if (!Array.isArray(urls) || urls.length < 2) {
    console.error(JSON.stringify({ error: 'Need at least 2 URLs' }));
    process.exit(1);
  }

  console.error('[Extractor] Launching browser...');
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });

  try {
    console.error(`[Extractor] Rendering ${urls.length} pages...`);
    const pages = await Promise.all(urls.map(url => renderPage(browser, url)));
    const successful = pages.filter(p => p.success);

    if (successful.length < 2) {
      throw new Error(`Only ${successful.length} pages rendered`);
    }

    console.error('[Extractor] Building content map...');
    const contentMap = buildContentMap(successful);

    console.error('[Extractor] Analyzing static vs dynamic content...');
    const analysis = analyzeContent(contentMap, successful);

    console.error(`[Extractor] Found ${analysis.static.length} static, ${analysis.dynamic.length} dynamic positions`);

    const allJsonLd = successful.flatMap(p => p.jsonLd || []);

    console.error('[Extractor] Generating template...');
    let template = generateTemplate(successful[0].html, analysis, allJsonLd, successful);

    console.error('[Extractor] Cleaning leaked content...');
    template = cleanLeakedContent(template, successful);

    console.error('[Extractor] Generating hydration code...');
    const hydrateCode = generateHydrateCode(analysis);

    console.error('[Extractor] Injecting hydration script into template...');
    template = injectHydrationScript(template, hydrateCode);

    console.error('[Extractor] Final validation...');
    const validation = validateTemplate(template, successful);

    if (!validation.valid) {
      console.error(`[Extractor] WARNING: ${validation.errors.length} validation errors`);
      validation.errors.slice(0, 5).forEach(e => console.error(`  - ${e.type}: "${e.text}"`));
    }

    // Collect data sources from all pages
    const dataSources = {
      apiEndpoints: [],
      inlineDataSources: []
    };

    successful.forEach((page, i) => {
      // API endpoints that returned product data
      if (page.dataRequests?.length) {
        page.dataRequests.forEach(req => {
          const existing = dataSources.apiEndpoints.find(e => e.pattern === extractUrlPattern(req.url));
          if (existing) {
            existing.foundOnPages.push(i);
          } else {
            dataSources.apiEndpoints.push({
              pattern: extractUrlPattern(req.url),
              exampleUrl: req.url,
              method: req.method,
              foundOnPages: [i]
            });
          }
        });
      }

      // Inline data sources
      if (page.inlineData && Object.keys(page.inlineData).length) {
        Object.keys(page.inlineData).forEach(key => {
          if (!dataSources.inlineDataSources.includes(key)) {
            dataSources.inlineDataSources.push(key);
          }
        });
      }
    });

    console.log(JSON.stringify({
      success: true,
      template,
      hydrateCode,
      analysis: {
        staticCount: analysis.static.length,
        dynamicCount: analysis.dynamic.length,
        dynamicPositions: analysis.dynamic.map(d => ({
          path: d.path,
          placeholder: suggestPlaceholder(d.path, d.values, allJsonLd),
          sampleValues: d.values
        }))
      },
      dataSources,
      validation,
      metadata: {
        pagesAnalyzed: successful.length,
        baseUrl: successful[0].url
      }
    }, null, 2));

  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(JSON.stringify({ error: err.message }));
  process.exit(1);
});
