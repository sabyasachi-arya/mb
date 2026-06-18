#!/usr/bin/env node
/**
 * Template Extractor v3 - Universal Platform Support
 *
 * Implements the v3 spec:
 * - Structural hashing for node alignment
 * - Platform-agnostic data source detection
 * - Repeating element (array) detection for image galleries
 * - Reconstruction validation (template + data = original EXACTLY)
 *
 * Usage: node extract-template-v3.js '["url1", "url2", "url3"]'
 */

const puppeteer = require('puppeteer');
const { JSDOM } = require('jsdom');
const crypto = require('crypto');

// Simple hash function for structural hashing
function structureHash(nodeName, className, depth, childCount) {
  const input = `${nodeName}|${className}|${depth}|${childCount}`;
  return crypto.createHash('md5').update(input).digest('hex').slice(0, 8);
}

/**
 * Render a page and capture all data
 */
async function renderPage(browser, url) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36');

  // Capture ALL network requests that might contain product data
  const apiCalls = [];
  page.on('response', async (response) => {
    const reqUrl = response.url();
    const contentType = response.headers()['content-type'] || '';

    // Capture JSON responses
    if (contentType.includes('application/json') || reqUrl.endsWith('.json')) {
      try {
        const body = await response.text();
        if (body.length < 500000) {
          apiCalls.push({
            url: reqUrl,
            method: response.request().method(),
            status: response.status(),
            body,
            // Check if it looks like product data (platform-agnostic)
            hasProductData: /title|name|price|image|sku|variant/i.test(body)
          });
        }
      } catch {}
    }
  });

  try {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });

    // Wait for any lazy content
    await autoScroll(page);
    await new Promise(r => setTimeout(r, 2000));

    // Extract JSON-LD (universal structured data)
    const jsonLd = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
        .map(s => { try { return JSON.parse(s.textContent); } catch { return null; } })
        .filter(Boolean);
    });

    // Extract any inline product data (platform-agnostic patterns)
    const inlineData = await page.evaluate(() => {
      const data = {};

      // Check common patterns across platforms
      const patterns = [
        'product', 'productData', 'productInfo', 'item', 'itemData',
        '__PRODUCT__', '__INITIAL_STATE__', '__PRELOADED_STATE__',
        'ShopifyAnalytics', 'dataLayer', 'gtag'
      ];

      for (const p of patterns) {
        if (window[p]) data[p] = window[p];
      }

      // Look for meta tags with product data
      document.querySelectorAll('meta[property^="product:"], meta[name^="product"]').forEach(m => {
        const key = m.getAttribute('property') || m.getAttribute('name');
        data[key] = m.content;
      });

      return data;
    });

    const html = await page.content();
    await page.close();

    return {
      url,
      success: true,
      html,
      jsonLd,
      apiCalls: apiCalls.filter(c => c.hasProductData),
      inlineData
    };
  } catch (error) {
    await page.close();
    return { url, success: false, error: error.message };
  }
}

/**
 * Auto-scroll to trigger lazy loading
 */
async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      let totalHeight = 0;
      const distance = 300;
      const timer = setInterval(() => {
        window.scrollBy(0, distance);
        totalHeight += distance;
        if (totalHeight >= document.body.scrollHeight) {
          clearInterval(timer);
          window.scrollTo(0, 0);
          resolve();
        }
      }, 100);
    });
  });
}

/**
 * Build structural hash tree for a DOM
 * Returns map of structureHash -> { path, content, attributes }
 */
function buildStructureTree(html) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const tree = new Map();

  function walk(node, path = [], depth = 0) {
    if (!node || node.nodeType !== 1) return;

    const tagName = node.tagName.toLowerCase();
    if (['script', 'style', 'noscript', 'svg', 'path'].includes(tagName)) return;

    // Get stable class (ignore dynamic classes)
    const classes = (node.className || '').toString().split(/\s+/)
      .filter(c => c && !c.match(/\d{4,}/) && !c.match(/^(js-|is-|has-|active|open|show)/))
      .sort()
      .join(' ');

    const childCount = Array.from(node.children).filter(c =>
      !['script', 'style', 'noscript'].includes(c.tagName?.toLowerCase())
    ).length;

    const hash = structureHash(tagName, classes, depth, childCount);
    const currentPath = [...path, `${tagName}[${hash}]`].join('/');

    // Store node info
    const nodeInfo = {
      path: currentPath,
      hash,
      tagName,
      depth,
      classes,
      textContent: '',
      attributes: {}
    };

    // Get direct text content (not from children)
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const text = child.textContent.trim();
        if (text) nodeInfo.textContent += text + ' ';
      }
    }
    nodeInfo.textContent = nodeInfo.textContent.trim();

    // Get relevant attributes
    const attrsToCapture = ['src', 'srcset', 'data-src', 'data-srcset', 'href', 'alt',
                           'content', 'title', 'value', 'data-url', 'data-id'];
    for (const attr of attrsToCapture) {
      if (node.hasAttribute(attr)) {
        nodeInfo.attributes[attr] = node.getAttribute(attr);
      }
    }

    tree.set(currentPath, nodeInfo);

    // Recurse to children
    Array.from(node.children).forEach((child, i) => {
      walk(child, [...path, `${tagName}[${hash}]:${i}`], depth + 1);
    });
  }

  walk(doc.body);
  return tree;
}

/**
 * Compare structure trees to find dynamic content
 * Content at same structural position that DIFFERS = dynamic
 */
function compareStructures(trees, pages) {
  const analysis = {
    static: [],    // Same across all pages
    dynamic: [],   // Different across pages
    repeating: []  // Patterns that repeat (arrays)
  };

  // Get all paths that exist in ALL pages
  const allPaths = new Set();
  trees[0].forEach((_, path) => allPaths.add(path));

  for (const path of allPaths) {
    const nodesAtPath = trees.map(t => t.get(path)).filter(Boolean);
    if (nodesAtPath.length !== trees.length) continue; // Path must exist in all

    // Compare text content
    const textValues = nodesAtPath.map(n => n.textContent).filter(t => t);
    if (textValues.length === trees.length) {
      const unique = [...new Set(textValues)];
      if (unique.length === 1) {
        analysis.static.push({ path, type: 'text', value: unique[0] });
      } else if (unique.length > 1) {
        analysis.dynamic.push({ path, type: 'text', values: textValues });
      }
    }

    // Compare attributes
    const firstNode = nodesAtPath[0];
    for (const attr of Object.keys(firstNode.attributes)) {
      const attrValues = nodesAtPath.map(n => n.attributes[attr]).filter(v => v);
      if (attrValues.length === trees.length) {
        const unique = [...new Set(attrValues)];
        if (unique.length === 1) {
          analysis.static.push({ path, type: 'attr', attr, value: unique[0] });
        } else if (unique.length > 1) {
          analysis.dynamic.push({ path, type: 'attr', attr, values: attrValues });
        }
      }
    }
  }

  // Detect repeating patterns (for image galleries, etc.)
  detectRepeatingPatterns(trees, analysis);

  return analysis;
}

/**
 * Detect repeating element patterns (like image galleries)
 * These need array placeholder syntax
 */
function detectRepeatingPatterns(trees, analysis) {
  // Look for paths that contain sequential indices and have varying counts
  const pathPatterns = new Map(); // base pattern -> counts per page

  trees[0].forEach((node, path) => {
    // Match patterns like "ul[hash]:0/li[hash]" where the index varies
    const match = path.match(/^(.+):(\d+)\/([^/]+)$/);
    if (match) {
      const basePattern = match[1] + ':*/' + match[3];
      if (!pathPatterns.has(basePattern)) {
        pathPatterns.set(basePattern, []);
      }
    }
  });

  // Count occurrences of each pattern per page
  for (const [pattern, _] of pathPatterns) {
    const counts = trees.map(tree => {
      let count = 0;
      tree.forEach((_, path) => {
        const regex = new RegExp('^' + pattern.replace(':*/', ':\\d+/').replace(/\[/g, '\\[').replace(/\]/g, '\\]'));
        if (regex.test(path)) count++;
      });
      return count;
    });

    // If counts vary across pages, this is a repeating/array element
    if (new Set(counts).size > 1) {
      analysis.repeating.push({
        pattern,
        countsPerPage: counts,
        isArray: true
      });
    }
  }
}

/**
 * Extract product data from all captured sources
 * Platform-agnostic: works with any e-commerce site
 */
function extractProductData(page) {
  const data = {
    title: null,
    price: null,
    images: [],
    description: null,
    vendor: null,
    sku: null,
    id: null,
    handle: null,
    url: page.url
  };

  // Extract from JSON-LD (universal)
  for (const ld of (page.jsonLd || [])) {
    if (ld['@type'] === 'Product' || ld['@type']?.includes('Product')) {
      data.title = data.title || ld.name;
      data.description = data.description || ld.description;
      data.sku = data.sku || ld.sku;
      data.vendor = data.vendor || ld.brand?.name;

      if (ld.image) {
        const imgs = Array.isArray(ld.image) ? ld.image : [ld.image];
        data.images.push(...imgs.filter(i => typeof i === 'string'));
      }

      if (ld.offers) {
        const offers = Array.isArray(ld.offers) ? ld.offers : [ld.offers];
        data.price = data.price || offers[0]?.price;
      }
    }
  }

  // Extract from API responses
  for (const api of (page.apiCalls || [])) {
    try {
      const json = JSON.parse(api.body);
      const product = json.product || json.data?.product || json.item || json;

      if (product && typeof product === 'object') {
        data.title = data.title || product.title || product.name;
        data.price = data.price || product.price || product.variants?.[0]?.price;
        data.description = data.description || product.description || product.body_html;
        data.vendor = data.vendor || product.vendor || product.brand;
        data.id = data.id || product.id;
        data.handle = data.handle || product.handle || product.slug;

        if (product.images) {
          const imgs = Array.isArray(product.images) ? product.images : [product.images];
          for (const img of imgs) {
            const src = typeof img === 'string' ? img : img.src || img.url;
            if (src && !data.images.includes(src)) data.images.push(src);
          }
        }
      }
    } catch {}
  }

  // Extract handle from URL
  const urlMatch = page.url.match(/\/products?\/([^/?#]+)/i);
  if (urlMatch) {
    data.handle = data.handle || urlMatch[1];
  }

  return data;
}

/**
 * Generate universal placeholder name based on content
 */
function inferPlaceholder(path, values, type, attr) {
  const pathLower = path.toLowerCase();
  const sample = values?.[0] || '';

  // Check for image-related
  if (attr === 'src' || attr === 'srcset' || pathLower.includes('img') || pathLower.includes('image')) {
    if (pathLower.includes('thumb')) return '{{images[i].thumbnail}}';
    return '{{images[i].src}}';
  }

  // Check for title
  if (pathLower.includes('title') || pathLower.includes('h1') || pathLower.includes('heading')) {
    return '{{product.title}}';
  }

  // Check for price
  if (pathLower.includes('price') || /^[\$£€]?\s*\d+[.,]?\d*/.test(sample)) {
    return '{{product.price}}';
  }

  // Check for URL
  if (attr === 'href' && sample.includes('/product')) {
    return '{{product.url}}';
  }

  // Check for alt text
  if (attr === 'alt') {
    return '{{product.title}}';
  }

  // Check for description
  if (pathLower.includes('description') || pathLower.includes('content')) {
    return '{{product.description}}';
  }

  return '{{dynamic}}';
}

/**
 * Generate the template by replacing dynamic content with placeholders
 */
function generateTemplate(baseHtml, analysis, productDataList) {
  const dom = new JSDOM(baseHtml);
  const doc = dom.window.document;

  // Build value -> placeholder map from ALL pages
  const replacements = new Map();

  // 1. From extracted product data (all pages)
  for (const data of productDataList) {
    if (data.title) replacements.set(data.title, '{{product.title}}');
    if (data.price) replacements.set(String(data.price), '{{product.price}}');
    if (data.description) replacements.set(data.description, '{{product.description}}');
    if (data.vendor) replacements.set(data.vendor, '{{product.vendor}}');
    if (data.sku) replacements.set(data.sku, '{{product.sku}}');
    if (data.id) replacements.set(String(data.id), '{{product.id}}');
    if (data.handle) replacements.set(data.handle, '{{product.handle}}');

    // Images - each unique image URL
    data.images.forEach((img, i) => {
      // Don't replace with index - just mark as image placeholder
      replacements.set(img, '{{product.image}}');
    });
  }

  // 2. From dynamic analysis
  for (const item of analysis.dynamic) {
    const placeholder = inferPlaceholder(item.path, item.values, item.type, item.attr);
    for (const val of item.values) {
      if (val && val.length > 3 && !replacements.has(val)) {
        replacements.set(val, placeholder);
      }
    }
  }

  console.error(`[Extractor] ${replacements.size} unique values to replace`);

  // Sort by length (longest first) to avoid partial replacements
  const sorted = [...replacements.entries()].sort((a, b) => b[0].length - a[0].length);

  // Replace function
  function replaceAll(str) {
    if (!str) return str;
    for (const [val, placeholder] of sorted) {
      if (str.includes(val)) {
        str = str.split(val).join(placeholder);
      }
    }
    return str;
  }

  // Replace in text nodes
  function replaceInText(node) {
    if (node.nodeType === 3) {
      const original = node.textContent;
      const replaced = replaceAll(original);
      if (replaced !== original) node.textContent = replaced;
    } else if (node.nodeType === 1 && !['SCRIPT', 'STYLE'].includes(node.tagName)) {
      for (const child of Array.from(node.childNodes)) {
        replaceInText(child);
      }
    }
  }
  replaceInText(doc.body);

  // Replace in attributes
  doc.querySelectorAll('*').forEach(el => {
    for (const attr of el.getAttributeNames()) {
      const val = el.getAttribute(attr);
      const replaced = replaceAll(val);
      if (replaced !== val) {
        el.setAttribute(attr, replaced);
      }
    }
  });

  // Replace in title
  if (doc.querySelector('title')) {
    doc.querySelector('title').textContent = replaceAll(doc.querySelector('title').textContent);
  }

  // Replace in JSON-LD
  doc.querySelectorAll('script[type="application/ld+json"]').forEach(s => {
    s.textContent = replaceAll(s.textContent);
  });

  return dom.serialize();
}

/**
 * Validate template by reconstruction
 * Template + product data should equal original page (normalized)
 */
function validateReconstruction(template, productData, originalHtml) {
  // Hydrate template with product data
  let hydrated = template;

  // Replace placeholders with actual values
  hydrated = hydrated.replace(/\{\{product\.title\}\}/g, productData.title || '');
  hydrated = hydrated.replace(/\{\{product\.price\}\}/g, productData.price || '');
  hydrated = hydrated.replace(/\{\{product\.description\}\}/g, productData.description || '');
  hydrated = hydrated.replace(/\{\{product\.vendor\}\}/g, productData.vendor || '');
  hydrated = hydrated.replace(/\{\{product\.handle\}\}/g, productData.handle || '');
  hydrated = hydrated.replace(/\{\{product\.id\}\}/g, productData.id || '');
  hydrated = hydrated.replace(/\{\{product\.sku\}\}/g, productData.sku || '');
  hydrated = hydrated.replace(/\{\{product\.url\}\}/g, productData.url || '');

  // For images, replace with first image (simplified)
  const primaryImage = productData.images[0] || '';
  hydrated = hydrated.replace(/\{\{product\.image\}\}/g, primaryImage);
  hydrated = hydrated.replace(/\{\{images\[i\]\.src\}\}/g, primaryImage);
  hydrated = hydrated.replace(/\{\{images\[i\]\.thumbnail\}\}/g, primaryImage);

  // Remove remaining placeholders
  hydrated = hydrated.replace(/\{\{[^}]+\}\}/g, '');

  // Normalize both for comparison
  function normalize(html) {
    return html
      // Remove dynamic/session data
      .replace(/nonce="[^"]+"/g, '')
      .replace(/data-shopify-[a-z]+="[^"]+"/g, '')
      .replace(/data-analytics[^"]*="[^"]+"/g, '')
      // Normalize whitespace
      .replace(/\s+/g, ' ')
      .replace(/>\s+</g, '><')
      .trim();
  }

  const normalizedHydrated = normalize(hydrated);
  const normalizedOriginal = normalize(originalHtml);

  // Find differences
  const differences = [];

  // Compare key elements
  const hydratedDom = new JSDOM(hydrated);
  const originalDom = new JSDOM(originalHtml);

  // Check title
  const hydratedTitle = hydratedDom.window.document.querySelector('title')?.textContent?.trim();
  const originalTitle = originalDom.window.document.querySelector('title')?.textContent?.trim();
  if (hydratedTitle !== originalTitle) {
    differences.push({ element: 'title', hydrated: hydratedTitle, original: originalTitle });
  }

  // Check h1
  const hydratedH1 = hydratedDom.window.document.querySelector('h1')?.textContent?.trim();
  const originalH1 = originalDom.window.document.querySelector('h1')?.textContent?.trim();
  if (hydratedH1 !== originalH1) {
    differences.push({ element: 'h1', hydrated: hydratedH1, original: originalH1 });
  }

  // Check price (look for common patterns)
  const priceSelectors = ['.price', '[class*="price"]', '[data-price]'];
  for (const sel of priceSelectors) {
    const hydratedPrice = hydratedDom.window.document.querySelector(sel)?.textContent?.trim();
    const originalPrice = originalDom.window.document.querySelector(sel)?.textContent?.trim();
    if (hydratedPrice && originalPrice && hydratedPrice !== originalPrice) {
      differences.push({ element: `price (${sel})`, hydrated: hydratedPrice, original: originalPrice });
      break;
    }
  }

  // Check image count
  const hydratedImgCount = hydratedDom.window.document.querySelectorAll('img[src*="product"], .product-media img').length;
  const originalImgCount = originalDom.window.document.querySelectorAll('img[src*="product"], .product-media img').length;
  if (hydratedImgCount !== originalImgCount) {
    differences.push({ element: 'image_count', hydrated: hydratedImgCount, original: originalImgCount });
  }

  return {
    valid: differences.length === 0,
    differences,
    similarity: calculateSimilarity(normalizedHydrated, normalizedOriginal)
  };
}

/**
 * Calculate text similarity (0-100%)
 */
function calculateSimilarity(str1, str2) {
  if (str1 === str2) return 100;

  const len1 = str1.length;
  const len2 = str2.length;
  const maxLen = Math.max(len1, len2);

  if (maxLen === 0) return 100;

  // Simple character-level comparison
  let matches = 0;
  const minLen = Math.min(len1, len2);
  for (let i = 0; i < minLen; i++) {
    if (str1[i] === str2[i]) matches++;
  }

  return Math.round((matches / maxLen) * 100);
}

/**
 * Detect API endpoint pattern (platform-agnostic)
 */
function detectApiPattern(apiCalls) {
  const patterns = [];

  for (const call of apiCalls) {
    try {
      const url = new URL(call.url);
      let pattern = url.origin + url.pathname;

      // Replace product-specific parts with placeholders
      pattern = pattern.replace(/\/products?\/[^/]+/i, '/products/{handle}');
      pattern = pattern.replace(/\/\d+\.json$/, '/{id}.json');
      pattern = pattern.replace(/\/\d+$/, '/{id}');

      if (!patterns.find(p => p.pattern === pattern)) {
        patterns.push({
          pattern,
          example: call.url,
          method: call.method
        });
      }
    } catch {}
  }

  return patterns;
}

/**
 * Generate platform-agnostic hydration code
 */
function generateHydrationCode(apiPatterns, productDataSample) {
  // Detect the primary API endpoint pattern
  const primaryApi = apiPatterns[0];

  return `// mBoost Universal Hydrator v3
// Auto-generated - works with any e-commerce platform
(function() {
  'use strict';

  // Extract product identifier from URL
  function getProductId() {
    // Common URL patterns
    var patterns = [
      /\\/products?\\/([^\\/?#]+)/i,  // /products/handle or /product/handle
      /\\/p\\/([^\\/?#]+)/i,           // /p/handle (short form)
      /\\/item\\/([^\\/?#]+)/i,        // /item/id
      /[?&](?:product|id|sku)=([^&]+)/i  // query params
    ];

    for (var p of patterns) {
      var match = window.location.href.match(p);
      if (match) return decodeURIComponent(match[1]);
    }

    return null;
  }

  var productId = getProductId();
  if (!productId) {
    console.log('[mBoost] No product ID found in URL');
    return;
  }

  console.log('[mBoost] Loading product:', productId);

  // Detect data source from page
  function findDataSource() {
    // Check for inline product data (common across platforms)
    if (window.product) return { type: 'inline', data: window.product };
    if (window.productData) return { type: 'inline', data: window.productData };
    if (window.__PRODUCT__) return { type: 'inline', data: window.__PRODUCT__ };

    // Check JSON-LD
    var ldScripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (var s of ldScripts) {
      try {
        var ld = JSON.parse(s.textContent);
        if (ld['@type'] === 'Product') return { type: 'jsonld', data: ld };
      } catch {}
    }

    // Fall back to API fetch
    return { type: 'api', endpoint: buildApiUrl(productId) };
  }

  // Build API URL based on detected patterns
  function buildApiUrl(id) {
    var origin = window.location.origin;

    // Try common API patterns
    var patterns = [
      origin + '/products/' + id + '.json',     // Shopify
      origin + '/api/products/' + id,           // Generic REST
      origin + '/api/v1/products/' + id,        // Versioned API
      origin + '/_api/product/' + id,           // Alternative
    ];

    return patterns[0]; // Start with most common
  }

  // Normalize product data from any format
  function normalizeProduct(data) {
    // Handle wrapped responses
    var product = data.product || data.data?.product || data.item || data;

    return {
      title: product.title || product.name || '',
      price: product.price || product.variants?.[0]?.price || product.offers?.[0]?.price || '',
      description: product.description || product.body_html || '',
      vendor: product.vendor || product.brand?.name || product.brand || '',
      images: extractImages(product),
      variants: product.variants || [],
      id: product.id || '',
      handle: product.handle || product.slug || productId
    };
  }

  function extractImages(product) {
    var images = [];

    if (product.images) {
      var imgs = Array.isArray(product.images) ? product.images : [product.images];
      imgs.forEach(function(img) {
        var src = typeof img === 'string' ? img : (img.src || img.url);
        if (src) images.push({ src: src });
      });
    }

    // JSON-LD format
    if (product.image) {
      var imgs = Array.isArray(product.image) ? product.image : [product.image];
      imgs.forEach(function(img) {
        var src = typeof img === 'string' ? img : (img.url || img);
        if (src && !images.find(function(i) { return i.src === src; })) {
          images.push({ src: src });
        }
      });
    }

    return images;
  }

  // Format price (detect currency from page)
  function formatPrice(price) {
    if (!price) return '';
    var num = parseFloat(String(price).replace(/[^\\d.]/g, ''));
    if (isNaN(num)) return String(price);

    // Detect currency symbol from existing prices on page
    var existingPrice = document.querySelector('[class*="price"]')?.textContent || '';
    var symbol = existingPrice.match(/^([\\$\\£\\€])/)?.[1] || '$';

    return symbol + num.toFixed(2);
  }

  // Update the page with product data
  function render(product) {
    console.log('[mBoost] Rendering:', product.title);

    // Title
    document.querySelectorAll('h1, .product-title, [class*="title"]').forEach(function(el) {
      if (el.textContent.includes('{{') || el.closest('.product-info, .product-details, main')) {
        el.textContent = product.title;
      }
    });

    // Price
    document.querySelectorAll('.price, [class*="price"], [data-price]').forEach(function(el) {
      if (el.textContent.includes('{{') || el.closest('.product-info, .product-details')) {
        el.textContent = formatPrice(product.price);
      }
    });

    // Images
    var imageEls = document.querySelectorAll('.product-media img, .product-image img, [class*="gallery"] img');
    imageEls.forEach(function(img, i) {
      var imgData = product.images[i] || product.images[0];
      if (imgData) {
        img.src = imgData.src;
        img.alt = product.title;
      }
    });

    // Update page title
    if (product.title) {
      document.title = product.title + ' | ' + window.location.hostname;
    }

    // Update meta tags
    var ogTitle = document.querySelector('meta[property="og:title"]');
    if (ogTitle) ogTitle.content = product.title;

    // Reveal content
    var container = document.querySelector('.product-container, .product-main, main');
    if (container) container.classList.add('pmb-ready');

    console.log('[mBoost] Render complete');
  }

  // Main execution
  var source = findDataSource();

  if (source.type === 'inline' || source.type === 'jsonld') {
    render(normalizeProduct(source.data));
  } else {
    // Fetch from API
    fetch(source.endpoint)
      .then(function(r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function(data) {
        render(normalizeProduct(data));
      })
      .catch(function(e) {
        console.error('[mBoost] Error:', e.message);
      });
  }
})();`;
}

/**
 * Inject hydration into template
 */
function injectHydration(template, hydrateCode) {
  const dom = new JSDOM(template);
  const doc = dom.window.document;

  // Add hide-until-ready CSS
  const style = doc.createElement('style');
  style.id = 'mboost-hide';
  style.textContent = `
.product-container, .product-main, main { opacity: 0; transition: opacity 0.15s; }
.pmb-ready { opacity: 1 !important; }
`;
  doc.head.insertBefore(style, doc.head.firstChild);

  // Add hydration script
  const script = doc.createElement('script');
  script.id = 'mboost-hydrate';
  script.textContent = `
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', function() { ${hydrateCode} });
} else {
  ${hydrateCode}
}`;
  doc.body.appendChild(script);

  return dom.serialize();
}

/**
 * Main
 */
async function main() {
  const input = process.argv[2];
  if (!input) {
    console.error('Usage: node extract-template-v3.js \'["url1", "url2", "url3"]\'');
    process.exit(1);
  }

  let urls;
  try {
    urls = JSON.parse(input);
  } catch {
    console.error('Invalid JSON input');
    process.exit(1);
  }

  if (!Array.isArray(urls) || urls.length < 2) {
    console.error('Need at least 2 URLs for differential analysis');
    process.exit(1);
  }

  console.error(`[v3] Launching browser...`);
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    timeout: 30000
  });

  try {
    // Render all pages
    console.error(`[v3] Rendering ${urls.length} pages...`);
    const pages = await Promise.all(urls.map(url => renderPage(browser, url)));
    const successful = pages.filter(p => p.success);

    if (successful.length < 2) {
      throw new Error(`Only ${successful.length} pages rendered successfully`);
    }

    console.error(`[v3] ${successful.length}/${urls.length} pages rendered`);

    // Build structure trees
    console.error(`[v3] Building structure trees...`);
    const trees = successful.map(p => buildStructureTree(p.html));

    // Compare structures
    console.error(`[v3] Comparing structures...`);
    const analysis = compareStructures(trees, successful);
    console.error(`[v3] Found: ${analysis.static.length} static, ${analysis.dynamic.length} dynamic, ${analysis.repeating.length} repeating`);

    // Extract product data from all pages
    const productDataList = successful.map(p => extractProductData(p));

    // Detect API patterns
    const allApiCalls = successful.flatMap(p => p.apiCalls || []);
    const apiPatterns = detectApiPattern(allApiCalls);
    console.error(`[v3] Detected ${apiPatterns.length} API patterns`);

    // Generate template
    console.error(`[v3] Generating template...`);
    let template = generateTemplate(successful[0].html, analysis, productDataList);

    // Generate hydration code
    console.error(`[v3] Generating hydration code...`);
    const hydrateCode = generateHydrationCode(apiPatterns, productDataList[0]);

    // Inject hydration
    template = injectHydration(template, hydrateCode);

    // Validate reconstruction for page 2
    console.error(`[v3] Validating reconstruction...`);
    const validation = validateReconstruction(template, productDataList[1], successful[1].html);

    if (!validation.valid) {
      console.error(`[v3] WARNING: Reconstruction has ${validation.differences.length} differences`);
      validation.differences.forEach(d => {
        const hydrated = String(d.hydrated || '').slice(0, 50);
        const original = String(d.original || '').slice(0, 50);
        console.error(`  - ${d.element}: "${hydrated}" vs "${original}"`);
      });
    }
    console.error(`[v3] Similarity: ${validation.similarity}%`);

    // Output
    console.log(JSON.stringify({
      success: true,
      template,
      hydrateCode,
      analysis: {
        staticCount: analysis.static.length,
        dynamicCount: analysis.dynamic.length,
        repeatingCount: analysis.repeating.length,
        repeatingPatterns: analysis.repeating
      },
      apiPatterns,
      productData: productDataList,
      validation,
      metadata: {
        pagesAnalyzed: successful.length,
        baseUrl: successful[0].url,
        extractorVersion: '3.0'
      }
    }, null, 2));

  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(`Fatal: ${err.message}`);
  process.exit(1);
});
