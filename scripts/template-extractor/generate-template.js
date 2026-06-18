#!/usr/bin/env node
/**
 * Template Extractor - Template Generator
 * Takes diff analysis and base HTML to generate template with placeholders
 *
 * Usage: node generate-template.js < diff-output.json
 * Input: JSON from diff-pages.js (with baseHtml added)
 * Output: HTML template with placeholders + fetch code
 */

const { JSDOM } = require('jsdom');

// Elements to strip from output (bloat removal)
const STRIP_SELECTORS = [
  // Analytics & tracking
  'script[src*="google-analytics"]',
  'script[src*="gtag"]',
  'script[src*="gtm"]',
  'script[src*="facebook"]',
  'script[src*="fbevents"]',
  'script[src*="hotjar"]',
  'script[src*="clarity"]',
  'script[src*="segment"]',
  'script[src*="mixpanel"]',
  'script[src*="amplitude"]',
  'script[src*="heap"]',
  'script[src*="fullstory"]',
  'script[src*="logrocket"]',

  // Chat widgets
  'script[src*="intercom"]',
  'script[src*="drift"]',
  'script[src*="crisp"]',
  'script[src*="zendesk"]',
  'script[src*="freshdesk"]',
  'script[src*="tawk"]',
  'script[src*="livechat"]',
  '#intercom-container',
  '#drift-widget',
  '.crisp-client',

  // Shopify specific bloat
  '#shopify-features',
  '#admin-bar-iframe',
  'script[src*="shopify-features"]',
  '[id^="shopify-installments"]',

  // Social widgets
  'script[src*="twitter"]',
  'script[src*="instagram"]',
  'script[src*="pinterest"]',

  // Cookie consent
  '[class*="cookie"]',
  '[id*="cookie"]',
  '[class*="consent"]',
  '[id*="consent"]',
  '#onetrust',
  '.onetrust',

  // Other common bloat
  'noscript',
  'iframe:not([src*="youtube"]):not([src*="vimeo"])',
  '[data-nosnippet]',
];

// Attributes to clean
const CLEAN_ATTRIBUTES = [
  'data-shopify',
  'data-track',
  'data-analytics',
  'data-gtm',
  'onclick',
  'onload',
  'onerror',
];

function cleanHTML(html, dynamicPositions) {
  const dom = new JSDOM(html);
  const document = dom.window.document;

  // Remove bloat elements
  for (const selector of STRIP_SELECTORS) {
    try {
      const elements = document.querySelectorAll(selector);
      elements.forEach(el => el.remove());
    } catch (e) {
      // Selector might be invalid, skip
    }
  }

  // Remove inline scripts that aren't essential
  const scripts = document.querySelectorAll('script:not([src])');
  scripts.forEach(script => {
    const content = script.textContent || '';
    // Keep JSON-LD and critical config
    if (!content.includes('application/ld+json') &&
        !content.includes('Shopify.theme') &&
        !content.includes('window.product')) {
      // Check if it's tracking/analytics related
      if (content.includes('gtag') ||
          content.includes('fbq') ||
          content.includes('analytics') ||
          content.includes('track') ||
          content.includes('pixel')) {
        script.remove();
      }
    }
  });

  // Clean tracking attributes
  const allElements = document.querySelectorAll('*');
  allElements.forEach(el => {
    for (const attr of CLEAN_ATTRIBUTES) {
      el.removeAttribute(attr);
    }
    // Remove data-* attributes that look like tracking
    for (const attr of el.getAttributeNames()) {
      if (attr.startsWith('data-') &&
          (attr.includes('track') || attr.includes('analytics') || attr.includes('gtm'))) {
        el.removeAttribute(attr);
      }
    }
  });

  // Now replace dynamic content with placeholders
  for (const position of dynamicPositions) {
    try {
      // Parse the path to find elements
      const element = findElementByPath(document, position.path);
      if (element) {
        if (position.attribute) {
          // Replace attribute value
          element.setAttribute(position.attribute, position.suggestedPlaceholder);
        } else {
          // Replace text content
          replaceTextContent(element, position.values[0].text, position.suggestedPlaceholder);
        }
      }
    } catch (e) {
      // Continue with other positions
    }
  }

  return dom.serialize();
}

function findElementByPath(document, path) {
  // Try direct CSS selector first
  try {
    const element = document.querySelector(path);
    if (element) return element;
  } catch (e) {}

  // Fall back to walking the path
  const parts = path.split(' > ');
  let current = document.body;

  for (const part of parts) {
    if (!current) break;

    // Parse the selector part
    const match = part.match(/^(\w+)(?:#([\w-]+))?(?:\.([\w.-]+))?(?::nth-of-type\((\d+)\))?$/);
    if (!match) continue;

    const [, tag, id, classes, nth] = match;

    const children = Array.from(current.children).filter(el =>
      el.tagName.toLowerCase() === tag.toLowerCase()
    );

    if (id) {
      current = children.find(el => el.id === id);
    } else if (nth) {
      current = children[parseInt(nth) - 1];
    } else if (classes) {
      const classArr = classes.split('.');
      current = children.find(el =>
        classArr.every(c => el.classList.contains(c))
      );
    } else {
      current = children[0];
    }
  }

  return current;
}

function replaceTextContent(element, oldText, placeholder) {
  // Walk text nodes to find and replace
  const walker = element.ownerDocument.createTreeWalker(
    element,
    4, // NodeFilter.SHOW_TEXT
    null,
    false
  );

  let node;
  while (node = walker.nextNode()) {
    if (node.textContent.includes(oldText)) {
      node.textContent = node.textContent.replace(oldText, placeholder);
      return true;
    }
  }

  // If exact match not found, replace entire text content
  if (element.childNodes.length === 1 && element.childNodes[0].nodeType === 3) {
    element.textContent = placeholder;
    return true;
  }

  return false;
}

function generateFetchCode(dynamicPositions, jsonLd) {
  // Detect platform from JSON-LD
  let platform = 'generic';
  if (jsonLd) {
    const jsonStr = JSON.stringify(jsonLd);
    if (jsonStr.includes('shopify') || jsonStr.includes('Shopify')) {
      platform = 'shopify';
    }
  }

  const placeholders = [...new Set(dynamicPositions.map(p => p.suggestedPlaceholder))];

  if (platform === 'shopify') {
    return generateShopifyFetchCode(placeholders);
  }

  return generateGenericFetchCode(placeholders);
}

function generateShopifyFetchCode(placeholders) {
  return `
// mBoost Template Data Fetcher - Shopify
(function() {
  // Extract product handle from URL
  const handle = window.location.pathname.split('/products/')[1]?.split(/[?#]/)[0];
  if (!handle) {
    console.error('[mBoost] No product handle found in URL');
    return;
  }

  // Fetch product data from Storefront API
  async function fetchProductData(handle) {
    // Option 1: Use existing window.product if available
    if (window.product && window.product.handle === handle) {
      return window.product;
    }

    // Option 2: Fetch from product.json endpoint
    try {
      const response = await fetch(\`/products/\${handle}.json\`);
      const data = await response.json();
      return data.product;
    } catch (e) {
      console.error('[mBoost] Failed to fetch product:', e);
      return null;
    }
  }

  // Replace placeholders with actual data
  function replacePlaceholders(product) {
    if (!product) return;

    const replacements = {
      '{{product.title}}': product.title,
      '{{product.price}}': formatPrice(product.variants[0]?.price),
      '{{product.description}}': product.body_html || product.description,
      '{{product.image}}': product.images[0]?.src || product.featured_image,
      '{{product.vendor}}': product.vendor,
      '{{product.variant}}': product.variants[0]?.title,
      '{{product.sku}}': product.variants[0]?.sku,
    };

    document.querySelectorAll('*').forEach(el => {
      // Replace text content
      for (const [placeholder, value] of Object.entries(replacements)) {
        if (el.textContent.includes(placeholder)) {
          el.textContent = el.textContent.replace(placeholder, value || '');
        }
      }
      // Replace attributes
      ['src', 'href', 'data-src', 'srcset'].forEach(attr => {
        const val = el.getAttribute(attr);
        if (val) {
          for (const [placeholder, value] of Object.entries(replacements)) {
            if (val.includes(placeholder)) {
              el.setAttribute(attr, val.replace(placeholder, value || ''));
            }
          }
        }
      });
    });
  }

  function formatPrice(price) {
    if (!price) return '';
    const num = parseFloat(price) / 100;
    return '$' + num.toFixed(2);
  }

  // Execute
  fetchProductData(handle).then(replacePlaceholders);
})();
`;
}

function generateGenericFetchCode(placeholders) {
  return `
// mBoost Template Data Fetcher - Generic
(function() {
  // TODO: Configure your data source
  const dataEndpoint = '/api/product'; // Update this

  // Extract identifier from URL
  const pathParts = window.location.pathname.split('/');
  const identifier = pathParts[pathParts.length - 1]?.split(/[?#]/)[0];

  async function fetchData(id) {
    try {
      const response = await fetch(\`\${dataEndpoint}/\${id}\`);
      return await response.json();
    } catch (e) {
      console.error('[mBoost] Failed to fetch data:', e);
      return null;
    }
  }

  function replacePlaceholders(data) {
    if (!data) return;

    // Map your data fields to placeholders
    const replacements = {
      '{{product.title}}': data.title || data.name,
      '{{product.price}}': data.price,
      '{{product.description}}': data.description,
      '{{product.image}}': data.image || data.imageUrl,
      '{{DYNAMIC_CONTENT}}': '', // Update as needed
    };

    document.querySelectorAll('*').forEach(el => {
      for (const [placeholder, value] of Object.entries(replacements)) {
        if (el.textContent.includes(placeholder)) {
          el.textContent = el.textContent.replace(placeholder, value || '');
        }
      }
      ['src', 'href', 'data-src'].forEach(attr => {
        const val = el.getAttribute(attr);
        if (val) {
          for (const [placeholder, value] of Object.entries(replacements)) {
            if (val.includes(placeholder)) {
              el.setAttribute(attr, val.replace(placeholder, value || ''));
            }
          }
        }
      });
    });
  }

  fetchData(identifier).then(replacePlaceholders);
})();
`;
}

async function main() {
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
  }

  let data;
  try {
    data = JSON.parse(input);
  } catch (e) {
    console.error(JSON.stringify({ error: 'Invalid JSON input' }));
    process.exit(1);
  }

  if (!data.dynamicPositions || !data.baseHtml) {
    console.error(JSON.stringify({ error: 'Missing dynamicPositions or baseHtml' }));
    process.exit(1);
  }

  // Clean HTML and insert placeholders
  const templateHtml = cleanHTML(data.baseHtml, data.dynamicPositions);

  // Generate fetch code
  const fetchCode = generateFetchCode(data.dynamicPositions, data.jsonLd);

  // Output
  console.log(JSON.stringify({
    success: true,
    template: templateHtml,
    fetchCode: fetchCode,
    placeholders: [...new Set(data.dynamicPositions.map(p => p.suggestedPlaceholder))],
    summary: {
      dynamicPositionsReplaced: data.dynamicPositions.length,
      platform: data.jsonLd && JSON.stringify(data.jsonLd).includes('shopify') ? 'shopify' : 'generic'
    },
    timestamp: new Date().toISOString()
  }, null, 2));
}

main().catch(err => {
  console.error(JSON.stringify({ error: err.message }));
  process.exit(1);
});
