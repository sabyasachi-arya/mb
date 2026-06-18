/**
 * Universal Selector Discovery for Shopify themes
 *
 * Analyzes the rendered DOM to find the actual CSS selectors for
 * title, price, description, gallery, etc. — regardless of theme.
 *
 * Used by Stage 4 to generate a populate script with the correct selectors.
 */

const { JSDOM } = require('jsdom');

/**
 * Discover all selectors needed for the populate script.
 * @param {string} renderedHtml - The page 1 rendered DOM HTML
 * @param {object} manifest - The manifest with product info
 * @param {object} dynamicFields - The dynamic_fields.json data
 * @returns {object} Map of content types to CSS selectors
 */
function discoverSelectors(renderedHtml, manifest, dynamicFields) {
  const doc = new JSDOM(renderedHtml, { pretendToBeVisual: false }).window.document;

  // Get known page 1 values from dynamic fields
  const page1Title = findPage1Title(dynamicFields, doc);
  const templateId = manifest.templateId || extractTemplateId(doc);

  const selectors = {
    templateId,
    title: discoverTitle(doc, page1Title),
    price: discoverPrice(doc),
    description: discoverDescription(doc),
    gallery: discoverGallery(doc, templateId),
    variantInput: 'input[name="id"]', // universal on Shopify
    recommendations: 'product-recommendations', // universal on Shopify (data-url may be empty after Stage 3 clearing)
    productContainer: discoverProductContainer(doc),
  };

  return selectors;
}

/**
 * Find the page 1 product title from dynamic fields or DOM
 */
function findPage1Title(dynamicFields, doc) {
  // Try og:title meta tag first (most reliable)
  const ogTitle = doc.querySelector('meta[property="og:title"]');
  if (ogTitle) {
    const content = ogTitle.getAttribute('content');
    if (content) return content.trim();
  }

  // Try document title, stripping site name
  const title = doc.querySelector('title');
  if (title) {
    const text = title.textContent.trim();
    // Remove common suffixes like " – SiteName" or " | SiteName"
    const cleaned = text.split(/\s*[–—|]\s*/)[0].trim();
    if (cleaned) return cleaned;
  }

  return null;
}

/**
 * Extract template ID from Shopify DOM
 */
function extractTemplateId(doc) {
  const els = doc.querySelectorAll('[id]');
  for (const el of els) {
    const match = el.id.match(/template--\d+__main/);
    if (match) return match[0];
  }
  return null;
}

/**
 * Check if an element is in the main product area (not in recommendations, drawer, sticky bar)
 */
function isInMainProductArea(el) {
  if (el.closest('product-recommendations, [id*="related"], [id*="recently_viewed"], [id*="featured_collection"]')) return false;
  if (el.closest('.menu-drawer, header-drawer, .cart-drawer, header')) return false;
  if (el.closest('sticky-add-to-cart, [class*="sticky-add-to-cart"]')) return false;
  return true;
}

/**
 * Discover the product title selector
 */
function discoverTitle(doc, knownTitle) {
  if (!knownTitle) return { selector: null, method: 'not-found' };

  const candidates = [];

  doc.querySelectorAll('*').forEach(el => {
    // Only leaf elements or elements with simple text content
    const text = el.textContent.trim();
    if (text !== knownTitle) return;
    if (el.children.length > 0 && el.querySelector('*').textContent.trim() === text) return; // text comes from child
    if (!isInMainProductArea(el)) return;

    const selector = buildSelector(el);
    const parentSelector = el.parentElement ? buildSelector(el.parentElement) : null;
    const isHeading = /^H[1-6]$/.test(el.tagName);

    candidates.push({
      selector,
      parentSelector,
      isHeading,
      tagName: el.tagName,
    });
  });

  // Prefer: heading > link with parent class > any
  candidates.sort((a, b) => {
    if (a.isHeading !== b.isHeading) return a.isHeading ? -1 : 1;
    return 0;
  });

  if (candidates.length === 0) {
    // Fallback: try common title selectors
    const fallbacks = [
      '.view-product-title', '.product-title', '.product__title', 'h1',
      '[class*="product-title"]', '[class*="product-name"]'
    ];
    for (const sel of fallbacks) {
      const el = doc.querySelector(sel);
      if (el && isInMainProductArea(el)) {
        return { selector: sel, method: 'fallback' };
      }
    }
    return { selector: null, method: 'not-found' };
  }

  // Use the parent selector if the title element itself has no useful class
  const best = candidates[0];
  return {
    selector: best.selector,
    parentSelector: best.parentSelector,
    method: 'discovered',
  };
}

/**
 * Discover the price selector (scoped to main product area)
 */
function discoverPrice(doc) {
  // Try common price container patterns
  const containerPatterns = [
    { sel: '.product-price', type: 'container' },
    { sel: '.price-container', type: 'container' },
    { sel: '[class*="product-price"]', type: 'container' },
  ];

  // Find price leaf elements in the main product area
  const priceElements = [];
  doc.querySelectorAll('*').forEach(el => {
    if (el.children.length > 0) return;
    const text = el.textContent.trim();
    if (!text.match(/^[£$€]\d+/)) return;
    if (!isInMainProductArea(el)) return;

    priceElements.push({
      selector: buildSelector(el),
      text,
      tagName: el.tagName,
      className: el.className ? el.className.toString().trim() : '',
    });
  });

  // The first price in the main product area is typically the main price
  const mainPrice = priceElements[0];

  // Check for sale/compare price patterns
  const hasSalePrice = doc.querySelector('.price-item--sale, .price--sale, [class*="sale-price"]');
  const hasComparePrice = doc.querySelector('.price-item--regular, .compare-at-price, [class*="compare"]');

  return {
    mainSelector: mainPrice ? mainPrice.selector : 'span.price',
    saleSelector: hasSalePrice ? buildSelector(hasSalePrice) : null,
    compareSelector: hasComparePrice ? buildSelector(hasComparePrice) : null,
    method: mainPrice ? 'discovered' : 'fallback',
  };
}

/**
 * Discover the description selector
 */
function discoverDescription(doc) {
  const patterns = [
    '.product-description .rte',
    '.product-description',
    '.product__description',
    'rte-formatter',
    '[class*="product-description"]',
    '.rte',
  ];

  for (const sel of patterns) {
    const el = doc.querySelector(sel);
    if (el && el.textContent.trim().length > 20 && isInMainProductArea(el)) {
      return { selector: sel, method: 'discovered' };
    }
  }

  return { selector: null, method: 'not-found' };
}

/**
 * Discover the gallery container and image item selectors
 */
function discoverGallery(doc, templateId) {
  // Try patterns in order of specificity
  const patterns = [
    {
      container: templateId ? `#Slider-Gallery-${templateId}` : null,
      itemSelector: '.product-media-item:not(.slider-slide--clone)',
      type: 'slider-gallery',
    },
    {
      container: 'media-gallery',
      itemSelector: '.product-media-container',
      fallbackItemSelector: 'li',
      type: 'media-gallery',
    },
    {
      container: 'slideshow-component',
      itemSelector: '.product-media-item',
      type: 'slideshow',
    },
    {
      container: '.product-gallery',
      itemSelector: '.product-gallery__item',
      type: 'product-gallery',
    },
    {
      container: '.product-images',
      itemSelector: '.product-image',
      type: 'product-images',
    },
  ];

  for (const p of patterns) {
    if (!p.container) continue;
    const el = doc.querySelector(p.container);
    if (!el) continue;

    // Find image items inside
    let items = el.querySelectorAll(p.itemSelector);
    if (items.length === 0 && p.fallbackItemSelector) {
      items = el.querySelectorAll(p.fallbackItemSelector);
    }

    // Find the actual image grid/list inside
    const grid = el.querySelector('ul, .media-gallery__grid, .slider-items, .slideshow__items');

    // Check for thumbnails
    const thumbContainer = templateId ? doc.getElementById(`Slider-Thumbnails-${templateId}`) : null;
    const thumbSelector = thumbContainer ? `#Slider-Thumbnails-${templateId}` : null;
    const thumbItemSelector = thumbContainer ? '.thumbnail-list-item' : null;

    // Find zoom dialog
    const zoomDialog = el.querySelector('zoom-dialog');

    return {
      containerSelector: p.container,
      itemSelector: items.length > 0 ? p.itemSelector : 'li',
      gridSelector: grid ? (grid.className ? `${grid.tagName.toLowerCase()}.${grid.className.toString().trim().split(/\s+/)[0]}` : grid.tagName.toLowerCase()) : null,
      type: p.type,
      imageCount: items.length || el.querySelectorAll('img').length,
      thumbContainerSelector: thumbSelector,
      thumbItemSelector,
      hasZoomDialog: !!zoomDialog,
      method: 'discovered',
    };
  }

  return { containerSelector: null, type: 'not-found', method: 'not-found' };
}

/**
 * Discover the main product container (for the reveal animation)
 */
function discoverProductContainer(doc) {
  const patterns = [
    '.product-container-main',
    '.product-section',
    'section[id*="__main"]',
    '.product',
    '[class*="product-template"]',
    'main',
  ];

  for (const sel of patterns) {
    const el = doc.querySelector(sel);
    if (el) return sel;
  }
  return 'main';
}

/**
 * Build a CSS selector for an element
 */
function buildSelector(el) {
  if (!el) return null;
  const tag = el.tagName.toLowerCase();

  // If element has an ID, use it
  if (el.id && !el.id.includes('--') && el.id.length < 40) {
    return '#' + el.id;
  }

  // Use first meaningful class
  if (el.className && el.className.toString().trim()) {
    const classes = el.className.toString().trim().split(/\s+/);
    // Filter out utility classes and pick the most specific
    const meaningful = classes.filter(c =>
      c.length > 2 &&
      !c.startsWith('spacing-') &&
      !c.startsWith('color-') &&
      !c.startsWith('section--')
    );
    if (meaningful.length > 0) {
      return tag + '.' + meaningful[0];
    }
    return tag + '.' + classes[0];
  }

  // Use parent class + tag
  const parent = el.parentElement;
  if (parent && parent.className && parent.className.toString().trim()) {
    const pClass = parent.className.toString().trim().split(/\s+/)[0];
    return '.' + pClass + ' > ' + tag;
  }

  return tag;
}

module.exports = { discoverSelectors };
