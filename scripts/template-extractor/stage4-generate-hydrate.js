#!/usr/bin/env node
/**
 * mBoost Template Extraction - Stage 4: Population Script Generation
 *
 * Generates a script that, when embedded in the template from Stage 3,
 * fetches product data from the site's API and populates all dynamic content.
 *
 * The script is modeled on the proven approach from pre-render-efficient.html:
 * - Extract product handle from URL
 * - Fetch /products/{handle}.json
 * - Populate title, price, images, description, meta tags
 * - Fetch /recommendations/products.json for related products
 * - Reveal the product area once done
 *
 * Usage: node stage4-generate-hydrate.js <job_id>
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

/**
 * Detect platform from URLs or HTML
 */
function detectPlatform(urls, html) {
  if (html.includes('cdn.shopify.com') || html.includes('Shopify.theme') || html.includes('Shopify.shop')) {
    return 'shopify';
  }
  if (urls.some(u => u.includes('myshopify.com'))) {
    return 'shopify';
  }
  if (html.includes('wp-content') || html.includes('woocommerce')) {
    return 'woocommerce';
  }
  return 'generic';
}

/**
 * Extract currency from meta tags
 */
function extractCurrency(html) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const meta = doc.querySelector('meta[property="og:price:currency"]');
  if (meta) return meta.getAttribute('content');
  if (html.includes('£')) return 'GBP';
  if (html.includes('€')) return 'EUR';
  return 'USD';
}

/**
 * Generate the Shopify population script using discovered selectors.
 * This is the script that runs in the browser to populate the template.
 */
function generateShopifyPopulationScript(shop, selectors, currency, titleFormat, siteName) {
  const currencySymbol = currency === 'GBP' ? '£' : currency === 'EUR' ? '€' : '$';
  const templateId = selectors.templateId || '';

  // Build title update code
  let titleCode;
  if (titleFormat) {
    const escapedFormat = titleFormat
      .replace(/\\/g, '\\\\')
      .replace(/`/g, '\\`')
      .replace(/\{TITLE\}/g, '${product.title}');
    titleCode = `document.title = \`${escapedFormat}\`;`;
  } else if (siteName) {
    titleCode = `document.title = product.title + ' \\u2013 ${siteName}';`;
  } else {
    titleCode = `document.title = product.title;`;
  }

  // Gallery selectors
  const gal = selectors.gallery || {};
  const galContainer = gal.containerSelector || 'media-gallery';
  const galItemSelector = gal.itemSelector || 'li';
  const galType = gal.type || 'generic';
  const thumbContainer = gal.thumbContainerSelector || null;
  const thumbItemSelector = gal.thumbItemSelector || null;

  // Title selectors
  const titleSel = selectors.title || {};
  const titleSelector = titleSel.selector || 'h1';
  const titleParentSelector = titleSel.parentSelector || null;

  // Price selectors
  const priceSel = selectors.price || {};
  const priceMainSelector = priceSel.mainSelector || 'span.price';

  // Description selector
  const descSel = selectors.description || {};
  const descSelector = descSel.selector || '.product-description';

  // Product container for reveal animation
  const containerSelector = selectors.productContainer || 'main';

  return `// mBoost Population Script - Auto-generated for ${shop}
// Platform: Shopify | Selectors: auto-discovered | Generated: ${new Date().toISOString().split('T')[0]}
(function() {
  'use strict';

  var SHOP = '${shop}';
  var TEMPLATE_ID = '${templateId}';
  var handle = null;

  // Discovered selectors (from Stage 4 selector-discovery)
  var SEL = {
    title: '${titleSelector}',
    titleParent: ${titleParentSelector ? `'${titleParentSelector}'` : 'null'},
    priceMain: '${priceMainSelector}',
    priceSale: ${priceSel.saleSelector ? `'${priceSel.saleSelector}'` : 'null'},
    priceCompare: ${priceSel.compareSelector ? `'${priceSel.compareSelector}'` : 'null'},
    description: ${descSelector ? `'${descSelector}'` : 'null'},
    galleryContainer: '${galContainer}',
    galleryItem: '${galItemSelector}',
    galleryType: '${galType}',
    thumbContainer: ${thumbContainer ? `'${thumbContainer}'` : 'null'},
    thumbItem: ${thumbItemSelector ? `'${thumbItemSelector}'` : 'null'},
    productContainer: '${containerSelector}',
    variantInput: 'input[name="id"]',
    recommendations: 'product-recommendations[data-url]'
  };

  // API base: relative on shop domain or localhost (proxy handles it), full URL elsewhere
  var isShopDomain = window.location.hostname === SHOP || window.location.hostname === 'www.' + SHOP;
  var isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  var API_BASE = (isShopDomain || isLocalhost) ? '' : 'https://' + SHOP;

  // Save native XHR before analytics scripts can wrap it
  var NativeXHR = window.__mboostXHR || XMLHttpRequest;

  // XHR-based JSON fetcher (immune to fetch() interception by analytics scripts)
  function getJSON(url, callback) {
    var xhr = new NativeXHR();
    xhr.open('GET', url, true);
    xhr.onreadystatechange = function() {
      if (xhr.readyState !== 4) return;
      if (xhr.status >= 200 && xhr.status < 300) {
        try { callback(null, JSON.parse(xhr.responseText)); }
        catch (e) { callback(e); }
      } else {
        callback(new Error('HTTP ' + xhr.status));
      }
    };
    xhr.onerror = function() { callback(new Error('Network error')); };
    xhr.send();
  }

  // Get product handle from URL query param or path
  function getHandle() {
    var params = new URLSearchParams(window.location.search);
    var handle = params.get('handle');
    if (handle) return handle;
    var match = window.location.pathname.match(/\\/products\\/([^\\/\\?]+)/);
    return match ? match[1] : null;
  }

  function formatPrice(price) {
    return '${currencySymbol}' + parseFloat(price).toFixed(2);
  }

  function normalizeUrl(src) {
    if (!src) return '';
    if (src.indexOf('//') === 0) return 'https:' + src;
    return src;
  }

  function generateSrcset(baseUrl, widths) {
    var sep = baseUrl.indexOf('?') > -1 ? '&' : '?';
    return widths.map(function(w) {
      return baseUrl + sep + 'width=' + w + ' ' + w + 'w';
    }).join(', ');
  }

  function updateImage(imgEl, src, alt, widths, makeVisible) {
    if (!imgEl) return;
    imgEl.removeAttribute('data-srcset');
    imgEl.removeAttribute('loading');
    imgEl.classList.remove('image-lazy-loading', 'loading-animation--breathing');
    var sep = src.indexOf('?') > -1 ? '&' : '?';
    imgEl.src = src + sep + 'width=' + Math.min(widths[widths.length - 1], 880);
    imgEl.srcset = generateSrcset(src, widths);
    if (alt) imgEl.alt = alt;
    imgEl.sizes = '(min-width: 1600px) 880px, (min-width: 750px) calc(100vw * 0.55), (min-width: 425px) 415px, 100vw';
    if (makeVisible) {
      imgEl.style.visibility = 'visible';
      imgEl.style.opacity = '1';
    }
  }

  // Find the first matching element scoped to the main product area.
  // Avoids matching elements in the drawer, recommendations, or sticky bar.
  function findInProduct(selector) {
    if (!selector) return null;
    // Try scoped search in main product container first
    var main = document.querySelector(SEL.productContainer);
    if (main) {
      var scoped = main.querySelector(selector);
      if (scoped && !scoped.closest('product-recommendations, .menu-drawer, header-drawer, [id*="related"], [id*="recently_viewed"]')) {
        return scoped;
      }
    }
    // Fallback: search all matches and return first non-drawer/non-rec one
    var all = document.querySelectorAll(selector);
    for (var i = 0; i < all.length; i++) {
      if (!all[i].closest('product-recommendations, .menu-drawer, header-drawer, .cart-drawer, [id*="related"], [id*="recently_viewed"], sticky-add-to-cart')) {
        return all[i];
      }
    }
    return null;
  }

  // Main render function
  function render(product, variant) {
    var images = product.images || [];
    var primaryImage = images[0] ? normalizeUrl(images[0].src) : '';
    console.log('[mBoost] Rendering:', product.title, '(' + images.length + ' images)');

    // Title — update all matching elements in the main product area
    var titleEl = findInProduct(SEL.title);
    if (titleEl) {
      titleEl.textContent = product.title;
      titleEl.style.visibility = 'visible';
    }
    // Also update parent if it has a different selector (e.g. parent div that wraps the title link)
    if (SEL.titleParent) {
      var parentEl = findInProduct(SEL.titleParent);
      if (parentEl && !parentEl.contains(titleEl)) {
        parentEl.textContent = product.title;
      }
    }
    // Update sticky ATC title if present
    var stickyTitle = document.querySelector('sticky-add-to-cart [class*="title"], .sticky-add-to-cart__title');
    if (stickyTitle) stickyTitle.textContent = product.title;

    // Prices
    var price = formatPrice(variant.price);
    var isOnSale = variant.compare_at_price && parseFloat(variant.compare_at_price) > parseFloat(variant.price);

    // Update all price elements in the main product area
    var mainPriceEl = findInProduct(SEL.priceMain);
    if (mainPriceEl) {
      mainPriceEl.textContent = isOnSale ? price : price;
      mainPriceEl.style.visibility = 'visible';
    }

    if (isOnSale) {
      var comparePrice = formatPrice(variant.compare_at_price);
      if (SEL.priceSale) {
        document.querySelectorAll(SEL.priceSale).forEach(function(el) {
          if (el.closest('product-recommendations') || el.closest('.menu-drawer')) return;
          el.textContent = price;
          el.style.visibility = 'visible';
        });
      }
      if (SEL.priceCompare) {
        document.querySelectorAll(SEL.priceCompare).forEach(function(el) {
          if (el.closest('product-recommendations') || el.closest('.menu-drawer')) return;
          el.textContent = comparePrice;
          el.style.visibility = 'visible';
          el.style.display = '';
        });
      }
    } else {
      if (SEL.priceCompare) {
        document.querySelectorAll(SEL.priceCompare).forEach(function(el) {
          if (el.closest('product-recommendations') || el.closest('.menu-drawer')) return;
          el.style.display = 'none';
        });
      }
    }

    // Update sticky ATC price if present
    var stickyPrice = document.querySelector('sticky-add-to-cart .price, .sticky-add-to-cart__price');
    if (stickyPrice) stickyPrice.textContent = price;

    // Description
    if (SEL.description) {
      var desc = findInProduct(SEL.description);
      if (desc) {
        desc.innerHTML = product.body_html || '';
        desc.style.visibility = 'visible';
      }
    }

    // Vendor
    document.querySelectorAll('.product-vendor, [data-product-vendor], [class*="product-vendor"]').forEach(function(el) {
      if (el.closest('product-recommendations') || el.closest('.menu-drawer')) return;
      el.textContent = product.vendor || '';
    });

    // Variant input
    var variantInput = document.querySelector(SEL.variantInput);
    if (variantInput) variantInput.value = variant.id;

    // Gallery images
    var gallery = document.querySelector(SEL.galleryContainer);
    if (gallery) {
      var items = gallery.querySelectorAll(SEL.galleryItem);
      // If no items found with the discovered selector, try fallback selectors
      if (items.length === 0) {
        items = gallery.querySelectorAll('li, .product-media-item, .product-media-container');
      }
      console.log('[mBoost] Gallery:', SEL.galleryType, '- found', items.length, 'items');

      images.forEach(function(img, i) {
        var src = normalizeUrl(img.src);
        if (items[i]) {
          var slideImg = items[i].querySelector('img');
          if (slideImg) {
            updateImage(slideImg, src, product.title, [415, 493, 648, 880, 990], true);
          }
          items[i].style.display = '';
        } else if (items[0]) {
          // Clone first item for additional images
          var newItem = items[0].cloneNode(true);
          var newImg = newItem.querySelector('img');
          if (newImg) {
            updateImage(newImg, src, product.title, [415, 493, 648, 880, 990], true);
          }
          var uniqueId = 'mboost-cloned-' + (i + 1);
          newItem.setAttribute('data-media-id', uniqueId);
          newItem.setAttribute('data-media-position', i + 1);
          newItem.id = 'Slide-' + TEMPLATE_ID + '-' + uniqueId;
          newItem.classList.remove('active');
          // Append to grid/list inside gallery, or to gallery itself
          var grid = gallery.querySelector('ul, .media-gallery__grid, .slider-items');
          (grid || gallery).appendChild(newItem);
        }
      });

      // Hide excess items
      var allItems = gallery.querySelectorAll(SEL.galleryItem);
      if (allItems.length === 0) allItems = gallery.querySelectorAll('li, .product-media-item, .product-media-container');
      for (var i = images.length; i < allItems.length; i++) {
        allItems[i].style.display = 'none';
      }
    }

    // Thumbnails (if they exist for this theme)
    if (SEL.thumbContainer) {
      var thumbList = document.querySelector(SEL.thumbContainer);
      if (thumbList) {
        var thumbs = thumbList.querySelectorAll(SEL.thumbItem || 'li');
        images.forEach(function(img, i) {
          var src = normalizeUrl(img.src);
          if (thumbs[i]) {
            var thumbImg = thumbs[i].querySelector('img');
            if (thumbImg) updateImage(thumbImg, src, product.title, [54, 104], true);
            thumbs[i].style.display = '';
          } else if (thumbs[0]) {
            var newThumb = thumbs[0].cloneNode(true);
            var newImg = newThumb.querySelector('img');
            if (newImg) updateImage(newImg, src, product.title, [54, 104], true);
            newThumb.setAttribute('data-media-position', i + 1);
            newThumb.classList.remove('active');
            thumbList.appendChild(newThumb);
          }
        });
        var allThumbs = thumbList.querySelectorAll(SEL.thumbItem || 'li');
        for (var i = images.length; i < allThumbs.length; i++) {
          allThumbs[i].style.display = 'none';
        }
      }
    }

    // Slider counter
    document.querySelectorAll('.slider-counter').forEach(function(counter) {
      var current = counter.querySelector('.current-page');
      var total = counter.querySelector('.total-page');
      if (current) current.textContent = '1';
      if (total) total.textContent = images.length;
      counter.style.visibility = 'visible';
    });

    // Page title
    ${titleCode}

    // Meta tags
    var ogTitle = document.querySelector('meta[property="og:title"]');
    if (ogTitle) ogTitle.content = product.title;

    var ogImage = document.querySelector('meta[property="og:image"]');
    if (ogImage && primaryImage) ogImage.content = primaryImage;

    var ogImageSecure = document.querySelector('meta[property="og:image:secure_url"]');
    if (ogImageSecure && primaryImage) ogImageSecure.content = primaryImage;

    var ogUrl = document.querySelector('meta[property="og:url"]');
    if (ogUrl) ogUrl.content = 'https://' + SHOP + '/products/' + handle;

    var description = product.body_html ? product.body_html.replace(/<[^>]+>/g, '').substring(0, 300) : '';
    var metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.content = description;

    var ogDesc = document.querySelector('meta[property="og:description"]');
    if (ogDesc) ogDesc.content = description;

    var twTitle = document.querySelector('meta[name="twitter:title"]');
    if (twTitle) twTitle.content = product.title;

    var twDesc = document.querySelector('meta[name="twitter:description"]');
    if (twDesc) twDesc.content = description;

    var canonical = document.querySelector('link[rel="canonical"]');
    if (canonical) canonical.href = 'https://' + SHOP + '/products/' + handle;

    // Trigger lazy loading for non-product images (related products, etc.)
    document.querySelectorAll('img[data-srcset]').forEach(function(img) {
      var dataSrcset = img.getAttribute('data-srcset');
      if (dataSrcset && dataSrcset.trim() && !img.srcset) {
        img.srcset = dataSrcset;
        var firstUrl = dataSrcset.split(',')[0].trim().split(' ')[0];
        if (firstUrl && (!img.src || img.src.includes('transparent.png'))) {
          img.src = firstUrl.replace(/^\\/\\//, 'https://');
        }
        img.classList.remove('image-lazy-loading', 'loading-animation--breathing');
        img.removeAttribute('loading');
      }
    });

    // Reveal product area
    var container = document.querySelector(SEL.productContainer);
    if (container) container.classList.add('pmb-ready');

    // Fix slider counter
    var totalImages = images.length;
    document.querySelectorAll('.slider-counter').forEach(function(counter) {
      var fixCounter = function() {
        var text = counter.textContent.trim();
        var match = text.match(/(\\d+)\\s*\\/\\s*(\\d+)/);
        if (match) {
          var current = parseInt(match[1]);
          var total = parseInt(match[2]);
          if (total !== totalImages || current > totalImages) {
            var fixedCurrent = ((current - 1) % totalImages) + 1;
            counter.textContent = fixedCurrent + ' / ' + totalImages;
          }
        }
      };
      var obs = new MutationObserver(fixCounter);
      obs.observe(counter, { childList: true, characterData: true, subtree: true });
    });

    console.log('[mBoost] Render complete -', images.length, 'images');
  }

  // Gallery variants (collage/sixpack grids)
  function populateGalleryVariants(images) {
    if (!images || !images.length) return;

    function sizedSrc(src, w) {
      var sep = src.indexOf('?') > -1 ? '&' : '?';
      return src + sep + 'width=' + w;
    }

    function makeImg(image, cls) {
      var img = document.createElement('img');
      img.src = sizedSrc(normalizeUrl(image.src), 600);
      img.alt = image.alt || '';
      img.width = 600;
      img.height = 600;
      img.loading = 'lazy';
      if (cls) img.className = cls;
      return img;
    }

    function pick(idx) { return images[idx % images.length]; }

    var collageGrid = document.querySelector('.pmb-collage-grid');
    if (collageGrid) {
      collageGrid.innerHTML = '';
      for (var i = 0; i < 3; i++) {
        var img = makeImg(pick(i));
        if (i === 0) { img.loading = 'eager'; img.fetchPriority = 'high'; }
        collageGrid.appendChild(img);
      }
    }

    var sixpackGrid = document.querySelector('.pmb-sixpack-grid');
    if (sixpackGrid) {
      sixpackGrid.innerHTML = '';
      var cls = ['pmb-sixpack-main', 'pmb-sixpack-img-2', 'pmb-sixpack-img-3', 'pmb-sixpack-img-4', 'pmb-sixpack-img-5', 'pmb-sixpack-img-6'];
      for (var j = 0; j < 6; j++) {
        var img = makeImg(pick(j), cls[j]);
        if (j === 0) { img.loading = 'eager'; img.fetchPriority = 'high'; }
        sixpackGrid.appendChild(img);
      }
    }
  }

  // Related products - update/rebuild the data-url with the new product ID
  // so the theme's own product-recommendations custom element re-fetches and re-renders
  function updateRelatedProducts(productId) {
    var recEls = document.querySelectorAll(SEL.recommendations);
    recEls.forEach(function(el) {
      var oldUrl = el.getAttribute('data-url') || '';
      var newUrl;

      if (oldUrl && oldUrl.includes('product_id=')) {
        // Update existing URL
        newUrl = oldUrl.replace(/product_id=\\d+/, 'product_id=' + productId);
      } else {
        // Rebuild URL from scratch (Stage 3 may have cleared it)
        var sectionId = el.getAttribute('data-section-id') || el.closest('[id^="shopify-section-"]')?.id?.replace('shopify-section-', '') || '';
        newUrl = '/recommendations/products?section_id=' + sectionId + '&product_id=' + productId + '&limit=4';
      }

      // Prepend shop domain if not on the shop's domain
      if (API_BASE && newUrl.indexOf('http') !== 0) {
        newUrl = API_BASE + newUrl;
      }
      el.setAttribute('data-url', newUrl);
      console.log('[mBoost] Updated recommendations data-url for product', productId);
      // Trigger the theme's fetch by calling the element's own load method if available
      if (typeof el.loadRecommendations === 'function') {
        el.loadRecommendations();
      } else if (typeof el.load === 'function') {
        el.load();
      } else {
        // Fallback: re-insert to trigger connectedCallback
        var parent = el.parentElement;
        var next = el.nextSibling;
        if (parent) {
          parent.removeChild(el);
          parent.insertBefore(el, next);
        }
      }
    });
  }

  // Initialize
  function init() {
    handle = getHandle();
    if (!handle) {
      console.log('[mBoost] No product handle - add ?handle=product-handle to URL');
      return;
    }

    console.log('[mBoost] Loading product:', handle);

    getJSON(API_BASE + '/products/' + handle + '.json', function(err, data) {
      if (err) {
        console.error('[mBoost] Failed to load product:', err.message);
        return;
      }
      var product = data.product;
      var variant = product.variants.find(function(v) { return v.available; }) || product.variants[0];
      render(product, variant);
      populateGalleryVariants(product.images);
      updateRelatedProducts(product.id);
      // Rewrite product links to stay on the current site using ?handle= format
      if (API_BASE) {
        document.querySelectorAll('a[href^="/products/"]').forEach(function(a) {
          var href = a.getAttribute('href');
          var match = href.match(/\\/products\\/([^\\/\\?]+)/);
          if (match) {
            a.href = window.location.pathname + '?handle=' + match[1];
          }
        });
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
`;
}

/**
 * Generate the link rewriter script (preserves campaign params on internal links)
 */
function generateLinkRewriterScript() {
  return `
// mBoost: Rewrite internal product/collection links to preserve campaign params
(function() {
  var qs = window.location.search;
  if (!qs) qs = '?mbc=pdp';

  function rewriteLinks(root) {
    var links = (root || document).querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      var href = a.getAttribute('href');
      if (!href || href.indexOf('#') === 0 || href.indexOf('mailto') === 0) continue;
      // Rewrite product links to use ?handle= so the template can pick them up
      var productMatch = href.match(/\/products\/([^\/\?#]+)/);
      if (productMatch) {
        var productHandle = productMatch[1];
        a.setAttribute('href', '?handle=' + productHandle + '&mbc=pdp');
        a.addEventListener('click', function(e) {
          // Let the browser navigate to the new URL with handle param
        });
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() { rewriteLinks(); });
  } else {
    rewriteLinks();
  }

  var observer = new MutationObserver(function(mutations) {
    for (var i = 0; i < mutations.length; i++) {
      var added = mutations[i].addedNodes;
      for (var j = 0; j < added.length; j++) {
        if (added[j].nodeType === 1) rewriteLinks(added[j]);
      }
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
`;
}

/**
 * Main execution
 */
async function main() {
  const { parseArgs, resolvePaths, ensureDir } = require('./resolve-paths');
  const { brand, type, legacyJobId } = parseArgs();

  let stage1Dir, stage2Dir, stage3Dir, stage4Dir, outputDir, manifestPath, jobDir;

  if (legacyJobId) {
    const baseDir = path.join(__dirname, '..', '..', 'templates', 'jobs');
    jobDir = path.join(baseDir, legacyJobId);
    if (!fs.existsSync(jobDir)) {
      console.error(`Error: Job directory not found: ${jobDir}`);
      process.exit(1);
    }
    stage1Dir = path.join(jobDir, 'render');
    stage2Dir = path.join(jobDir, 'diff');
    stage3Dir = path.join(jobDir, 'template');
    stage4Dir = path.join(jobDir, 'template');
    outputDir = path.join(jobDir, 'template');
    manifestPath = path.join(jobDir, 'manifest.json');
  } else {
    const paths = resolvePaths(brand, type);
    jobDir = paths.templateDir;
    stage1Dir = paths.stage1;
    stage2Dir = paths.stage2;
    stage3Dir = paths.stage3;
    stage4Dir = ensureDir(paths.stage4);
    outputDir = ensureDir(paths.output);
    manifestPath = paths.manifest;
  }

  console.log('═'.repeat(60));
  console.log('mBoost Template Extraction - Stage 4: Population Script');
  console.log('═'.repeat(60));
  console.log(`Brand: ${brand || 'legacy'} | Type: ${type || 'PDP'}`);
  console.log('═'.repeat(60));

  // Load manifest for site info from Stage 3
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  // Load dynamic fields for URLs
  const dynamicFieldsPath = path.join(stage2Dir, 'dynamic_fields.json');
  const dynamicFields = JSON.parse(fs.readFileSync(dynamicFieldsPath, 'utf8'));
  const urls = dynamicFields.urls || [];

  // Get shop domain
  const shop = manifest.shopDomain || (urls[0] ? new URL(urls[0]).hostname : 'unknown');
  const shopPublic = urls[0] ? new URL(urls[0]).hostname : shop;
  console.log(`\n[Shop] ${shopPublic} (Shopify: ${shop})`);

  // Load page 1 HTML for platform detection
  const page1Path = path.join(stage1Dir, 'page1', 'rendered_dom.html');
  const page1Html = fs.readFileSync(page1Path, 'utf8');

  // Detect platform
  const platform = detectPlatform(urls, page1Html);
  console.log(`[Platform] ${platform}`);

  if (platform !== 'shopify') {
    console.error(`Warning: Only Shopify is fully supported. Detected: ${platform}`);
  }

  // Get template details from manifest (set by Stage 3)
  const currency = extractCurrency(page1Html);
  const titleFormat = manifest.titleFormat || null;
  const siteName = manifest.siteName || '';

  // Discover selectors from the actual DOM
  console.log('\n[Stage 4] Discovering selectors from page 1 DOM...');
  const { discoverSelectors } = require('./selector-discovery');
  const selectors = discoverSelectors(page1Html, manifest, dynamicFields);

  console.log(`[Template ID] ${selectors.templateId || 'not found'}`);
  console.log(`[Currency] ${currency}`);
  console.log(`[Title] ${selectors.title.selector} (${selectors.title.method})`);
  console.log(`[Price] ${selectors.price.mainSelector} (${selectors.price.method})`);
  console.log(`[Description] ${selectors.description.selector || 'not found'} (${selectors.description.method})`);
  console.log(`[Gallery] ${selectors.gallery.containerSelector} → ${selectors.gallery.itemSelector} (${selectors.gallery.type})`);
  console.log(`[Thumbnails] ${selectors.gallery.thumbContainerSelector || 'none'}`);
  console.log(`[Container] ${selectors.productContainer}`);

  // Save discovered selectors for reference
  const selectorsPath = path.join(stage4Dir, 'discovered_selectors.json');
  fs.writeFileSync(selectorsPath, JSON.stringify(selectors, null, 2));
  console.log(`[Saved] discovered_selectors.json`);

  // Generate population script using discovered selectors
  console.log('\n[Stage 4] Generating population script...');
  const populationScript = generateShopifyPopulationScript(shopPublic, selectors, currency, titleFormat, siteName);
  const linkRewriterScript = generateLinkRewriterScript();

  // Save population script to stage4/
  const scriptPath = path.join(stage4Dir, 'populate.js');
  fs.writeFileSync(scriptPath, populationScript, 'utf8');
  console.log(`[Saved] populate.js (${(populationScript.length / 1024).toFixed(1)} KB)`);

  // Generate standalone template (template + scripts embedded)
  const templatePath = path.join(stage3Dir, 'template_v1.html');
  const standalonePath = path.join(outputDir, 'template_standalone.html');

  if (fs.existsSync(templatePath)) {
    let templateHtml = fs.readFileSync(templatePath, 'utf8');

    // Check if mboost.js already exists in the template (from live site)
    const hasMboostJs = templateHtml.includes('mboost.js');

    // Inject population script and link rewriter before </body>
    // Only add mboost.js if it's not already present
    const mboostTag = hasMboostJs ? '' : `
<!-- mBoost MasterTag -->
<script defer="defer" src="https://track.projmb.dev/p/mboost.js"></script>`;

    const injectedScripts = `
<script>
${populationScript}
</script>

<script>
${linkRewriterScript}
</script>
${mboostTag}
`;

    if (hasMboostJs) {
      console.log('[Info] mboost.js already present in template, skipping duplicate');
    }

    templateHtml = templateHtml.replace('</body>', injectedScripts + '\n</body>');
    fs.writeFileSync(standalonePath, templateHtml, 'utf8');
    console.log(`[Saved] template_standalone.html (${(templateHtml.length / 1024).toFixed(1)} KB)`);

    // Also copy populate.js to output/
    fs.copyFileSync(scriptPath, path.join(outputDir, 'populate.js'));
    console.log(`\n[Output] Final template → ${outputDir}/`);
  }

  // Update manifest
  manifest.stage4_complete = true;
  manifest.platform = platform;
  manifest.currency = currency;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  console.log('\n' + '═'.repeat(60));
  console.log('Stage 4 Complete');
  console.log('═'.repeat(60));
  console.log(`\nStandalone template: ${standalonePath}`);
  console.log(`\n[Test] Open in browser with ?handle=product-handle-here`);
}

main().catch(err => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
