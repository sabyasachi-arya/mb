#!/usr/bin/env node
/**
 * mBoost Template Extraction - Stage 1: Rendering & Capture
 *
 * Following spec: mboost_template_extraction_spec_v3.md
 *
 * This stage captures fully hydrated DOMs including:
 * - rendered_dom.html (full page HTML after hydration)
 * - screenshot.png (visual capture)
 * - network_log.json (all network requests)
 * - api_payloads.json (JSON API responses with product data)
 * - content_map.json (mapping of API content to DOM locations)
 *
 * The content_map identifies ALL dynamic content by tracking:
 * 1. Which API endpoints were called
 * 2. What data was returned
 * 3. Where that data appears in the DOM
 *
 * Usage: node stage1-render-capture.js '["url1", "url2", "url3"]' [job_id]
 */

const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { analyzeNetworkContentDrivers, generateMarkdownReport } = require('./network-content-drivers');

// Extract all string values from a JSON object with their paths
function extractJsonStrings(obj, path = '', results = []) {
  if (obj === null || obj === undefined) return results;

  if (typeof obj === 'string' && obj.trim().length > 0) {
    // Only include meaningful strings (not just whitespace or very short)
    const trimmed = obj.trim();
    if (trimmed.length >= 2) {
      results.push({
        path,
        value: trimmed,
        // Classify the content type
        type: classifyContent(trimmed, path)
      });
    }
  } else if (Array.isArray(obj)) {
    obj.forEach((item, index) => {
      extractJsonStrings(item, `${path}[${index}]`, results);
    });
  } else if (typeof obj === 'object') {
    for (const key of Object.keys(obj)) {
      extractJsonStrings(obj[key], path ? `${path}.${key}` : key, results);
    }
  } else if (typeof obj === 'number' && !isNaN(obj)) {
    // Capture prices, quantities, etc.
    results.push({
      path,
      value: String(obj),
      type: 'number'
    });
  }

  return results;
}

// Classify content type based on value and JSON path
function classifyContent(value, path) {
  const lowerPath = path.toLowerCase();
  const lowerValue = value.toLowerCase();

  // URLs (images, CDN assets)
  if (value.startsWith('http') || value.startsWith('//') || value.includes('cdn.shopify.com')) {
    if (/\.(jpg|jpeg|png|gif|webp|svg)/i.test(value)) return 'image_url';
    if (/\.(js|css)/i.test(value)) return 'asset_url';
    return 'url';
  }

  // Image paths
  if (lowerPath.includes('image') || lowerPath.includes('media') || lowerPath.includes('src')) {
    return 'image_url';
  }

  // Product identifiers
  if (lowerPath.includes('title') || lowerPath.includes('name')) return 'title';
  if (lowerPath.includes('price')) return 'price';
  if (lowerPath.includes('description') || lowerPath.includes('body')) return 'description';
  if (lowerPath.includes('sku') || lowerPath.includes('barcode')) return 'sku';
  if (lowerPath.includes('variant')) return 'variant';
  if (lowerPath.includes('handle')) return 'handle';
  if (lowerPath.includes('vendor') || lowerPath.includes('brand')) return 'vendor';
  if (lowerPath.includes('tag')) return 'tag';
  if (lowerPath.includes('option')) return 'option';

  // HTML content
  if (/<[^>]+>/.test(value)) return 'html';

  return 'text';
}

// Find where API content appears in the DOM
function findContentInDom(dom, contentItems) {
  const mappings = [];

  for (const item of contentItems) {
    const locations = [];

    // Skip very short values that would have too many false positives
    if (item.value.length < 3) continue;

    // Escape special regex characters
    const escaped = item.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    try {
      // For image URLs, look for partial matches (CDN URLs get transformed)
      if (item.type === 'image_url') {
        // Extract the unique file identifier from CDN URLs
        const fileMatch = item.value.match(/cdn\/shop\/(?:files|products)\/([^?]+)/);
        if (fileMatch) {
          const fileId = fileMatch[1].replace(/[-_]\d+x\d*|[-_]?\d*x\d+/g, ''); // Remove size suffix
          if (dom.includes(fileId.split('.')[0])) {
            locations.push({ match: 'image_file_id', pattern: fileId.split('.')[0] });
          }
        }
      }

      // For text content, look for exact matches
      if (dom.includes(item.value)) {
        // Count occurrences
        const regex = new RegExp(escaped, 'g');
        const matches = dom.match(regex);
        if (matches) {
          locations.push({ match: 'exact', count: matches.length });
        }
      }

      // For HTML content, also check if it was inserted into DOM
      if (item.type === 'html') {
        // Strip tags and check for text content
        const textOnly = item.value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (textOnly.length > 10 && dom.includes(textOnly.slice(0, 50))) {
          locations.push({ match: 'html_text', preview: textOnly.slice(0, 50) });
        }
      }
    } catch (e) {
      // Regex error, skip this item
    }

    if (locations.length > 0) {
      mappings.push({
        ...item,
        foundInDom: true,
        locations
      });
    }
  }

  return mappings;
}

// Generate job ID if not provided
function generateJobId() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const hash = crypto.randomBytes(4).toString('hex');
  return `job-${timestamp}-${hash}`;
}

// Create job directory structure per spec
function createJobDirectories(jobId, baseDir) {
  const jobDir = path.join(baseDir, jobId);

  const dirs = [
    'render',      // Stage 1 outputs
    'normalized',  // Stage 3 outputs
    'hash',        // Stage 4 outputs
    'diff',        // Stage 5 outputs
    'template',    // Stage 7 outputs
    'validation',  // Stage 8 outputs
    'debloat',     // Stage 9 outputs
    'slots',       // Stage 11 outputs
    'logs'         // All stage logs
  ];

  fs.mkdirSync(jobDir, { recursive: true });

  for (const dir of dirs) {
    fs.mkdirSync(path.join(jobDir, dir), { recursive: true });
  }

  return jobDir;
}

// Auto-scroll to trigger lazy loading (per spec)
async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      let totalHeight = 0;
      const distance = 300;
      const maxScrolls = 50; // Safety limit
      let scrollCount = 0;

      const timer = setInterval(() => {
        const scrollHeight = document.body.scrollHeight;
        window.scrollBy(0, distance);
        totalHeight += distance;
        scrollCount++;

        if (totalHeight >= scrollHeight || scrollCount >= maxScrolls) {
          clearInterval(timer);
          window.scrollTo(0, 0); // Return to top
          resolve();
        }
      }, 100);
    });
  });
}

// Detect framework hydration signals (per spec Stage 2)
async function detectFramework(page) {
  return await page.evaluate(() => {
    const signals = {
      react: !!document.querySelector('[data-reactroot]'),
      nextjs: typeof window.__NEXT_DATA__ !== 'undefined',
      vue: !!document.querySelector('[data-v-app]'),
      angular: !!document.querySelector('[ng-version]'),
      shopify: typeof window.Shopify !== 'undefined'
    };

    const detected = Object.entries(signals)
      .filter(([_, v]) => v)
      .map(([k, _]) => k);

    return detected.length > 0 ? detected : ['unknown'];
  });
}

// Wait for framework-specific hydration
async function waitForHydration(page, frameworks) {
  const waitPromises = [];

  if (frameworks.includes('nextjs')) {
    waitPromises.push(
      page.waitForFunction(() => window.__NEXT_DATA__ !== undefined, { timeout: 10000 })
        .catch(() => console.log('  [Hydration] NextJS check timed out'))
    );
  }

  if (frameworks.includes('shopify')) {
    waitPromises.push(
      page.waitForFunction(() => {
        // Shopify pages are ready when product form is interactive
        const form = document.querySelector('form[action*="/cart/add"]');
        return form && form.querySelector('input[name="id"]');
      }, { timeout: 10000 })
        .catch(() => console.log('  [Hydration] Shopify form check timed out'))
    );
  }

  // General hydration: wait for no pending network and DOM stable
  waitPromises.push(new Promise(r => setTimeout(r, 2000)));

  await Promise.all(waitPromises);
}

// Render a single page and capture all data
async function renderPage(browser, url, pageIndex, renderDir) {
  const pageId = `page${pageIndex + 1}`;
  const pageDir = path.join(renderDir, pageId);
  fs.mkdirSync(pageDir, { recursive: true });

  console.log(`\n[Stage 1] Rendering ${pageId}: ${url}`);

  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

  // Disable webdriver detection
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });

  // Capture ALL network requests
  const networkLog = [];
  const apiPayloads = [];

  page.on('request', request => {
    networkLog.push({
      timestamp: Date.now(),
      type: 'request',
      url: request.url(),
      method: request.method(),
      resourceType: request.resourceType(),
      headers: request.headers()
    });
  });

  page.on('response', async (response) => {
    const reqUrl = response.url();
    const status = response.status();
    const contentType = response.headers()['content-type'] || '';

    networkLog.push({
      timestamp: Date.now(),
      type: 'response',
      url: reqUrl,
      status,
      contentType,
      headers: response.headers()
    });

    // Capture JSON API responses (product data)
    if (contentType.includes('application/json') || reqUrl.endsWith('.json')) {
      try {
        const body = await response.text();
        if (body.length < 1000000) { // Skip very large responses
          const payload = {
            url: reqUrl,
            method: response.request().method(),
            status,
            contentType,
            bodyLength: body.length,
            body: body
          };

          // Check if it contains product data
          const hasProductData = /("title"|"name"|"price"|"images"|"variants"|"sku")/i.test(body);
          payload.hasProductData = hasProductData;

          apiPayloads.push(payload);

          if (hasProductData) {
            console.log(`  [API] Product data found: ${reqUrl.slice(0, 80)}...`);
          }
        }
      } catch (e) {
        // Response body not available (e.g., redirects)
      }
    }
  });

  page.on('requestfailed', request => {
    networkLog.push({
      timestamp: Date.now(),
      type: 'failed',
      url: request.url(),
      errorText: request.failure()?.errorText
    });
  });

  const result = {
    pageId,
    url,
    success: false,
    files: {}
  };

  try {
    // Step 1: Navigate to page
    console.log('  [1/5] Navigating to page...');
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });

    // Step 2: Detect framework
    console.log('  [2/5] Detecting framework...');
    const frameworks = await detectFramework(page);
    console.log(`  [Framework] Detected: ${frameworks.join(', ')}`);
    result.frameworks = frameworks;

    // Step 3: Scroll to trigger lazy loading
    console.log('  [3/5] Scrolling page for lazy content...');
    await autoScroll(page);

    // Step 4: Wait for hydration
    console.log('  [4/5] Waiting for hydration...');
    await waitForHydration(page, frameworks);

    // Extra wait for any final async operations
    await new Promise(r => setTimeout(r, 2000));

    // Step 5: Capture outputs
    console.log('  [5/5] Capturing outputs...');

    // Bake computed CSS custom properties and dynamic dataset attributes into the DOM.
    // Theme JS (ES modules with @theme/* imports) sets these at runtime but won't
    // run when the page is served from a different origin. We capture the final
    // state so the page renders identically without the original JS.
    await page.evaluate(() => {
      // 1. Bake body inline styles (CSS custom properties set by theme JS)
      const bodyStyle = document.body.style.cssText;
      if (bodyStyle) {
        document.body.setAttribute('style', bodyStyle);
      }

      // 2. Bake dataset attributes on custom elements (e.g. header-component)
      const customEls = document.querySelectorAll('header-component, header-drawer, sticky-header');
      customEls.forEach(el => {
        // dataset properties are already reflected as data-* attributes in the DOM
        // but ensure computed styles on these elements are preserved too
        const computed = window.getComputedStyle(el);
        const currentStyle = el.getAttribute('style') || '';
        if (!currentStyle && computed.cssText) {
          // Don't overwrite existing inline styles
        }
      });

      // 3. Bake computed styles on html element
      const htmlStyle = document.documentElement.style.cssText;
      if (htmlStyle) {
        document.documentElement.setAttribute('style', htmlStyle);
      }
    });

    // Serialize shadow DOM content back into the HTML.
    // page.content() does NOT include declarative shadow DOM — shadow roots are stripped.
    // We need to manually serialize them back as <template shadowrootmode="open"> so the
    // page renders identically when served from a different origin.
    // Also inline any <link rel="stylesheet"> inside shadow roots as <style> tags,
    // since external CSS loaded inside shadow DOM may fail from a different origin.
    await page.evaluate(async () => {
      const elements = document.querySelectorAll('*');
      for (const el of elements) {
        if (el.shadowRoot) {
          // Inline any external stylesheets in the shadow root
          const links = el.shadowRoot.querySelectorAll('link[rel="stylesheet"]');
          for (const link of links) {
            try {
              const resp = await fetch(link.href);
              if (resp.ok) {
                const css = await resp.text();
                const style = document.createElement('style');
                style.setAttribute('data-inlined-shadow-css', link.href.split('/').pop().split('?')[0]);
                style.textContent = css;
                link.replaceWith(style);
              }
            } catch (e) {
              // Leave external link in place if fetch fails
            }
          }

          // Serialize the shadow root content into a <template shadowrootmode="open">
          const template = document.createElement('template');
          template.setAttribute('shadowrootmode', 'open');
          template.innerHTML = el.shadowRoot.innerHTML;
          el.prepend(template);
        }
      }
    });

    // Capture rendered DOM (now includes serialized shadow DOMs)
    const html = await page.content();
    const domPath = path.join(pageDir, 'rendered_dom.html');
    fs.writeFileSync(domPath, html, 'utf8');
    result.files.rendered_dom = domPath;
    console.log(`  [Saved] rendered_dom.html (${(html.length / 1024).toFixed(1)} KB)`);

    // Capture desktop screenshot
    const screenshotPath = path.join(pageDir, 'screenshot.png');
    await page.screenshot({ path: screenshotPath, fullPage: true });
    result.files.screenshot = screenshotPath;
    console.log(`  [Saved] screenshot.png (desktop)`);

    // Capture mobile screenshot
    await page.setViewport({ width: 375, height: 667 }); // iPhone SE
    await new Promise(r => setTimeout(r, 1000)); // Wait for responsive layout
    const mobileScreenshotPath = path.join(pageDir, 'screenshot_mobile.png');
    await page.screenshot({ path: mobileScreenshotPath, fullPage: true });
    result.files.screenshot_mobile = mobileScreenshotPath;
    console.log(`  [Saved] screenshot_mobile.png (mobile)`);

    // Save network log
    const networkPath = path.join(pageDir, 'network_log.json');
    fs.writeFileSync(networkPath, JSON.stringify(networkLog, null, 2), 'utf8');
    result.files.network_log = networkPath;
    console.log(`  [Saved] network_log.json (${networkLog.length} entries)`);

    // Save API payloads
    const apiPath = path.join(pageDir, 'api_payloads.json');
    fs.writeFileSync(apiPath, JSON.stringify(apiPayloads, null, 2), 'utf8');
    result.files.api_payloads = apiPath;
    const productApiCount = apiPayloads.filter(p => p.hasProductData).length;
    console.log(`  [Saved] api_payloads.json (${apiPayloads.length} total, ${productApiCount} with product data)`);

    // Build content map: extract all content from API responses and find in DOM
    console.log('  [ContentMap] Building dynamic content map...');
    const contentMap = {
      apiSources: [],
      dynamicContent: [],
      imageUrls: [],
      summary: {}
    };

    for (const payload of apiPayloads) {
      if (!payload.hasProductData) continue;

      try {
        const json = JSON.parse(payload.body);
        const contentItems = extractJsonStrings(json);

        // Find which items appear in the DOM
        const foundInDom = findContentInDom(html, contentItems);

        if (foundInDom.length > 0) {
          contentMap.apiSources.push({
            url: payload.url,
            contentCount: contentItems.length,
            foundInDomCount: foundInDom.length
          });

          // Categorize the found content
          for (const item of foundInDom) {
            if (item.type === 'image_url') {
              contentMap.imageUrls.push({
                apiPath: item.path,
                url: item.value,
                locations: item.locations
              });
            } else {
              contentMap.dynamicContent.push({
                apiPath: item.path,
                type: item.type,
                value: item.value.slice(0, 200), // Truncate long values
                valueLength: item.value.length,
                locations: item.locations
              });
            }
          }
        }
      } catch (e) {
        // Invalid JSON, skip
      }
    }

    // Also extract image URLs directly from network requests
    const imageRequests = networkLog.filter(r =>
      r.type === 'request' &&
      r.resourceType === 'image' &&
      r.url.includes('cdn.shopify.com')
    );

    for (const req of imageRequests) {
      // Check if this image URL appears in the rendered DOM
      const fileMatch = req.url.match(/cdn\/shop\/(?:files|products)\/([^?]+)/);
      if (fileMatch) {
        const fileId = fileMatch[1].split('.')[0];
        if (html.includes(fileId)) {
          contentMap.imageUrls.push({
            source: 'network_request',
            url: req.url,
            fileId: fileId
          });
        }
      }
    }

    // Summary
    contentMap.summary = {
      totalApiSources: contentMap.apiSources.length,
      totalDynamicContent: contentMap.dynamicContent.length,
      totalImageUrls: contentMap.imageUrls.length,
      contentByType: {}
    };

    // Count by type
    for (const item of contentMap.dynamicContent) {
      contentMap.summary.contentByType[item.type] = (contentMap.summary.contentByType[item.type] || 0) + 1;
    }

    const contentMapPath = path.join(pageDir, 'content_map.json');
    fs.writeFileSync(contentMapPath, JSON.stringify(contentMap, null, 2), 'utf8');
    result.files.content_map = contentMapPath;
    console.log(`  [Saved] content_map.json (${contentMap.dynamicContent.length} dynamic items, ${contentMap.imageUrls.length} images)`);

    // Generate network content drivers analysis
    console.log(`  [Analyzing] Network content drivers...`);
    const networkDrivers = analyzeNetworkContentDrivers({
      networkLog,
      apiPayloads,
      renderedDom: html,
      contentMap
    });

    // Save JSON analysis
    const driversJsonPath = path.join(pageDir, 'network_content_drivers.json');
    fs.writeFileSync(driversJsonPath, JSON.stringify(networkDrivers, null, 2), 'utf8');
    result.files.network_drivers = driversJsonPath;
    console.log(`  [Saved] network_content_drivers.json (${networkDrivers.contentDrivers.length} drivers identified)`);

    // Save Markdown report
    const markdown = generateMarkdownReport(networkDrivers);
    const driversMarkdownPath = path.join(pageDir, 'network_content_drivers.md');
    fs.writeFileSync(driversMarkdownPath, markdown, 'utf8');
    result.files.network_drivers_report = driversMarkdownPath;
    console.log(`  [Saved] network_content_drivers.md (human-readable report)`);

    // Extract page metadata
    result.metadata = await page.evaluate(() => {
      return {
        title: document.title,
        h1: document.querySelector('h1')?.textContent?.trim(),
        productHandle: window.location.pathname.match(/\/products\/([^/?#]+)/)?.[1],
        hasProductForm: !!document.querySelector('form[action*="/cart/add"]'),
        imageCount: document.querySelectorAll('img').length,
        scriptCount: document.querySelectorAll('script').length
      };
    });

    result.success = true;
    result.htmlLength = html.length;
    result.networkRequestCount = networkLog.length;
    result.apiPayloadCount = apiPayloads.length;

    console.log(`  [Complete] ${pageId} rendered successfully`);

  } catch (error) {
    result.error = error.message;
    console.error(`  [Error] ${error.message}`);

    // Still save partial results if available
    const errorPath = path.join(pageDir, 'error.txt');
    fs.writeFileSync(errorPath, error.stack || error.message, 'utf8');
  } finally {
    await page.close();
  }

  return result;
}

// Main execution
async function main() {
  const { parseArgs, resolvePaths, ensureDir } = require('./resolve-paths');
  const { brand, type, positional, legacyJobId } = parseArgs();

  // Find URLs from positional args
  let urlsJson = positional.find(a => a.startsWith('['));
  if (!urlsJson && !brand) {
    console.error('Usage: node stage1-render-capture.js --brand livepadel --type PDP \'["url1", "url2", "url3"]\'');
    process.exit(1);
  }

  let urls;
  try {
    urls = JSON.parse(urlsJson);
  } catch {
    console.error('Error: Invalid JSON input for URLs');
    process.exit(1);
  }

  if (!Array.isArray(urls) || urls.length < 2) {
    console.error('Error: Need at least 2 URLs for differential analysis');
    process.exit(1);
  }

  const paths = resolvePaths(brand, type);
  const renderDir = ensureDir(paths.stage1);

  // Also create page subdirs
  for (let i = 1; i <= urls.length; i++) {
    ensureDir(path.join(renderDir, `page${i}`));
  }

  // Legacy compat: also set jobDir for internal functions that reference it
  const jobDir = paths.templateDir;

  console.log('═'.repeat(60));
  console.log('mBoost Template Extraction - Stage 1: Rendering & Capture');
  console.log('═'.repeat(60));
  console.log(`Brand: ${brand} | Type: ${type}`);
  console.log(`Output: ${paths.stage1}`);
  console.log(`URLs: ${urls.length}`);
  console.log('═'.repeat(60));

  // Save job manifest
  const manifest = {
    brand,
    type,
    created: new Date().toISOString(),
    stage: 1,
    stageName: 'Rendering & Capture',
    urls,
    status: 'in_progress'
  };
  fs.writeFileSync(paths.manifest, JSON.stringify(manifest, null, 2));

  // Launch browser
  console.log('\n[Stage 1] Launching browser...');
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });

  const results = [];

  try {
    // Render each page
    for (let i = 0; i < urls.length; i++) {
      const result = await renderPage(browser, urls[i], i, renderDir);
      results.push(result);
    }

    // Summarize results
    const successful = results.filter(r => r.success);
    const failed = results.filter(r => !r.success);

    // Cross-page analysis: identify page-specific content
    if (successful.length >= 2) {
      console.log('\n[Stage 1] Cross-page content analysis...');

      const pageContents = [];
      const pageImageIds = [];

      for (const result of successful) {
        const html = fs.readFileSync(result.files.rendered_dom, 'utf8');
        pageContents.push(html);

        // Extract all Shopify CDN image identifiers from this page
        const imageIds = new Set();
        const patterns = [
          /cdn\/shop\/files\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/gi,
          /cdn\/shop\/files\/([a-f0-9]{32})/gi,
          /cdn\/shop\/products\/([^"'?\s]+?)(?:\?|"|'|\s)/gi
        ];

        for (const pattern of patterns) {
          let match;
          while ((match = pattern.exec(html)) !== null) {
            imageIds.add(match[1].split('.')[0].split('_')[0].split('-')[0]);
          }
        }
        pageImageIds.push(imageIds);
      }

      // Find images unique to each page (product-specific)
      const crossPageAnalysis = {
        pages: successful.map(r => r.pageId),
        pageSpecificImages: [],
        commonImages: []
      };

      // Images in page 1 but not in all other pages
      for (const id of pageImageIds[0]) {
        const inAllOthers = pageImageIds.slice(1).every(set => set.has(id));
        if (!inAllOthers) {
          crossPageAnalysis.pageSpecificImages.push({
            imageId: id,
            foundIn: ['page1']
          });
        } else {
          crossPageAnalysis.commonImages.push(id);
        }
      }

      // Images unique to page 2
      for (const id of pageImageIds[1]) {
        if (!pageImageIds[0].has(id)) {
          crossPageAnalysis.pageSpecificImages.push({
            imageId: id,
            foundIn: ['page2']
          });
        }
      }

      // Images unique to page 3 (if exists)
      if (pageImageIds[2]) {
        for (const id of pageImageIds[2]) {
          if (!pageImageIds[0].has(id) && !pageImageIds[1].has(id)) {
            crossPageAnalysis.pageSpecificImages.push({
              imageId: id,
              foundIn: ['page3']
            });
          }
        }
      }

      console.log(`  [Analysis] ${crossPageAnalysis.pageSpecificImages.length} page-specific images found`);
      console.log(`  [Analysis] ${crossPageAnalysis.commonImages.length} common images across all pages`);

      // Save cross-page analysis
      const analysisPath = path.join(renderDir, 'cross_page_analysis.json');
      fs.writeFileSync(analysisPath, JSON.stringify(crossPageAnalysis, null, 2), 'utf8');
      console.log(`  [Saved] cross_page_analysis.json`);
    }

    console.log('\n' + '═'.repeat(60));
    console.log('Stage 1 Complete');
    console.log('═'.repeat(60));
    console.log(`Successful: ${successful.length}/${urls.length}`);
    console.log(`Failed: ${failed.length}/${urls.length}`);

    if (failed.length > 0) {
      console.log('\nFailed pages:');
      failed.forEach(f => console.log(`  - ${f.url}: ${f.error}`));
    }

    // Update manifest
    manifest.status = failed.length === 0 ? 'complete' : 'partial';
    manifest.completed = new Date().toISOString();
    manifest.results = results.map(r => ({
      pageId: r.pageId,
      url: r.url,
      success: r.success,
      error: r.error,
      metadata: r.metadata,
      files: r.files
    }));
    fs.writeFileSync(paths.manifest, JSON.stringify(manifest, null, 2));

    // Save stage 1 report
    const report = {
      stage: 1,
      stageName: 'Rendering & Capture',
      jobId,
      timestamp: new Date().toISOString(),
      input: { urls },
      output: {
        successful: successful.length,
        failed: failed.length,
        results
      },
      nextStage: successful.length >= 2 ? 'Stage 2: Hydration Detection' : 'BLOCKED - need at least 2 successful renders'
    };

    const reportPath = path.join(jobDir, 'logs', 'stage1_report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(`\n[Report] ${reportPath}`);

    // Output summary for next stage
    console.log('\n' + '─'.repeat(60));
    console.log('Files ready for Stage 2:');
    successful.forEach(r => {
      console.log(`  ${r.pageId}/`);
      Object.entries(r.files).forEach(([name, filepath]) => {
        console.log(`    - ${name}`);
      });
    });

    console.log('\n[Next] Run: node stage2-hydration-detect.js ' + jobId);

    // Return job info
    console.log(JSON.stringify({ jobId, jobDir, success: true, results: results.length }, null, 2));

  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
