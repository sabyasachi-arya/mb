#!/usr/bin/env node
/**
 * mBoost Template Extraction - Stage 3: Template Generation
 *
 * Takes page 1's rendered DOM as the base (a complete, working page)
 * and surgically removes only the dynamic content identified by Stage 2.
 *
 * Core principle: The template IS the rendered page minus product-specific content.
 * All functionality (sliders, responsive layout, theme JS) stays intact.
 *
 * Usage: node stage3-template-generate.js <job_id>
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

/**
 * Discover the site's transparent placeholder image URL from the rendered DOM.
 * Shopify themes typically have a transparent.png in their assets.
 */
function discoverTransparentImage(doc) {
  // Always use a 1x1 transparent PNG data URI.
  // Shopify theme transparent.png URLs contain theme IDs that go stale
  // when the site changes themes, causing 404s. The data URI is guaranteed
  // to work from any domain, any time, and is only 68 bytes.
  return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
}

/**
 * Extract the Shopify template ID from the DOM (e.g., "template--25441363526010__main")
 */
function extractTemplateId(doc) {
  const allElements = doc.querySelectorAll('[id]');
  for (const el of allElements) {
    const match = el.id.match(/template--\d+__main/);
    if (match) return match[0];
  }
  return null;
}

/**
 * Extract shop domain from Shopify globals in script tags
 */
function extractShopDomain(doc) {
  const scripts = doc.querySelectorAll('script');
  for (const script of scripts) {
    const text = script.textContent || '';
    const match = text.match(/Shopify\.shop\s*=\s*"([^"]+)"/);
    if (match) return match[1];
  }
  return null;
}

/**
 * Extract the public-facing domain from the page (e.g. "peeko.co.uk")
 */
function extractPublicDomain(doc) {
  // Try og:url first
  const ogUrl = doc.querySelector('meta[property="og:url"]');
  if (ogUrl) {
    try { return new URL(ogUrl.getAttribute('content')).hostname.replace(/^www\./, ''); } catch (e) {}
  }
  // Try canonical
  const canonical = doc.querySelector('link[rel="canonical"]');
  if (canonical) {
    try { return new URL(canonical.getAttribute('href')).hostname.replace(/^www\./, ''); } catch (e) {}
  }
  return '';
}

/**
 * Get the site name from og:site_name meta tag
 */
function extractSiteName(doc) {
  const meta = doc.querySelector('meta[property="og:site_name"]');
  return meta ? meta.getAttribute('content') : '';
}

/**
 * Clear all product-specific images in the main product gallery and thumbnails.
 * Uses the site's own transparent placeholder to preserve layout and slider init.
 */
function clearProductImages(doc, transparentUrl, dynamicFields) {
  // Collect product-specific image file IDs from dynamic fields
  const productImageIds = new Set();
  for (const field of dynamicFields.dynamicFields || []) {
    if (field.type === 'image-id' && field.imageId) {
      productImageIds.add(field.imageId);
    }
    if (field.type === 'api-image' && field.fileId) {
      productImageIds.add(field.fileId);
    }
    if (field.type === 'api-image' && field.url) {
      const match = field.url.match(/cdn\/shop\/(?:files|products)\/([^?\/]+)/);
      if (match) productImageIds.add(match[1].split('.')[0]);
    }
  }

  // Collect all dynamic image src/srcset values from Stage 2 (page 1 values)
  const dynamicImageUrls = new Set();
  for (const field of dynamicFields.dynamicFields || []) {
    if (['src', 'srcset', 'data-srcset', 'data-src'].includes(field.attr)) {
      const page1Value = field.values ? field.values[0] : '';
      if (page1Value) {
        // Extract unique CDN file paths from srcset entries
        const urls = page1Value.split(',').map(s => s.trim().split(' ')[0]);
        urls.forEach(u => {
          if (u) dynamicImageUrls.add(u.trim());
        });
      }
    }
  }

  let cleared = 0;

  // Clear ALL product-specific images across the entire page.
  // Stage 3 has no hydration script, so any product image left in the DOM
  // will either show (via lazy loading) or be stale. Clear everything —
  // including related products, recently viewed, and featured collections.
  // Stage 4's hydration script handles repopulation for all sections.
  doc.querySelectorAll('img').forEach(img => {
    // Only clear images inside product-relevant areas.
    // Images in header, footer, and other site chrome are static — preserve them.
    const inProductArea = img.closest(
      'section[id*="__main"], ' +           // main product section
      '.products-carousel, ' +               // product carousels
      'product-recommendations, ' +          // recommendation custom elements
      '.product-recommendations, ' +         // recommendation divs
      '[id*="related-products"], ' +         // related products
      '[id*="recently_viewed"], ' +          // recently viewed
      '[id*="featured_collection"]'          // featured collections
    );
    if (!inProductArea) {
      return; // preserve images outside product areas (header, footer, banners)
    }

    let isProduct = false;
    for (const attr of ['src', 'srcset', 'data-srcset', 'data-src']) {
      const val = img.getAttribute(attr) || '';
      if (val.includes('cdn/shop/files/') || val.includes('cdn/shop/products/')) {
        if (attr === 'src' || attr === 'data-src') {
          img.setAttribute(attr, transparentUrl);
        } else {
          img.setAttribute(attr, '');
        }
        isProduct = true;
      }
    }
    if (isProduct) {
      img.classList.remove('image-lazy-loading', 'loading-animation--breathing');
      cleared++;
    }
  });

  // Clear preload links for product images
  doc.querySelectorAll('link[rel="preload"][as="image"]').forEach(link => {
    const href = link.getAttribute('href') || '';
    const srcset = link.getAttribute('imagesrcset') || '';
    if (href.includes('cdn/shop/files/') || srcset.includes('cdn/shop/files/')) {
      link.setAttribute('href', transparentUrl);
      link.setAttribute('imagesrcset', transparentUrl + ' 823w');
    }
  });

  // Clear product-recommendations sections — both the data-url AND the baked-in content.
  // Puppeteer captured the page after recommendations loaded, so the cards are in the DOM.
  // Clearing data-url prevents re-fetch; clearing innerHTML removes stale rendered cards.
  // The theme JS will repopulate when Stage 4 sets the new product_id in data-url.
  doc.querySelectorAll('product-recommendations[data-url]').forEach(el => {
    el.setAttribute('data-url', '');
    el.innerHTML = '<!-- mboost:recommendations -->';
    cleared++;
  });
  // Shopify themes also use [data-url*="recommendations"] on divs inside sections
  doc.querySelectorAll('[data-url*="/recommendations/"]').forEach(el => {
    el.setAttribute('data-url', '');
    // Clear the entire parent section's product cards container
    const section = el.closest('section');
    if (section) {
      const carouselContainer = section.querySelector('.products, .carousel, .product-list');
      if (carouselContainer) {
        carouselContainer.innerHTML = '<!-- mboost:recommendations -->';
      } else {
        // Fallback: clear the carousel-inner-container
        const inner = section.querySelector('.carousel-inner-container');
        if (inner) inner.innerHTML = '<!-- mboost:recommendations -->';
      }
    }
    cleared++;
  });
  doc.querySelectorAll('[id*="recently_viewed"] [data-url]').forEach(el => {
    el.setAttribute('data-url', '');
    const container = el.closest('[id*="recently_viewed"]');
    if (container) container.innerHTML = '<!-- mboost:recently-viewed -->';
    cleared++;
  });

  console.log(`[Images] Cleared ${cleared} product-specific images → transparent placeholder`);
  return cleared;
}

/**
 * Clear product-specific text content identified by Stage 2.
 * Instead of replacing with {{placeholders}}, we just clear the text nodes.
 * The population script will overwrite them.
 * CSS hides the product area until population completes, so empty text is fine.
 */
function clearDynamicText(doc, dynamicFields) {
  let cleared = 0;

  // Collect page 1 values for text fields and non-image attributes
  const textValues = new Set();
  const attrsToClear = []; // { value, attr }

  for (const field of dynamicFields.dynamicFields || []) {
    if (!field.values || !field.values[0]) continue;
    const page1Value = field.values[0].trim();
    if (!page1Value) continue;

    if (field.type === 'text') {
      textValues.add(page1Value);
    } else if (field.type === 'attr' && field.attr) {
      // Skip image attrs — handled by clearProductImages
      if (['src', 'srcset', 'data-srcset'].includes(field.attr)) continue;
      attrsToClear.push({ value: page1Value, attr: field.attr });
    }
  }

  // Clear text nodes: walk the DOM and clear any element whose trimmed text matches a page 1 value
  // Only clear leaf elements (no children with text) to avoid clearing parent containers
  function walkAndClear(node) {
    if (!node || !node.children) return;
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      const tag = child.tagName;
      // Skip script/style elements
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
      // Skip mBoost elements
      if (child.id && child.id.startsWith('mboost')) continue;
      // Skip Related Products and other recommendation sections — the theme's own JS populates these
      if (child.closest && (child.closest('[id*="related-products"]') || child.closest('[id*="recently_viewed"]') || child.closest('[id*="featured_collection"]'))) continue;

      const text = child.textContent ? child.textContent.trim() : '';
      // Only clear leaf-ish elements (text matches exactly, not a big container)
      if (text && textValues.has(text) && text.length < 200) {
        // Only clear true leaf elements — no child elements at all
        // This prevents clearing a parent div that happens to contain
        // matching text in a child (which would destroy the child element)
        const childElCount = child.children ? child.children.length : 0;
        if (childElCount === 0) {
          child.innerHTML = '<!-- mboost:dynamic -->';
          cleared++;
        }
      }
      walkAndClear(child);
    }
  }
  walkAndClear(doc.body);

  // Clear non-image attributes that match page 1 values
  for (const { value, attr } of attrsToClear) {
    doc.querySelectorAll(`[${attr}]`).forEach(el => {
      // Skip recommendation/collection sections
      if (el.closest && (el.closest('[id*="related-products"]') || el.closest('[id*="recently_viewed"]') || el.closest('[id*="featured_collection"]'))) return;
      const current = (el.getAttribute(attr) || '').trim();
      if (current === value) {
        el.setAttribute(attr, '');
        cleared++;
      }
    });
  }

  console.log(`[Text] Cleared ${cleared} dynamic text/attribute values`);
  return cleared;
}

/**
 * Clean up meta tags - empty product-specific content
 */
function clearMetaTags(doc, siteName) {
  const metasToClear = [
    { selector: 'meta[property="og:title"]', attr: 'content' },
    { selector: 'meta[property="og:description"]', attr: 'content' },
    { selector: 'meta[property="og:image"]', attr: 'content' },
    { selector: 'meta[property="og:image:secure_url"]', attr: 'content' },
    { selector: 'meta[property="og:url"]', attr: 'content' },
    { selector: 'meta[name="twitter:title"]', attr: 'content' },
    { selector: 'meta[name="twitter:description"]', attr: 'content' },
    { selector: 'meta[name="description"]', attr: 'content' },
  ];

  let cleared = 0;
  for (const { selector, attr } of metasToClear) {
    const el = doc.querySelector(selector);
    if (el) {
      el.setAttribute(attr, '');
      cleared++;
    }
  }

  // Set title to just site name
  const titleEl = doc.querySelector('title');
  if (titleEl && siteName) {
    titleEl.textContent = siteName;
  }

  // Clear canonical link
  const canonical = doc.querySelector('link[rel="canonical"]');
  if (canonical) {
    canonical.setAttribute('href', '');
    cleared++;
  }

  // Clear oembed link (contains product-specific URL)
  const oembed = doc.querySelector('link[type="application/json+oembed"]');
  if (oembed) {
    oembed.setAttribute('href', '');
    cleared++;
  }

  console.log(`[Meta] Cleared ${cleared} product-specific meta tags`);
  return cleared;
}

/**
 * Remove Product/ProductGroup JSON-LD blocks (keep LocalBusiness, Organization, etc.)
 */
function removeProductJsonLd(doc) {
  let removed = 0;
  doc.querySelectorAll('script[type="application/ld+json"]').forEach(script => {
    try {
      const data = JSON.parse(script.textContent);
      if (data['@type'] === 'Product' || data['@type'] === 'ProductGroup') {
        script.remove();
        removed++;
      }
    } catch (e) {
      // Not valid JSON or can't parse - leave it
    }
  });
  console.log(`[JSON-LD] Removed ${removed} product-specific structured data blocks`);
  return removed;
}

/**
 * Inject CSS to hide product area until population script reveals it
 */
function injectHideCSS(doc, publicDomain) {
  const style = doc.createElement('style');
  style.id = 'mboost-prerender-hide';
  style.textContent = `
/* mBoost: Hide inventory/delivery - requires Storefront API (not available from public JSON) */
.product-inventory,
.product-delivery-eta {
  display: none !important;
}

/* mBoost: Hide consent banner */
#shopify-buyer-consent,
#shopify-pc__banner,
.shopify-pc__banner__dialog,
.shopify-consent-banner,
[data-shopify-consent],
.privacy-banner {
  display: none !important;
}
`;

  // Also create a script to save native XHR/fetch before analytics scripts wrap them
  // and hide cookie consent dialogs on localhost (they don't persist on non-registered domains)
  const script = doc.createElement('script');
  script.id = 'mboost-native-xhr';
  script.textContent = `// mBoost: Save native XHR before Shopify analytics wraps it
window.__mboostXHR = XMLHttpRequest;
window.__mboostFetch = typeof fetch === 'function' ? fetch.bind(window) : null;
// Hide cookie consent on non-shop domains (Cookiebot can't persist on unregistered domains)
(function() {
  var shop = '${publicDomain || ''}';
  var h = location.hostname;
  if (shop && h !== shop && h !== 'www.' + shop) {
    var s = document.createElement('style');
    s.textContent = '#CybotCookiebotDialog, #CybotCookiebotDialogBodyUnderlay, .cookieconsent, .cc-window { display:none!important }';
    document.documentElement.appendChild(s);
  }
})();`;

  // Insert script first, then style — both at the very beginning of <head>
  const head = doc.querySelector('head');
  if (head && head.firstChild) {
    head.insertBefore(style, head.firstChild);
    head.insertBefore(script, head.firstChild);
  } else if (head) {
    head.appendChild(script);
    head.appendChild(style);
  }

  console.log(`[CSS] Injected prerender-hide styles`);
  console.log(`[JS] Injected native XHR/fetch saver`);
}

/**
 * Clear product-specific elements that generic text matching misses.
 * These are structural elements, inline scripts, and form data that contain
 * hardcoded product IDs, descriptions, and metadata from page 1.
 */
function clearProductSpecificElements(doc, dynamicFields) {
  let cleared = 0;

  // 1. Clear Klevu page metadata script (contains product name, URL, ID, price)
  const allScripts = doc.querySelectorAll('script');
  for (const script of allScripts) {
    const text = script.textContent || '';

    // Klevu page meta — product-specific tracking data
    if (text.includes('klevu_page_meta')) {
      script.textContent = '/* mboost: klevu_page_meta cleared */';
      cleared++;
      continue;
    }

    // __st Shopify tracking — contains product ID, URL, page type
    if (script.id === '__st' || text.includes('var __st=')) {
      script.textContent = '/* mboost: __st cleared */';
      cleared++;
      continue;
    }
  }

  // 2. Remove wpm script (web pixels manager — contains product data in data attributes)
  doc.querySelectorAll('script[src*="wpm/"]').forEach(script => {
    script.remove();
    cleared++;
  });

  // 3. Clear ALL product detail tabs — Description, Ingredients, Details
  //    Every tab in the product section is product-specific:
  //    - Description: product body_html
  //    - Ingredients: unique per product (noodles vs lager vs detergent)
  //    - Details: best-before, specs, etc.
  //    Clear ALL .qe-toggle-content blocks inside the main product section.
  const mainProductSection = doc.querySelector('section[id*="__main"]');
  if (mainProductSection) {
    mainProductSection.querySelectorAll('.qe-toggle-content').forEach(el => {
      el.innerHTML = '<!-- mboost:dynamic -->';
      cleared++;
    });
    // Also clear the .additional-information list if present (Details tab alternative)
    mainProductSection.querySelectorAll('.additional-information').forEach(el => {
      el.innerHTML = '<!-- mboost:dynamic -->';
      cleared++;
    });
  }
  // Fallback: also try common selectors for other themes
  const fallbackDescSelectors = [
    '.product-description__content',
    '[class*="product-description"] .rte',
    '.product__description .rte',
  ];
  for (const sel of fallbackDescSelectors) {
    doc.querySelectorAll(sel).forEach(el => {
      if (!el.closest || !el.closest('section[id*="__main"]')) {
        // Only clear if not already handled above
        el.innerHTML = '<!-- mboost:dynamic -->';
        cleared++;
      }
    });
  }

  // 3b. Clear ALL product carousel sections entirely.
  //     These contain baked-in product cards with forms, variant IDs, delivery HTML, tooltips.
  //     Whether static ("Trending Deals") or dynamic (recommendations), the card content is
  //     product-specific and must be cleared. The section shell and heading are preserved
  //     so the theme can repopulate if needed.
  doc.querySelectorAll('section.products-carousel, section[class*="products-carousel"]').forEach(section => {
    // Preserve the section heading (e.g. "Trending Deals", "You also might like")
    // but clear the product cards container
    const productsContainer = section.querySelector('.products.carousel, .products, .carousel');
    if (productsContainer) {
      productsContainer.innerHTML = '<!-- mboost:carousel-products -->';
      cleared++;
    } else {
      // Fallback: clear the inner container
      const inner = section.querySelector('.carousel-inner-container');
      if (inner) {
        inner.innerHTML = '<!-- mboost:carousel-products -->';
        cleared++;
      }
    }
  });

  // 3c. Clear product badge elements (variant unit labels like "8 x 84g Pots")
  if (mainProductSection) {
    mainProductSection.querySelectorAll('.badge').forEach(el => {
      el.querySelectorAll('span').forEach(span => {
        span.textContent = '';
      });
      el.setAttribute('style', 'display:none !important');
      cleared++;
    });
  }

  // 4. Clear product-specific form attributes
  //    Form IDs like product_form_11284114571605, data-variantid, data-product-id
  doc.querySelectorAll('form[id^="product_form_"]').forEach(form => {
    // Only clear the MAIN product form (inside the product section), not carousel forms
    const section = form.closest('section[id*="__main"]');
    if (section) {
      form.removeAttribute('id');
      form.setAttribute('id', 'product_form_TEMPLATE');
      cleared++;
    }
  });

  // Clear hidden input values that contain product/variant IDs in the main product form
  const mainSection = doc.querySelector('section[id*="__main"]');
  if (mainSection) {
    mainSection.querySelectorAll('input[name="id"], input[name="product-id"]').forEach(input => {
      input.setAttribute('value', '');
      cleared++;
    });
    // Clear data-variantid on the form
    mainSection.querySelectorAll('form[data-variantid]').forEach(form => {
      form.setAttribute('data-variantid', '');
      cleared++;
    });
    // Clear data-product-id on delivery info
    mainSection.querySelectorAll('[data-product-id]').forEach(el => {
      el.setAttribute('data-product-id', '');
      cleared++;
    });
    // Clear data-rrp, data-price, data-save on discount badge
    mainSection.querySelectorAll('[data-rrp], [data-price], [data-save]').forEach(el => {
      el.setAttribute('data-rrp', '');
      el.setAttribute('data-price', '');
      el.setAttribute('data-save', '');
      cleared++;
    });
  }

  // 5. Clear product-specific data-url on recommendation/carousel sections
  //    These use different selectors across themes (products_carousel, product-recommendations, etc.)
  doc.querySelectorAll('[data-url*="product_id="], [data-url*="recommendations"]').forEach(el => {
    el.setAttribute('data-url', '');
    cleared++;
  });
  doc.querySelectorAll('[data-current-product-handle]').forEach(el => {
    el.setAttribute('data-current-product-handle', '');
    cleared++;
  });

  console.log(`[Product-specific] Cleared ${cleared} product-specific elements (scripts, forms, description)`);
  return cleared;
}

/**
 * Remove slider transform styles baked in by Puppeteer's rendering
 */
function removeSliderTransforms(html) {
  const before = html.length;
  const result = html.replace(/style="transform: translate3d\([^)]+\)[^"]*"/g, 'style=""');
  const removed = (before - result.length);
  if (removed > 0) {
    console.log(`[Transforms] Removed baked-in slider transform styles`);
  }
  return result;
}

/**
 * Main execution
 */
async function main() {
  const { parseArgs, resolvePaths, ensureDir } = require('./resolve-paths');
  const { brand, type, legacyJobId } = parseArgs();

  let stage1Dir, stage2Dir, stage3Dir, jobDir, manifestPath;

  if (legacyJobId) {
    const baseDir = path.join(__dirname, '..', '..', 'templates', 'jobs');
    jobDir = path.join(baseDir, legacyJobId);
    if (!fs.existsSync(jobDir)) {
      console.error(`Error: Job directory not found: ${jobDir}`);
      process.exit(1);
    }
    stage1Dir = path.join(jobDir, 'render');
    stage2Dir = path.join(jobDir, 'normalized');
    stage3Dir = path.join(jobDir, 'template');
    manifestPath = path.join(jobDir, 'manifest.json');
    // Stage 2 puts dynamic fields in diff/
    var diffDir = path.join(jobDir, 'diff');
  } else {
    const paths = resolvePaths(brand, type);
    jobDir = paths.templateDir;
    stage1Dir = paths.stage1;
    stage2Dir = paths.stage2;
    stage3Dir = ensureDir(paths.stage3);
    manifestPath = paths.manifest;
    var diffDir = paths.stage2;
  }

  console.log('═'.repeat(60));
  console.log('mBoost Template Extraction - Stage 3: Template Generation');
  console.log('═'.repeat(60));
  console.log(`Brand: ${brand || 'legacy'} | Type: ${type || 'PDP'}`);
  console.log('═'.repeat(60));

  // Load dynamic fields from Stage 2
  const dynamicFieldsPath = path.join(diffDir, 'dynamic_fields.json');
  if (!fs.existsSync(dynamicFieldsPath)) {
    console.error('Error: dynamic_fields.json not found. Run stage 2 first.');
    process.exit(1);
  }

  const dynamicFields = JSON.parse(fs.readFileSync(dynamicFieldsPath, 'utf8'));
  console.log(`\n[Input] ${dynamicFields.dynamicFields.length} dynamic fields identified by Stage 2`);

  // Load page 1's NORMALIZED DOM — analytics/tracking scripts already stripped by Stage 2
  const page1NormPath = path.join(stage2Dir, 'page1_normalized.html');
  const page1RawPath = path.join(stage1Dir, 'page1', 'rendered_dom.html');
  const page1HtmlPath = fs.existsSync(page1NormPath) ? page1NormPath : page1RawPath;

  if (!fs.existsSync(page1HtmlPath)) {
    console.error('Error: page1 HTML not found. Run stages 1-2 first.');
    process.exit(1);
  }

  const html = fs.readFileSync(page1HtmlPath, 'utf8');
  const usingNormalized = page1HtmlPath === page1NormPath;
  console.log(`[Base] ${usingNormalized ? 'page1_normalized.html' : 'rendered_dom.html'} (${(html.length / 1024).toFixed(1)} KB)`);
  console.log(`[Approach] Taking ${usingNormalized ? 'normalized' : 'rendered'} page, surgically removing dynamic content`);

  // Parse DOM
  const dom = new JSDOM(html);
  const doc = dom.window.document;

  // Extract site info
  const siteName = extractSiteName(doc);
  const templateId = extractTemplateId(doc);
  const shopDomain = extractShopDomain(doc);
  const publicDomain = extractPublicDomain(doc);
  console.log(`[Site] ${siteName} | Template: ${templateId} | Shop: ${shopDomain} | Domain: ${publicDomain}`);

  // Discover transparent placeholder image
  const transparentUrl = discoverTransparentImage(doc);
  console.log(`[Placeholder] ${transparentUrl.substring(0, 80)}...`);

  // Step 1: Inject CSS to hide product area
  console.log('\n--- Step 1: Inject hide CSS ---');
  injectHideCSS(doc, publicDomain);

  // Step 2: Clear product-specific images
  console.log('\n--- Step 2: Clear product images ---');
  clearProductImages(doc, transparentUrl, dynamicFields);

  // Step 3: Clear meta tags
  console.log('\n--- Step 3: Clear meta tags ---');
  clearMetaTags(doc, siteName);

  // Step 4: Remove product JSON-LD
  console.log('\n--- Step 4: Remove product JSON-LD ---');
  removeProductJsonLd(doc);

  // Step 5: Clear dynamic text (minimal — CSS hides the area)
  console.log('\n--- Step 5: Clear dynamic text ---');
  clearDynamicText(doc, dynamicFields);

  // Step 5a: Clear product-specific elements that text matching misses
  console.log('\n--- Step 5a: Clear product-specific elements ---');
  clearProductSpecificElements(doc, dynamicFields);

  // Step 5b: Remove slider clones from DOM
  // The captured DOM has slider.js-created clones (class="slider-slide--clone").
  // These must be removed so slider.js creates fresh clones on page load with correct content.
  console.log('\n--- Step 5b: Remove slider clones ---');
  const clones = doc.querySelectorAll('.slider-slide--clone');
  let cloneCount = 0;
  clones.forEach(clone => { clone.remove(); cloneCount++; });
  console.log(`[Clones] Removed ${cloneCount} slider clone elements`);

  // Serialize
  let template = dom.serialize();

  // Step 6: Remove slider transforms
  console.log('\n--- Step 6: Clean up slider transforms ---');
  template = removeSliderTransforms(template);

  // Save template to stage3 directory
  const templateDir = stage3Dir;
  ensureDir(templateDir);

  const templatePath = path.join(templateDir, 'template_v1.html');
  fs.writeFileSync(templatePath, template, 'utf8');
  console.log(`\n[Saved] template_v1.html (${(template.length / 1024).toFixed(1)} KB)`);

  // Update manifest
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.stage3_complete = true;
  manifest.templatePath = templatePath;
  manifest.transparentUrl = transparentUrl;
  manifest.templateId = templateId;
  manifest.shopDomain = shopDomain;
  manifest.siteName = siteName;
  // Store title format for population script
  const titleEl = new JSDOM(html).window.document.querySelector('title');
  if (titleEl) {
    const ogTitle = new JSDOM(html).window.document.querySelector('meta[property="og:title"]');
    const productTitle = ogTitle ? ogTitle.getAttribute('content') : '';
    if (productTitle && titleEl.textContent.includes(productTitle)) {
      manifest.titleFormat = titleEl.textContent.replace(productTitle, '{TITLE}');
    }
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  // Save stage report
  const logsDir = path.join(jobDir, 'logs');
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }

  const report = {
    stage: 3,
    stageName: 'Template Generation',
    brand: brand || manifest.brand || 'unknown',
    type: type || manifest.type || 'PDP',
    timestamp: new Date().toISOString(),
    approach: 'Rendered page as base, surgical dynamic content removal',
    input: {
      basePage: 'render/page1/rendered_dom.html',
      baseSize: html.length,
      dynamicFieldCount: dynamicFields.dynamicFields.length
    },
    output: {
      templatePath,
      templateSize: template.length,
      transparentUrl,
      templateId,
      siteName
    },
    nextStage: 'Stage 4: Population Script Generation'
  };

  fs.writeFileSync(path.join(logsDir, 'stage3_report.json'), JSON.stringify(report, null, 2));

  console.log('\n' + '═'.repeat(60));
  console.log('Stage 3 Complete');
  console.log('═'.repeat(60));
  console.log(`Template: ${templatePath}`);
  console.log(`\n[Next] Run: node stage4-generate-hydrate.js --brand ${brand || 'BRAND'} --type ${type || 'TYPE'}`);
}

main().catch(err => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
