#!/usr/bin/env node
/**
 * mBoost Template Extraction - Stage 8: Visual Validation
 *
 * BINARY VALIDATION: Template either matches original EXACTLY or it FAILS.
 * No thresholds. No approximations. Pixel-perfect or fail.
 *
 * Process:
 * 1. Start local server serving template with API proxy
 * 2. Render hydrated template with Puppeteer
 * 3. Capture screenshot
 * 4. Compare pixel-by-pixel with original screenshot from Stage 1
 * 5. PASS = identical pixels, FAIL = any difference
 *
 * Output: validation_report.json with PASS/FAIL status
 *
 * Usage: node stage8-validate.js <job_id>
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const puppeteer = require('puppeteer');
const { PNG } = require('pngjs');
const pixelmatch = require('pixelmatch');

const PORT = 3002;

/**
 * Create local server to serve template and proxy API requests
 */
function createServer(templateHtml, shop, pageDataMap) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);

    // Proxy JSON API to live shop
    if (url.pathname.endsWith('.json')) {
      const options = {
        hostname: shop,
        path: url.pathname,
        method: 'GET',
        headers: { 'User-Agent': 'Mozilla/5.0' }
      };

      const proxyReq = https.request(options, (proxyRes) => {
        let data = '';
        proxyRes.on('data', chunk => data += chunk);
        proxyRes.on('end', () => {
          res.writeHead(proxyRes.statusCode, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(data);
        });
      });
      proxyReq.on('error', () => {
        res.writeHead(500);
        res.end('Proxy error');
      });
      proxyReq.end();
      return;
    }

    // Proxy API endpoints (for SGS and other platforms with custom APIs)
    if (url.pathname.startsWith('/product/') || url.pathname.startsWith('/api/')) {
      const fullPath = url.pathname + url.search;
      const options = {
        hostname: shop,
        path: fullPath,
        method: 'GET',
        headers: { 'User-Agent': 'Mozilla/5.0' }
      };

      const proxyReq = https.request(options, (proxyRes) => {
        let data = '';
        proxyRes.on('data', chunk => data += chunk);
        proxyRes.on('end', () => {
          res.writeHead(proxyRes.statusCode, {
            'Content-Type': proxyRes.headers['content-type'] || 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(data);
        });
      });
      proxyReq.on('error', (err) => {
        console.error(`Proxy error for ${fullPath}:`, err.message);
        res.writeHead(500);
        res.end('Proxy error');
      });
      proxyReq.end();
      return;
    }

    // Serve template for any product path (Shopify and non-Shopify)
    // Shopify: /products/handle
    // Generic: /handle or /path/to/product
    if (url.pathname.startsWith('/products/') || url.pathname.length > 1) {
      let html = templateHtml;

      // Fix critical resource URLs (CSS/JS) with {{dynamic_content}} placeholders
      // These need to be fixed BEFORE the browser loads them
      html = html.replace(/{{dynamic_content}}-page\.css/g, 'product-page.css');
      html = html.replace(/{{dynamic_content}}-stars-widget/g, 'product-stars-widget');

      // Inject page-specific dataLayer if available (for SGS and similar platforms)
      const pageData = pageDataMap[url.pathname];
      if (pageData && pageData.dataLayer) {
        // Inject dataLayer script before closing </head> tag
        const dataLayerScript = `<script>window.dataLayer = window.dataLayer || []; window.dataLayer.push(${JSON.stringify(pageData.dataLayer)});</script>`;
        html = html.replace('</head>', `${dataLayerScript}\n</head>`);
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    // Proxy recommendations
    if (url.pathname.startsWith('/recommendations/')) {
      const fullPath = url.pathname + url.search;
      const options = {
        hostname: shop,
        path: fullPath,
        method: 'GET',
        headers: { 'User-Agent': 'Mozilla/5.0' }
      };

      const proxyReq = https.request(options, (proxyRes) => {
        let data = '';
        proxyRes.on('data', chunk => data += chunk);
        proxyRes.on('end', () => {
          res.writeHead(proxyRes.statusCode, {
            'Content-Type': 'text/html',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(data);
        });
      });
      proxyReq.on('error', () => {
        res.writeHead(500);
        res.end('Proxy error');
      });
      proxyReq.end();
      return;
    }

    // Proxy CDN assets
    if (url.pathname.includes('cdn.shopify.com') || req.headers.host?.includes('cdn.shopify.com')) {
      res.writeHead(302, { 'Location': `https://cdn.shopify.com${url.pathname}` });
      res.end();
      return;
    }

    // Proxy all other static assets (CSS, JS, images, fonts, etc.)
    // This catches /content/, /assets/, /static/, etc.
    if (url.pathname.match(/\.(css|js|jpg|jpeg|png|gif|svg|woff|woff2|ttf|eot|ico|webp|mp4|webm)$/i) ||
        url.pathname.startsWith('/content/') ||
        url.pathname.startsWith('/assets/') ||
        url.pathname.startsWith('/static/')) {
      const fullPath = url.pathname + url.search;
      const options = {
        hostname: shop,
        path: fullPath,
        method: 'GET',
        headers: { 'User-Agent': 'Mozilla/5.0' }
      };

      const proxyReq = https.request(options, (proxyRes) => {
        const contentType = proxyRes.headers['content-type'] || 'application/octet-stream';
        res.writeHead(proxyRes.statusCode, {
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=3600'
        });
        proxyRes.pipe(res);
      });
      proxyReq.on('error', (err) => {
        console.error(`Proxy error for ${fullPath}:`, err.message);
        res.writeHead(404);
        res.end('Asset not found');
      });
      proxyReq.end();
      return;
    }

    // Default 404
    res.writeHead(404);
    res.end('Not found');
  });
}

/**
 * Load PNG from file
 */
function loadPNG(filePath) {
  return new Promise((resolve, reject) => {
    const data = fs.readFileSync(filePath);
    const png = PNG.sync.read(data);
    resolve(png);
  });
}

/**
 * Compare two screenshots pixel-by-pixel
 * Returns: { identical: boolean, diffCount: number, diffPercent: number }
 */
async function compareScreenshots(originalPath, templatePath, diffOutputPath) {
  const original = await loadPNG(originalPath);
  const template = await loadPNG(templatePath);

  // Images must have same dimensions
  if (original.width !== template.width || original.height !== template.height) {
    return {
      identical: false,
      diffCount: -1,
      diffPercent: 100,
      error: `Dimension mismatch: original ${original.width}x${original.height} vs template ${template.width}x${template.height}`
    };
  }

  const { width, height } = original;
  const diff = new PNG({ width, height });

  // Compare pixels - threshold 0 means EXACT match required
  const diffCount = pixelmatch(
    original.data,
    template.data,
    diff.data,
    width,
    height,
    { threshold: 0 } // ZERO threshold - pixel perfect
  );

  // Save diff image for debugging
  if (diffOutputPath && diffCount > 0) {
    fs.writeFileSync(diffOutputPath, PNG.sync.write(diff));
  }

  const totalPixels = width * height;
  const diffPercent = (diffCount / totalPixels) * 100;

  return {
    identical: diffCount === 0,
    diffCount,
    diffPercent,
    totalPixels,
    dimensions: { width, height }
  };
}

/**
 * Test a single viewport for a page
 * @returns {Promise<{result: string, error?: string, pixels?: number, dimensions?: object, diffPixels?: number, diffPercent?: number, diffImage?: string}>}
 */
async function testViewport(browser, url, urlPath, pageId, viewport, originalScreenshotPath, validationDir) {
  const viewportName = viewport.name;
  const page = await browser.newPage();

  try {
    // Set viewport
    await page.setViewport({ width: viewport.width, height: viewport.height });

    // Load template page
    console.log(`    [${viewportName}] [1/3] Loading hydrated template...`);
    await page.goto(url, {
      waitUntil: 'networkidle2',
      timeout: 30000
    });

    // Wait for hydration to complete
    await page.waitForFunction(
      () => document.querySelector('.pmb-ready') !== null,
      { timeout: 15000 }
    ).catch(() => {
      console.log(`    [${viewportName}] Warning: pmb-ready not found, waiting additional 3s...`);
    });

    // Additional wait for images to load (with 15s timeout per image)
    await page.evaluate(() => {
      return Promise.all(
        Array.from(document.images)
          .filter(img => !img.complete && img.src)
          .map(img => Promise.race([
            new Promise(resolve => {
              img.onload = img.onerror = resolve;
            }),
            new Promise(resolve => setTimeout(resolve, 15000))
          ]))
      );
    });

    // Wait a bit more for any animations to settle
    await new Promise(r => setTimeout(r, 1000));

    // Capture template screenshot
    console.log(`    [${viewportName}] [2/3] Capturing template screenshot...`);
    const templateScreenshotPath = path.join(validationDir, `${pageId}_${viewportName}_template.png`);
    await page.screenshot({
      path: templateScreenshotPath,
      fullPage: true
    });

    // Compare screenshots
    console.log(`    [${viewportName}] [3/3] Comparing pixels...`);
    const diffPath = path.join(validationDir, `${pageId}_${viewportName}_diff.png`);
    const comparison = await compareScreenshots(originalScreenshotPath, templateScreenshotPath, diffPath);

    if (comparison.error) {
      console.log(`    [${viewportName}] \x1b[31m✗ FAIL: ${comparison.error}\x1b[0m`);
      return {
        viewport: viewportName,
        result: 'FAIL',
        error: comparison.error
      };
    } else if (comparison.identical) {
      console.log(`    [${viewportName}] \x1b[32m✓ PASS: Pixel-perfect match\x1b[0m`);
      console.log(`    [${viewportName}] ${comparison.totalPixels.toLocaleString()} pixels compared`);
      return {
        viewport: viewportName,
        result: 'PASS',
        pixels: comparison.totalPixels,
        dimensions: comparison.dimensions
      };
    } else {
      console.log(`    [${viewportName}] \x1b[31m✗ FAIL: ${comparison.diffCount.toLocaleString()} pixels differ (${comparison.diffPercent.toFixed(4)}%)\x1b[0m`);
      console.log(`    [${viewportName}] Diff image: ${diffPath}`);
      return {
        viewport: viewportName,
        result: 'FAIL',
        diffPixels: comparison.diffCount,
        diffPercent: comparison.diffPercent,
        totalPixels: comparison.totalPixels,
        diffImage: diffPath
      };
    }
  } finally {
    await page.close();
  }
}

/**
 * Main execution
 */
async function main() {
  const { parseArgs, resolvePaths, ensureDir } = require('./resolve-paths');
  const { brand, type, legacyJobId } = parseArgs();

  let stage1Dir, stage3Dir, stage5Dir, manifestPath, jobDir;

  if (legacyJobId) {
    const baseDir = path.join(__dirname, '..', '..', 'templates', 'jobs');
    jobDir = path.join(baseDir, legacyJobId);
    if (!fs.existsSync(jobDir)) {
      console.error(`Error: Job directory not found: ${jobDir}`);
      process.exit(1);
    }
    stage1Dir = path.join(jobDir, 'render');
    stage3Dir = path.join(jobDir, 'template');
    stage5Dir = path.join(jobDir, 'validation');
    manifestPath = path.join(jobDir, 'manifest.json');
  } else {
    const paths = resolvePaths(brand, type);
    jobDir = paths.templateDir;
    stage1Dir = paths.stage1;
    stage3Dir = paths.stage3;
    stage5Dir = ensureDir(paths.stage5);
    manifestPath = paths.manifest;
  }

  console.log('═'.repeat(60));
  console.log('mBoost Template Extraction - Stage 5: Visual Validation');
  console.log('═'.repeat(60));
  console.log(`Brand: ${brand || 'legacy'} | Type: ${type || 'PDP'}`);
  console.log('═'.repeat(60));
  console.log('');
  console.log('VALIDATION MODE: BINARY (Desktop + Mobile)');
  console.log('Pixel-perfect match required for BOTH viewports.');
  console.log('Desktop: 1440x900 | Mobile: 375x667 (iPhone SE)');
  console.log('');

  // Load manifest
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const urls = manifest.urls || [];

  if (urls.length < 2) {
    console.error('Error: Need at least 2 URLs for validation');
    process.exit(1);
  }

  // Extract shop domain from URLs
  const shopMatch = urls[0].match(/https?:\/\/([^\/]+)/);
  const shop = shopMatch ? shopMatch[1] : null;

  if (!shop) {
    console.error('Error: Could not extract shop domain from URLs');
    process.exit(1);
  }

  console.log(`[Shop] ${shop}`);

  // Load template with hydration script
  const templatePath = path.join(stage3Dir, 'template_v1.html');
  if (!fs.existsSync(templatePath)) {
    console.error('Error: template_v1.html not found. Run stage 7 first.');
    process.exit(1);
  }

  const hydratePath = path.join(jobDir, 'template', 'hydrate.js');
  let templateHtml = fs.readFileSync(templatePath, 'utf8');

  if (fs.existsSync(hydratePath)) {
    const hydrateScript = fs.readFileSync(hydratePath, 'utf8');
    templateHtml = templateHtml.replace('</body>', `<script>\n${hydrateScript}\n</script>\n</body>`);
    console.log(`[Template] Injected hydrate.js`);
  } else {
    console.error('Error: hydrate.js not found. Run stage 9 first.');
    process.exit(1);
  }

  // Create validation output directory
  const validationDir = stage5Dir;
  if (!fs.existsSync(validationDir)) {
    fs.mkdirSync(validationDir, { recursive: true });
  }

  // Build page data map: extract dataLayer from each page's rendered DOM
  const pageDataMap = {};
  for (const pageResult of manifest.results) {
    if (!pageResult.success) continue;

    const urlObj = new URL(pageResult.url);
    const urlPath = urlObj.pathname;
    const pageDir = path.dirname(pageResult.files.screenshot);
    const renderedDomPath = path.join(pageDir, 'rendered_dom.html');

    if (fs.existsSync(renderedDomPath)) {
      const renderedDom = fs.readFileSync(renderedDomPath, 'utf8');

      // Extract dataLayer.push with ProductPage event (for SGS and similar platforms)
      const dataLayerMatch = renderedDom.match(/dataLayer\.push\((\{[^}]*"event"\s*:\s*"ProductPage"[^}]*\})\)/);
      if (dataLayerMatch) {
        try {
          const dataLayerData = JSON.parse(dataLayerMatch[1]);
          pageDataMap[urlPath] = { dataLayer: dataLayerData };
          console.log(`[PageData] Extracted dataLayer for ${urlPath}: ${dataLayerData.product_name || 'unknown'}`);
        } catch (e) {
          console.warn(`[PageData] Failed to parse dataLayer for ${urlPath}`);
        }
      }
    }
  }

  // Start server with page data map
  const server = createServer(templateHtml, shop, pageDataMap);
  await new Promise(resolve => server.listen(PORT, resolve));
  console.log(`[Server] Running at http://localhost:${PORT}`);

  // Launch browser with same viewport as Stage 1
  const browser = await puppeteer.launch({
    headless: 'new',
    protocolTimeout: 120000,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const results = [];
  let allPassed = true;

  try {
    // Test each page that was captured in Stage 1
    for (const pageResult of manifest.results) {
      if (!pageResult.success) continue;

      const url = pageResult.url;
      const pageId = pageResult.pageId;
      // Extract path from URL (works for both Shopify and generic sites)
      const urlObj = new URL(url);
      const urlPath = urlObj.pathname; // e.g., "/products/handle" or "/sgs-52cc-petrol-brush-cutter"

      console.log(`\n${'─'.repeat(60)}`);
      console.log(`Testing: ${urlPath} (${pageId})`);
      console.log('─'.repeat(60));

      // Check for original screenshots from Stage 1
      const originalDesktopScreenshot = pageResult.files.screenshot;
      const originalMobileScreenshot = pageResult.files.screenshot_mobile;

      if (!fs.existsSync(originalDesktopScreenshot)) {
        console.log(`  \x1b[31m✗ FAIL: Desktop screenshot not found\x1b[0m`);
        results.push({
          pageId,
          urlPath,
          url,
          result: 'FAIL',
          error: 'Desktop screenshot not found'
        });
        allPassed = false;
        continue;
      }

      if (!originalMobileScreenshot || !fs.existsSync(originalMobileScreenshot)) {
        console.log(`  \x1b[31m✗ FAIL: Mobile screenshot not found\x1b[0m`);
        results.push({
          pageId,
          urlPath,
          url,
          result: 'FAIL',
          error: 'Mobile screenshot not found - run Stage 1 with mobile capture'
        });
        allPassed = false;
        continue;
      }

      // Define viewports to test
      const viewports = [
        { name: 'desktop', width: 1440, height: 900, screenshot: originalDesktopScreenshot },
        { name: 'mobile', width: 375, height: 667, screenshot: originalMobileScreenshot }
      ];

      const pageResults = [];
      let pagePassedAll = true;

      // Test each viewport
      for (const viewport of viewports) {
        const testUrl = `http://localhost:${PORT}${urlPath}`;
        const testResult = await testViewport(
          browser,
          testUrl,
          urlPath,
          pageId,
          viewport,
          viewport.screenshot,
          validationDir
        );

        pageResults.push(testResult);
        if (testResult.result === 'FAIL') {
          pagePassedAll = false;
        }
      }

      // Page passes only if ALL viewports pass
      if (pagePassedAll) {
        console.log(`  \x1b[32m✓✓ PAGE PASS: All viewports matched\x1b[0m`);
        results.push({
          pageId,
          urlPath,
          url,
          result: 'PASS',
          viewports: pageResults
        });
      } else {
        console.log(`  \x1b[31m✗✗ PAGE FAIL: One or more viewports failed\x1b[0m`);
        results.push({
          pageId,
          urlPath,
          url,
          result: 'FAIL',
          viewports: pageResults
        });
        allPassed = false;
      }
    }
  } finally {
    await browser.close();
    server.close();
  }

  // Summary
  const passCount = results.filter(r => r.result === 'PASS').length;
  const failCount = results.filter(r => r.result === 'FAIL').length;

  console.log('\n' + '═'.repeat(60));
  console.log('VALIDATION RESULT');
  console.log('═'.repeat(60));
  console.log(`  Pages tested: ${results.length}`);
  console.log(`  Passed:       ${passCount}`);
  console.log(`  Failed:       ${failCount}`);
  console.log('');

  if (allPassed) {
    console.log('  \x1b[32m████████████████████████████████████████\x1b[0m');
    console.log('  \x1b[32m█           VALIDATION PASS            █\x1b[0m');
    console.log('  \x1b[32m█     Template is pixel-perfect        █\x1b[0m');
    console.log('  \x1b[32m████████████████████████████████████████\x1b[0m');
  } else {
    console.log('  \x1b[31m████████████████████████████████████████\x1b[0m');
    console.log('  \x1b[31m█           VALIDATION FAIL            █\x1b[0m');
    console.log('  \x1b[31m█   Template does not match original   █\x1b[0m');
    console.log('  \x1b[31m████████████████████████████████████████\x1b[0m');
    console.log('');
    console.log('  Check diff images in:');
    console.log(`    ${validationDir}/`);
  }

  // Save validation report
  const report = {
    stage: 8,
    stageName: 'Visual Validation',
    mode: 'BINARY',
    description: 'Pixel-perfect comparison. Any difference = FAIL.',
    jobId,
    timestamp: new Date().toISOString(),
    result: allPassed ? 'PASS' : 'FAIL',
    shop,
    summary: {
      pagesTests: results.length,
      passed: passCount,
      failed: failCount
    },
    pages: results
  };

  const reportPath = path.join(validationDir, 'validation_report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(`\n[Report] ${reportPath}`);

  // Update manifest
  manifest.stage8_complete = true;
  manifest.validationResult = allPassed ? 'PASS' : 'FAIL';
  manifest.validationPassed = passCount;
  manifest.validationFailed = failCount;
  fs.writeFileSync(path.join(jobDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  console.log('\n' + '═'.repeat(60));
  console.log('Stage 8 Complete');
  console.log('═'.repeat(60));

  if (allPassed) {
    console.log(`\n[Next] Run: node stage9-generate-hydrate.js ${jobId}`);
  } else {
    console.log('\nPipeline HALTED. Fix template issues before proceeding.');
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
