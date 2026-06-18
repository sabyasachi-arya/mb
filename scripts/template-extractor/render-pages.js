#!/usr/bin/env node
/**
 * Template Extractor - Page Renderer
 * Renders multiple URLs and extracts HTML + JSON-LD data
 *
 * Usage: node render-pages.js '["url1", "url2", "url3"]'
 * Output: JSON with rendered HTML and structured data for each URL
 */

const puppeteer = require('puppeteer');

async function renderPage(browser, url) {
  const page = await browser.newPage();

  // Set realistic viewport and user agent
  await page.setViewport({ width: 1440, height: 900 });
  await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

  try {
    // Navigate and wait for network idle
    await page.goto(url, {
      waitUntil: 'networkidle2',
      timeout: 30000
    });

    // Wait a bit more for any lazy-loaded content
    await page.waitForTimeout(2000);

    // Extract JSON-LD structured data
    const jsonLd = await page.evaluate(() => {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      const data = [];
      scripts.forEach(script => {
        try {
          data.push(JSON.parse(script.textContent));
        } catch (e) {}
      });
      return data;
    });

    // Extract the full HTML
    const html = await page.content();

    // Extract key meta information
    const meta = await page.evaluate(() => {
      return {
        title: document.title,
        canonical: document.querySelector('link[rel="canonical"]')?.href || null,
        ogTitle: document.querySelector('meta[property="og:title"]')?.content || null,
        ogImage: document.querySelector('meta[property="og:image"]')?.content || null,
      };
    });

    await page.close();

    return {
      url,
      success: true,
      html,
      jsonLd,
      meta
    };

  } catch (error) {
    await page.close();
    return {
      url,
      success: false,
      error: error.message
    };
  }
}

async function main() {
  // Parse input URLs from command line
  const input = process.argv[2];
  if (!input) {
    console.error(JSON.stringify({ error: 'No URLs provided. Usage: node render-pages.js \'["url1", "url2"]\'' }));
    process.exit(1);
  }

  let urls;
  try {
    urls = JSON.parse(input);
  } catch (e) {
    console.error(JSON.stringify({ error: 'Invalid JSON input for URLs' }));
    process.exit(1);
  }

  if (!Array.isArray(urls) || urls.length < 2) {
    console.error(JSON.stringify({ error: 'Need at least 2 URLs for comparison' }));
    process.exit(1);
  }

  // Launch browser
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  try {
    // Render all pages in parallel
    const results = await Promise.all(
      urls.map(url => renderPage(browser, url))
    );

    // Output results
    console.log(JSON.stringify({
      success: true,
      pages: results,
      timestamp: new Date().toISOString()
    }));

  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(JSON.stringify({ error: err.message }));
  process.exit(1);
});
