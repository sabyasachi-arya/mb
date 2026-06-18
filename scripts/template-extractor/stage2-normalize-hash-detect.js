#!/usr/bin/env node
/**
 * mBoost Template Extraction - Stages 3, 4, 5
 *
 * Stage 3: DOM Normalisation - Remove non-deterministic elements
 * Stage 4: Structural Hashing - Hash each node for alignment
 * Stage 5: Dynamic Content Detection - Find content that differs across pages
 *
 * Following spec: mboost_template_extraction_spec_v3.md
 *
 * Outputs:
 * - normalized/page{N}_normalized.html
 * - hash/page{N}_hashes.json
 * - diff/dynamic_fields.json
 *
 * Usage: node stage3-5-normalize-hash-detect.js <job_id>
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const crypto = require('crypto');

// MurmurHash-like simple hash (per spec)
function structureHash(nodeName, className, depth, childCount) {
  const input = `${nodeName}|${className}|${depth}|${childCount}`;
  return crypto.createHash('md5').update(input).digest('hex').slice(0, 8);
}

/**
 * Stage 3: DOM Normalisation
 * Remove non-deterministic elements per spec
 */
function normalizeDOM(html) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;

  // Remove ONLY analytics/tracking scripts - KEEP theme scripts for interactivity
  // Analytics patterns to remove
  const analyticsPatterns = [
    /google-analytics|googletagmanager|gtag|gtm\.js/i,
    /facebook\.net|fbevents|fbq/i,
    /hotjar|clarity|segment|mixpanel/i,
    /pixel|analytics|tracking/i,
    /shopify-analytics|monorail/i,
    /trekkie|checkout\.shopifycs/i,
    /klaviyo|mailchimp|hubspot/i,
    /gorgias|zendesk|intercom|crisp/i
  ];

  doc.querySelectorAll('script').forEach(el => {
    const src = el.getAttribute('src') || '';
    const content = el.textContent || '';

    // Check if script is analytics/tracking
    const isAnalytics = analyticsPatterns.some(pattern =>
      pattern.test(src) || pattern.test(content)
    );

    // Also remove inline scripts with product-specific data (JSON-LD, etc.)
    const hasProductData = content.includes('"@type":"Product"') ||
      content.includes('window.ShopifyAnalytics') ||
      content.includes('window.shopifyUrls') ||
      content.includes('window.gprData');

    if (isAnalytics || hasProductData) {
      el.remove();
    }
    // Keep all other scripts (theme JS, sliders, lazy-loading, etc.)
  });

  // Remove analytics/tracking pixels (per spec)
  doc.querySelectorAll('img[src*="pixel"], img[src*="analytics"], img[src*="track"]').forEach(el => el.remove());
  doc.querySelectorAll('iframe[src*="pixel"], iframe[src*="analytics"]').forEach(el => el.remove());

  // Remove noscript tags
  doc.querySelectorAll('noscript').forEach(el => el.remove());

  // Remove comments
  const removeComments = (node) => {
    const childNodes = Array.from(node.childNodes);
    for (const child of childNodes) {
      if (child.nodeType === 8) { // Comment node
        child.remove();
      } else if (child.nodeType === 1) {
        removeComments(child);
      }
    }
  };
  removeComments(doc.body);

  // Remove dynamic/session attributes
  const dynamicAttrs = [
    'data-shopify-storefront-access-token',
    'data-session',
    'data-checkout',
    'data-cart',
    'data-analytics',
    'nonce'
  ];

  doc.querySelectorAll('*').forEach(el => {
    dynamicAttrs.forEach(attr => el.removeAttribute(attr));

    // Remove random IDs (numeric IDs > 5 digits)
    const id = el.getAttribute('id');
    if (id && /^\d{6,}$/.test(id)) {
      el.removeAttribute('id');
    }
  });

  // Normalize whitespace in text nodes
  const normalizeText = (node) => {
    if (node.nodeType === 3) { // Text node
      node.textContent = node.textContent.replace(/\s+/g, ' ');
    } else if (node.nodeType === 1) {
      Array.from(node.childNodes).forEach(normalizeText);
    }
  };
  normalizeText(doc.body);

  return dom.serialize();
}

/**
 * Stage 4: Structural Hashing
 * Create hash tree for node alignment
 */
function buildHashTree(html) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const hashTree = [];

  function walk(node, depth = 0, index = 0, parentPath = '') {
    if (!node || node.nodeType !== 1) return;

    const tagName = node.tagName.toLowerCase();
    if (['style', 'link', 'meta'].includes(tagName)) return;

    // Get stable classes (exclude dynamic/state classes)
    const classes = (node.className || '').toString().split(/\s+/)
      .filter(c => c && !c.match(/\d{5,}/) && !c.match(/^(js-|is-|has-|active|open|loading)/))
      .sort()
      .join(' ');

    // Count meaningful children
    const childCount = Array.from(node.children).filter(c =>
      !['style', 'link', 'meta'].includes(c.tagName?.toLowerCase())
    ).length;

    const hash = structureHash(tagName, classes, depth, childCount);
    const nodePath = parentPath ? `${parentPath}/${tagName}[${index}]` : tagName;

    // Get direct text content (not from children)
    let textContent = '';
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const text = child.textContent.trim();
        if (text) textContent += text + ' ';
      }
    }
    textContent = textContent.trim();

    // Get important attributes
    const attributes = {};
    const attrsToCapture = ['src', 'srcset', 'data-src', 'data-srcset', 'href', 'alt', 'content', 'title', 'value', 'data-url'];
    for (const attr of attrsToCapture) {
      if (node.hasAttribute(attr)) {
        attributes[attr] = node.getAttribute(attr);
      }
    }

    hashTree.push({
      path: nodePath,
      hash,
      tagName,
      depth,
      index,
      classes,
      childCount,
      textContent: textContent.slice(0, 500), // Truncate long content
      attributes,
      hasText: textContent.length > 0,
      hasAttrs: Object.keys(attributes).length > 0
    });

    // Recurse to children
    Array.from(node.children).forEach((child, i) => {
      walk(child, depth + 1, i, nodePath);
    });
  }

  walk(doc.body);
  return hashTree;
}

/**
 * Stage 5: Dynamic Content Detection
 * Compare hash trees to find dynamic content
 */
function detectDynamicContent(hashTrees, pageUrls) {
  const dynamicFields = [];
  const staticFields = [];

  // Build path-to-nodes map for each page
  const pathMaps = hashTrees.map(tree => {
    const map = new Map();
    for (const node of tree) {
      map.set(node.path, node);
    }
    return map;
  });

  // Get all paths from first page
  const basePaths = new Set(hashTrees[0].map(n => n.path));

  for (const path of basePaths) {
    // Check if path exists in all pages
    const nodes = pathMaps.map(pm => pm.get(path));
    if (!nodes.every(n => n)) continue;

    // Check structural alignment (hash should match)
    const hashes = nodes.map(n => n.hash);
    const structurallyAligned = hashes.every(h => h === hashes[0]);

    if (!structurallyAligned) continue;

    // Compare text content
    const textValues = nodes.map(n => n.textContent);
    const uniqueTexts = [...new Set(textValues.filter(t => t))];

    if (uniqueTexts.length > 1) {
      // Text differs across pages = DYNAMIC
      dynamicFields.push({
        path,
        type: 'text',
        values: textValues,
        placeholder: inferPlaceholder(path, textValues, 'text')
      });
    } else if (uniqueTexts.length === 1 && uniqueTexts[0]) {
      staticFields.push({
        path,
        type: 'text',
        value: uniqueTexts[0]
      });
    }

    // Compare each attribute
    const firstNode = nodes[0];
    for (const attr of Object.keys(firstNode.attributes)) {
      const attrValues = nodes.map(n => n.attributes[attr]);
      const uniqueAttrs = [...new Set(attrValues.filter(a => a))];

      if (uniqueAttrs.length > 1) {
        // Attribute differs = DYNAMIC
        dynamicFields.push({
          path,
          type: 'attr',
          attr,
          values: attrValues,
          placeholder: inferPlaceholder(path, attrValues, 'attr', attr)
        });
      } else if (uniqueAttrs.length === 1) {
        staticFields.push({
          path,
          type: 'attr',
          attr,
          value: uniqueAttrs[0]
        });
      }
    }
  }

  return { dynamicFields, staticFields };
}

/**
 * Infer semantic placeholder name
 */
function inferPlaceholder(path, values, type, attr = null) {
  const pathLower = path.toLowerCase();
  const sample = values.find(v => v) || '';

  // Image attributes
  if (attr === 'src' || attr === 'srcset' || attr === 'data-src') {
    if (pathLower.includes('thumb')) return '{{product.thumbnail}}';
    if (pathLower.includes('gallery') || pathLower.includes('media')) return '{{product.image}}';
    return '{{product.image}}';
  }

  // Title/heading
  if (pathLower.includes('h1') || pathLower.includes('title') || pathLower.includes('heading')) {
    return '{{product.title}}';
  }

  // Price
  if (pathLower.includes('price') || /^[\$£€]?\d+[.,]\d{2}/.test(sample)) {
    if (pathLower.includes('regular') || pathLower.includes('compare')) {
      return '{{product.compare_at_price}}';
    }
    return '{{product.price}}';
  }

  // Alt text
  if (attr === 'alt') {
    return '{{product.title}}';
  }

  // URL/href
  if (attr === 'href' && sample.includes('/products/')) {
    return '{{product.url}}';
  }

  // Vendor
  if (pathLower.includes('vendor') || pathLower.includes('brand')) {
    return '{{product.vendor}}';
  }

  // Description
  if (pathLower.includes('description') || pathLower.includes('content')) {
    return '{{product.description}}';
  }

  // Variant ID (hidden inputs)
  if (attr === 'value' && pathLower.includes('input')) {
    if (pathLower.includes('variant') || pathLower.includes('id')) {
      return '{{variant.id}}';
    }
  }

  return '{{dynamic_content}}';
}

/**
 * Infer placeholder from API JSON path
 */
function inferPlaceholderFromApiPath(apiPath, contentType, value) {
  const pathLower = apiPath.toLowerCase();

  // Direct mappings from common Shopify JSON paths
  if (pathLower.includes('product.title') || pathLower.includes('.name')) return '{{product.title}}';
  if (pathLower.includes('product.handle')) return '{{product.handle}}';
  if (pathLower.includes('product.vendor')) return '{{product.vendor}}';
  if (pathLower.includes('product.type')) return '{{product.type}}';
  if (pathLower.includes('product.tags')) return '{{product.tags}}';
  if (pathLower.includes('product.description') || pathLower.includes('body_html')) return '{{product.description}}';

  // Price fields
  if (pathLower.includes('price')) {
    if (pathLower.includes('compare') || pathLower.includes('original')) return '{{product.compare_at_price}}';
    return '{{product.price}}';
  }

  // Variant fields
  if (pathLower.includes('variant')) {
    if (pathLower.includes('id')) return '{{variant.id}}';
    if (pathLower.includes('sku')) return '{{variant.sku}}';
    if (pathLower.includes('title')) return '{{variant.title}}';
    return '{{variant.option}}';
  }

  // Image fields
  if (pathLower.includes('image') || pathLower.includes('media') || contentType === 'image_url') {
    if (pathLower.includes('featured') || pathLower.includes('[0]')) return '{{product.featured_image}}';
    return '{{product.image}}';
  }

  // Options
  if (pathLower.includes('option')) return '{{product.option}}';

  // Fallback based on content type
  if (contentType === 'title') return '{{product.title}}';
  if (contentType === 'price') return '{{product.price}}';
  if (contentType === 'description') return '{{product.description}}';
  if (contentType === 'vendor') return '{{product.vendor}}';
  if (contentType === 'sku') return '{{variant.sku}}';

  return '{{dynamic_content}}';
}

/**
 * Extract all unique image file identifiers from HTML
 * Returns Set of CDN file hashes (e.g., "710f2886eae2494ba2552247fc8b008b")
 */
function extractImageIdentifiers(html) {
  const identifiers = new Set();

  // Pattern to match Shopify CDN file hashes in various formats:
  // - cdn/shop/files/710f2886eae2494ba2552247fc8b008b-Max-Origin.webp
  // - cdn/shop/files/b0d7b6a1-f313-4d6a-af69-b08fec0d64cf-Max.webp
  // - cdn/shop/products/some-product-image_123x456.jpg
  const patterns = [
    // UUID-style identifiers (with hyphens)
    /cdn\/shop\/files\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/gi,
    // Hex hash identifiers (32 chars)
    /cdn\/shop\/files\/([a-f0-9]{32})/gi,
    // Any alphanumeric file identifier before -Max or .webp/.jpg/.png
    /cdn\/shop\/files\/([a-zA-Z0-9_-]{20,}?)(?:-Max|-Origin|\.webp|\.jpg|\.png)/gi
  ];

  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(html)) !== null) {
      identifiers.add(match[1]);
    }
  }

  return identifiers;
}

/**
 * Find image identifiers unique to page 1 (product-specific images)
 * These are images that appear in page 1 but NOT in pages 2 or 3
 */
function findProductSpecificImages(normalizedHtmls) {
  if (normalizedHtmls.length < 2) return [];

  const page1Ids = extractImageIdentifiers(normalizedHtmls[0]);
  const otherPagesIds = new Set();

  // Collect all image IDs from other pages
  for (let i = 1; i < normalizedHtmls.length; i++) {
    const ids = extractImageIdentifiers(normalizedHtmls[i]);
    ids.forEach(id => otherPagesIds.add(id));
  }

  // Find IDs unique to page 1
  const uniqueToPage1 = [];
  page1Ids.forEach(id => {
    if (!otherPagesIds.has(id)) {
      uniqueToPage1.push(id);
    }
  });

  return uniqueToPage1;
}

/**
 * Extract product data from JSON-LD in rendered DOM
 */
function extractJsonLdData(html) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;

  const jsonLdScripts = doc.querySelectorAll('script[type="application/ld+json"]');
  const productData = [];

  for (const script of jsonLdScripts) {
    try {
      const data = JSON.parse(script.textContent);
      if (data['@type'] === 'Product' || data['@type']?.includes('Product')) {
        productData.push(data);
      }
      // Also check for @graph structure
      if (data['@graph']) {
        for (const item of data['@graph']) {
          if (item['@type'] === 'Product' || item['@type']?.includes('Product')) {
            productData.push(item);
          }
        }
      }
    } catch (e) {
      // Invalid JSON-LD
    }
  }

  return productData;
}

/**
 * Main execution
 */
async function main() {
  const { parseArgs, resolvePaths, ensureDir } = require('./resolve-paths');
  const { brand, type, legacyJobId } = parseArgs();

  let paths, manifest, renderDir, normalizedDir, hashDir, diffDir, jobDir;

  if (legacyJobId) {
    // Legacy mode
    const baseDir = path.join(__dirname, '..', '..', 'templates', 'jobs');
    const jobDir = path.join(baseDir, legacyJobId);
    if (!fs.existsSync(jobDir)) {
      console.error(`Error: Job directory not found: ${jobDir}`);
      process.exit(1);
    }
    manifest = JSON.parse(fs.readFileSync(path.join(jobDir, 'manifest.json'), 'utf8'));
    renderDir = path.join(jobDir, 'render');
    normalizedDir = path.join(jobDir, 'normalized');
    hashDir = path.join(jobDir, 'hash');
    diffDir = path.join(jobDir, 'diff');
  } else {
    paths = resolvePaths(brand, type);
    if (!fs.existsSync(paths.stage1)) {
      console.error(`Error: Stage 1 output not found at ${paths.stage1}. Run stage1 first.`);
      process.exit(1);
    }
    jobDir = paths.templateDir; // Set jobDir for non-legacy mode
    manifest = JSON.parse(fs.readFileSync(paths.manifest, 'utf8'));
    renderDir = paths.stage1;
    normalizedDir = ensureDir(paths.stage2);
    hashDir = ensureDir(path.join(paths.stage2, 'hash'));
    diffDir = ensureDir(paths.stage2);
  }

  console.log('═'.repeat(60));
  console.log('mBoost Template Extraction - Stage 2: Normalize, Hash & Detect');
  console.log('═'.repeat(60));
  console.log(`Brand: ${brand || manifest.brand || 'unknown'} | Type: ${type || manifest.type || 'PDP'}`);
  console.log('═'.repeat(60));

  const pageResults = [];
  const hashTrees = [];
  const pageUrls = [];
  const jsonLdDataByPage = [];

  // Process each page
  for (const result of manifest.results) {
    if (!result.success) continue;

    const pageDir = path.join(renderDir, result.pageId);
    const htmlPath = path.join(pageDir, 'rendered_dom.html');

    if (!fs.existsSync(htmlPath)) {
      console.error(`  [Skip] ${result.pageId}: rendered_dom.html not found`);
      continue;
    }

    console.log(`\n[Processing] ${result.pageId}: ${result.url}`);
    pageUrls.push(result.url);

    const html = fs.readFileSync(htmlPath, 'utf8');

    // Stage 3: Normalize
    console.log('  [Stage 3] Normalizing DOM...');
    const normalizedHtml = normalizeDOM(html);
    const normalizedPath = path.join(normalizedDir, `${result.pageId}_normalized.html`);
    fs.writeFileSync(normalizedPath, normalizedHtml, 'utf8');
    console.log(`  [Saved] ${result.pageId}_normalized.html (${(normalizedHtml.length / 1024).toFixed(1)} KB)`);

    // Stage 4: Hash
    console.log('  [Stage 4] Building hash tree...');
    const hashTree = buildHashTree(normalizedHtml);
    hashTrees.push(hashTree);
    const hashPath = path.join(hashDir, `${result.pageId}_hashes.json`);
    fs.writeFileSync(hashPath, JSON.stringify(hashTree, null, 2), 'utf8');
    console.log(`  [Saved] ${result.pageId}_hashes.json (${hashTree.length} nodes)`);

    // Extract JSON-LD product data
    const jsonLdData = extractJsonLdData(html);
    jsonLdDataByPage.push(jsonLdData);
    if (jsonLdData.length > 0) {
      console.log(`  [JSON-LD] Found ${jsonLdData.length} Product schema(s)`);
    }

    pageResults.push({
      pageId: result.pageId,
      url: result.url,
      normalizedPath,
      hashPath,
      nodeCount: hashTree.length,
      jsonLdProducts: jsonLdData.length
    });
  }

  if (hashTrees.length < 2) {
    console.error('\nError: Need at least 2 pages for differential analysis');
    process.exit(1);
  }

  // Load content maps from Stage 1 (API-sourced content)
  console.log('\n[Stage 5] Loading content maps from Stage 1...');
  const contentMaps = [];
  for (const result of manifest.results) {
    if (!result.success) continue;
    const contentMapPath = path.join(renderDir, result.pageId, 'content_map.json');
    if (fs.existsSync(contentMapPath)) {
      const contentMap = JSON.parse(fs.readFileSync(contentMapPath, 'utf8'));
      contentMaps.push({ pageId: result.pageId, contentMap });
      console.log(`  [Loaded] ${result.pageId}/content_map.json: ${contentMap.dynamicContent.length} dynamic items, ${contentMap.imageUrls.length} images`);
    }
  }

  // Stage 5: Detect dynamic content from DOM comparison
  console.log('\n[Stage 5] Detecting dynamic content from DOM comparison...');
  const { dynamicFields, staticFields } = detectDynamicContent(hashTrees, pageUrls);

  // Stage 5a: Incorporate API-sourced content as definitionally dynamic
  console.log('\n[Stage 5a] Incorporating API-sourced content...');
  if (contentMaps.length > 0) {
    const firstPageContentMap = contentMaps[0].contentMap;

    // All content that came from APIs is dynamic
    for (const item of firstPageContentMap.dynamicContent) {
      // Check if already detected by DOM comparison
      const alreadyDetected = dynamicFields.some(f =>
        (f.type === 'text' && f.values.some(v => v && v.includes(item.value.slice(0, 50)))) ||
        (f.type === 'attr' && f.values.some(v => v && v.includes(item.value.slice(0, 50))))
      );

      if (!alreadyDetected) {
        dynamicFields.push({
          path: `[api-sourced:${item.apiPath}]`,
          type: 'api-content',
          contentType: item.type,
          value: item.value,
          apiPath: item.apiPath,
          placeholder: inferPlaceholderFromApiPath(item.apiPath, item.type, item.value)
        });
      }
    }

    // All images from API responses are dynamic
    for (const img of firstPageContentMap.imageUrls) {
      const alreadyDetected = dynamicFields.some(f =>
        f.type === 'image-id' || (f.type === 'attr' && f.attr === 'src' && f.values.some(v => v && v.includes(img.url)))
      );

      if (!alreadyDetected) {
        dynamicFields.push({
          path: `[api-image:${img.apiPath || img.source}]`,
          type: 'api-image',
          url: img.url,
          fileId: img.fileId,
          apiPath: img.apiPath,
          placeholder: '{{product.image}}'
        });
      }
    }

    console.log(`  [Added] ${firstPageContentMap.dynamicContent.length} API-sourced content items`);
    console.log(`  [Added] ${firstPageContentMap.imageUrls.length} API-sourced images`);
  }

  // Stage 5b: Find product-specific images (images unique to page 1)
  // This catches images missed by path-based comparison due to different image counts
  console.log('\n[Stage 5b] Finding product-specific images...');
  const normalizedHtmls = [];
  for (const result of manifest.results) {
    if (!result.success) continue;
    const normalizedPath = path.join(normalizedDir, `${result.pageId}_normalized.html`);
    if (fs.existsSync(normalizedPath)) {
      normalizedHtmls.push(fs.readFileSync(normalizedPath, 'utf8'));
    }
  }

  const productSpecificImageIds = findProductSpecificImages(normalizedHtmls);
  console.log(`  [Found] ${productSpecificImageIds.length} image identifiers unique to page 1`);

  // Add these as dynamic fields - they need to be replaced/removed from template
  for (const imageId of productSpecificImageIds) {
    // Check if this image ID is already covered by existing dynamic fields
    const alreadyCovered = dynamicFields.some(f =>
      f.type === 'attr' &&
      (f.attr === 'src' || f.attr === 'srcset') &&
      f.values.some(v => v && v.includes(imageId))
    );

    if (!alreadyCovered) {
      dynamicFields.push({
        path: `[product-specific-image]`,
        type: 'image-id',
        imageId: imageId,
        values: [imageId, null, null], // Only in page 1
        placeholder: '{{product.image}}'
      });
    }
  }

  // Group dynamic fields by semantic type
  const groupedDynamic = {
    title: dynamicFields.filter(f => f.placeholder.includes('title')),
    price: dynamicFields.filter(f => f.placeholder.includes('price')),
    image: dynamicFields.filter(f => f.placeholder.includes('image') || f.placeholder.includes('thumbnail')),
    vendor: dynamicFields.filter(f => f.placeholder.includes('vendor')),
    description: dynamicFields.filter(f => f.placeholder.includes('description')),
    variant: dynamicFields.filter(f => f.placeholder.includes('variant')),
    other: dynamicFields.filter(f => f.placeholder === '{{dynamic_content}}')
  };

  console.log(`  [Found] ${dynamicFields.length} dynamic fields:`);
  console.log(`    - Title: ${groupedDynamic.title.length}`);
  console.log(`    - Price: ${groupedDynamic.price.length}`);
  console.log(`    - Image: ${groupedDynamic.image.length}`);
  console.log(`    - Vendor: ${groupedDynamic.vendor.length}`);
  console.log(`    - Description: ${groupedDynamic.description.length}`);
  console.log(`    - Variant: ${groupedDynamic.variant.length}`);
  console.log(`    - Other: ${groupedDynamic.other.length}`);

  // Save dynamic_fields.json (the key output per spec)
  const jobId = `${brand}/${type}`; // Use brand/type as identifier
  const dynamicFieldsOutput = {
    jobId,
    generated: new Date().toISOString(),
    pageCount: hashTrees.length,
    urls: pageUrls,
    summary: {
      totalDynamic: dynamicFields.length,
      totalStatic: staticFields.length,
      byType: {
        title: groupedDynamic.title.length,
        price: groupedDynamic.price.length,
        image: groupedDynamic.image.length,
        vendor: groupedDynamic.vendor.length,
        description: groupedDynamic.description.length,
        variant: groupedDynamic.variant.length,
        other: groupedDynamic.other.length
      }
    },
    dynamicFields,
    // Include sample JSON-LD data for reference
    jsonLdProducts: jsonLdDataByPage.flat()
  };

  const dynamicPath = path.join(diffDir, 'dynamic_fields.json');
  fs.writeFileSync(dynamicPath, JSON.stringify(dynamicFieldsOutput, null, 2), 'utf8');
  console.log(`\n[Saved] dynamic_fields.json (${dynamicFields.length} fields)`);

  // Save static fields for reference
  const staticPath = path.join(diffDir, 'static_fields.json');
  fs.writeFileSync(staticPath, JSON.stringify({ staticFields }, null, 2), 'utf8');
  console.log(`[Saved] static_fields.json (${staticFields.length} fields)`);

  // Update manifest
  manifest.stage3_5_complete = true;
  manifest.dynamicFieldCount = dynamicFields.length;
  manifest.staticFieldCount = staticFields.length;
  fs.writeFileSync(path.join(jobDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  // Save stage report
  const report = {
    stages: [3, 4, 5],
    stageNames: ['DOM Normalisation', 'Structural Hashing', 'Dynamic Content Detection'],
    jobId,
    timestamp: new Date().toISOString(),
    pageResults,
    dynamicFieldsSummary: dynamicFieldsOutput.summary,
    nextStage: 'Stage 7: Template Generation'
  };

  const logsDir = path.join(jobDir, 'logs');
  if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });
  const reportPath = path.join(logsDir, 'stage3_5_report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n' + '═'.repeat(60));
  console.log('Stages 3, 4, 5 Complete');
  console.log('═'.repeat(60));
  console.log(`Dynamic fields: ${dynamicFields.length}`);
  console.log(`Static fields: ${staticFields.length}`);
  console.log(`\n[Key Output] ${dynamicPath}`);
  console.log('\n[Next] Run: node stage7-template-generate.js ' + jobId);
}

main().catch(err => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
