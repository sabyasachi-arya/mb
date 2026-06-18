#!/usr/bin/env node
/**
 * Simple server to view SGS templates with hydration
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const PORT = 3003;
const jobId = 'job-2026-03-20T13-55-28-c1358f44';
const baseDir = path.join(__dirname, '../../templates/jobs');
const jobDir = path.join(baseDir, jobId);

// Load manifest
const manifest = JSON.parse(fs.readFileSync(path.join(jobDir, 'manifest.json'), 'utf8'));

const shop = 'www.sgs-engineering.com';

// Build page data map - extract dataLayer + images from rendered DOM files
const pageDataMap = {};
for (const pageResult of manifest.results) {
  if (!pageResult.success) continue;
  const urlObj = new URL(pageResult.url);
  const urlPath = urlObj.pathname;
  const pageDir = path.dirname(pageResult.files.screenshot);
  const renderedDomPath = path.join(pageDir, 'rendered_dom.html');

  if (fs.existsSync(renderedDomPath)) {
    const renderedDom = fs.readFileSync(renderedDomPath, 'utf8');

    // Extract dataLayer
    const dataLayerMatch = renderedDom.match(/dataLayer\.push\((\{[^}]*"event"\s*:\s*"ProductPage"[^}]*\})\)/);
    let dataLayerData = null;
    if (dataLayerMatch) {
      try {
        dataLayerData = JSON.parse(dataLayerMatch[1]);
      } catch (e) {
        console.log(`[Error parsing dataLayer for ${urlPath}]`);
      }
    }

    // Extract all product images from HTML
    const imageUrls = [];
    const imageRegex = /https:\/\/content\.sgs-engineering\.com\/upload\/images\/original\/[^"']+/g;
    let imageMatch;
    while ((imageMatch = imageRegex.exec(renderedDom)) !== null) {
      // Decode HTML entities (&amp; -> &)
      const url = imageMatch[0].replace(/&amp;/g, '&');
      if (!imageUrls.includes(url)) {
        imageUrls.push(url);
      }
    }

    pageDataMap[urlPath] = {
      html: renderedDom,
      dataLayer: dataLayerData,
      images: imageUrls
    };

    const productName = dataLayerData ? dataLayerData.product_name : 'Unknown';
    console.log(`[Loaded] ${urlPath} -> ${productName} (${imageUrls.length} images)`);
  }
}

// Create server
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // Serve extracted product data (dataLayer + images)
  if (url.pathname.startsWith('/product-data/')) {
    const productPath = url.pathname.replace('/product-data', '');
    const pageData = pageDataMap[productPath];

    if (pageData && pageData.dataLayer) {
      const productData = {
        ...pageData.dataLayer,
        imageUrls: pageData.images
      };
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(JSON.stringify(productData, null, 2));
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: 'Product data not found' }));
    return;
  }

  // Proxy API endpoints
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
    proxyReq.on('error', () => {
      res.writeHead(500);
      res.end('Proxy error');
    });
    proxyReq.end();
    return;
  }

  // Proxy static assets
  if (url.pathname.match(/\.(css|js|jpg|jpeg|png|gif|svg|woff|woff2|ttf|eot|ico|webp)$/i) ||
      url.pathname.startsWith('/content/') ||
      url.pathname.startsWith('/assets/')) {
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
        'Access-Control-Allow-Origin': '*'
      });
      proxyRes.pipe(res);
    });
    proxyReq.on('error', () => {
      res.writeHead(404);
      res.end('Asset not found');
    });
    proxyReq.end();
    return;
  }

  // Serve index page
  if (url.pathname === '/') {
    const indexHtml = `
<!DOCTYPE html>
<html>
<head>
  <title>SGS Engineering Templates</title>
  <style>
    body { font-family: system-ui; max-width: 800px; margin: 50px auto; padding: 20px; }
    h1 { color: #333; }
    .product { background: #f5f5f5; padding: 20px; margin: 15px 0; border-radius: 8px; }
    .product h2 { margin-top: 0; color: #0066cc; }
    a { color: #0066cc; text-decoration: none; font-weight: 500; }
    a:hover { text-decoration: underline; }
    code { background: #e8e8e8; padding: 2px 6px; border-radius: 3px; }
  </style>
</head>
<body>
  <h1>SGS Engineering Product Templates</h1>
  <p>Click any product to view the hydrated template:</p>
  
  <div class="product">
    <h2>Product 1: SGS 52cc Petrol Brush Cutter</h2>
    <p><a href="/sgs-52cc-petrol-brush-cutter" target="_blank">View Template →</a></p>
    <p><small>Original: <code>https://www.sgs-engineering.com/sgs-52cc-petrol-brush-cutter</code></small></p>
  </div>

  <div class="product">
    <h2>Product 2: Stiga HT 500e Hedge Trimmer</h2>
    <p><a href="/stiga-ht-500e-kit-cordless-hedge-trimmer" target="_blank">View Template →</a></p>
    <p><small>Original: <code>https://www.sgs-engineering.com/stiga-ht-500e-kit-cordless-hedge-trimmer</code></small></p>
  </div>

  <div class="product">
    <h2>Product 3: SGS 1800W Inverter Generator</h2>
    <p><a href="/sgs-inverter-generator-2000w" target="_blank">View Template →</a></p>
    <p><small>Original: <code>https://www.sgs-engineering.com/sgs-inverter-generator-2000w</code></small></p>
  </div>

  <hr style="margin: 40px 0;">
  <p><strong>How it works:</strong></p>
  <ul>
    <li>Single template HTML file with placeholders</li>
    <li>Product data injected via <code>window.dataLayer</code></li>
    <li>Hydration script populates placeholders dynamically</li>
    <li>All CSS/JS/images proxied from live SGS site</li>
  </ul>
</body>
</html>`;
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(indexHtml);
    return;
  }

  // Serve original rendered page (to show what it should look like)
  if (url.pathname.length > 1) {
    const pageData = pageDataMap[url.pathname];

    if (pageData) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(pageData.html);
      return;
    }

    // If URL not found in map, return 404
    res.writeHead(404);
    res.end('Page not found - available pages: ' + Object.keys(pageDataMap).join(', '));
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log('\n' + '═'.repeat(60));
  console.log('SGS Engineering Template Server');
  console.log('═'.repeat(60));
  console.log(`\nServer running at: http://localhost:${PORT}`);
  console.log('\nOpen this URL in your browser to view the templates\n');
  console.log('Press Ctrl+C to stop the server');
  console.log('═'.repeat(60) + '\n');
});
