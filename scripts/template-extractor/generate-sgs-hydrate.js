#!/usr/bin/env node
/**
 * Generate SGS Engineering-specific hydration script
 *
 * SGS Architecture:
 * - Product data in window.dataLayer (server-injected)
 * - Stock data from /product/product/getbuygrid?productId=X
 * - Reviews from Feefo API
 * - All main content (title, price, description, images) server-rendered
 */

function generateSGSHydrate() {
  return `
// ============================================================================
// mBoost Hydration Script - SGS Engineering
// ============================================================================

(function() {
  'use strict';

  console.log('[mBoost] Initializing SGS Engineering template hydration...');

  // -------------------------------------------------------------------------
  // Step 1: Extract Product Data from dataLayer
  // -------------------------------------------------------------------------

  function getProductFromDataLayer() {
    if (!window.dataLayer || !Array.isArray(window.dataLayer)) {
      console.error('[mBoost] dataLayer not found');
      return null;
    }

    // Find the ProductPage event
    const productEvent = window.dataLayer.find(item => item.event === 'ProductPage');
    if (!productEvent) {
      console.error('[mBoost] ProductPage event not found in dataLayer');
      return null;
    }

    console.log('[mBoost] Product data extracted from dataLayer:', {
      id: productEvent.product_Id,
      code: productEvent.product_code,
      name: productEvent.product_name,
      price: productEvent.product_value,
      category: productEvent.product_category
    });

    return productEvent;
  }

  // -------------------------------------------------------------------------
  // Step 2: Fetch Additional Data from SGS APIs
  // -------------------------------------------------------------------------

  async function fetchStockData(productId) {
    try {
      const response = await fetch(\`/product/product/getbuygrid?productId=\${productId}\`);
      if (!response.ok) throw new Error('Stock API failed');
      const data = await response.json();
      console.log('[mBoost] Stock data fetched:', data);
      return data;
    } catch (e) {
      console.warn('[mBoost] Could not fetch stock data:', e);
      return null;
    }
  }

  async function fetchProductsSold(productId) {
    try {
      const response = await fetch(\`/product/product/numbersoldajax?productID=\${productId}\`);
      if (!response.ok) throw new Error('Numbers sold API failed');
      const data = await response.text();
      console.log('[mBoost] Products sold:', data);
      return data;
    } catch (e) {
      console.warn('[mBoost] Could not fetch products sold:', e);
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // Step 3: Hydrate Template Placeholders
  // -------------------------------------------------------------------------

  function hydratePlaceholders(product, stockData) {
    let count = 0;

    // Helper: Replace all occurrences of a placeholder
    function replacePlaceholder(placeholder, value) {
      const elements = document.querySelectorAll('*');
      elements.forEach(el => {
        // Check text nodes
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
        let node;
        while (node = walker.nextNode()) {
          if (node.textContent.includes(placeholder)) {
            node.textContent = node.textContent.replaceAll(placeholder, value);
            count++;
          }
        }

        // Check attributes
        ['alt', 'title', 'placeholder', 'aria-label', 'content'].forEach(attr => {
          if (el.hasAttribute(attr) && el.getAttribute(attr).includes(placeholder)) {
            el.setAttribute(attr, el.getAttribute(attr).replaceAll(placeholder, value));
            count++;
          }
        });
      });
    }

    // Product title
    if (product.product_name) {
      replacePlaceholder('{{product.title}}', product.product_name);
      replacePlaceholder('{{Product.Title}}', product.product_name);
    }

    // Product price
    if (product.product_value) {
      const formattedPrice = \`£\${product.product_value.toFixed(2)}\`;
      replacePlaceholder('{{product.price}}', formattedPrice);
      replacePlaceholder('{{Product.Price}}', formattedPrice);
    }

    // Product code/SKU
    if (product.product_code) {
      replacePlaceholder('{{variant.sku}}', product.product_code);
      replacePlaceholder('{{product.sku}}', product.product_code);
    }

    // Product category
    if (product.product_category) {
      replacePlaceholder('{{product.category}}', product.product_category);
    }

    // Stock status
    if (stockData && stockData.stockVariations && stockData.stockVariations.length > 0) {
      const stock = stockData.stockVariations[0];
      if (stock.status) {
        replacePlaceholder('{{stock.status}}', stock.status);
      }
      if (stock.quantity) {
        replacePlaceholder('{{stock.quantity}}', stock.quantity.toString());
      }
    }

    // Generic dynamic content (if no specific placeholder matched)
    // This catches breadcrumbs, meta descriptions, etc.
    const dynamicPlaceholder = '{{dynamic_content}}';
    const elements = document.querySelectorAll(\`*:not(script):not(style)\`);
    elements.forEach(el => {
      if (el.textContent.includes(dynamicPlaceholder)) {
        // For breadcrumbs and navigation, use product name
        if (el.closest('nav') || el.closest('.breadcrumb') || el.closest('[role="navigation"]')) {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
          let node;
          while (node = walker.nextNode()) {
            if (node.textContent.includes(dynamicPlaceholder)) {
              node.textContent = node.textContent.replace(dynamicPlaceholder, product.product_name || '');
              count++;
            }
          }
        }
      }
    });

    console.log(\`[mBoost] Hydrated \${count} placeholders\`);
    return count;
  }

  // -------------------------------------------------------------------------
  // Step 4: Fix Critical Resource URLs
  // -------------------------------------------------------------------------

  function fixCriticalResources() {
    let fixed = 0;

    // Fix product-page.css URL
    const productPageCssLink = document.querySelector('link[href*="{{dynamic_content}}-page.css"]');
    if (productPageCssLink) {
      productPageCssLink.href = productPageCssLink.href.replace('{{dynamic_content}}', 'product');
      fixed++;
      console.log('[mBoost] Fixed product-page.css URL');
    }

    // Fix Feefo widget CSS URL
    const feefoLinks = document.querySelectorAll('link[href*="{{dynamic_content}}-stars-widget"]');
    feefoLinks.forEach(link => {
      link.href = link.href.replace(/\\{\\{dynamic_content\\}\\}/g, 'product');
      fixed++;
    });
    if (feefoLinks.length > 0) {
      console.log('[mBoost] Fixed Feefo widget CSS URLs');
    }

    // Fix any script src with placeholders
    const scripts = document.querySelectorAll('script[src*="{{"]');
    scripts.forEach(script => {
      script.src = script.src.replace(/\\{\\{dynamic_content\\}\\}/g, 'product');
      fixed++;
    });

    console.log(\`[mBoost] Fixed \${fixed} critical resource URLs\`);
    return fixed;
  }

  // -------------------------------------------------------------------------
  // Step 5: Clean Up Remaining Placeholders
  // -------------------------------------------------------------------------

  function cleanupRemainingPlaceholders() {
    let removed = 0;

    // Remove all remaining {{dynamic_content}} placeholders
    const elements = document.querySelectorAll('*:not(script):not(style)');
    elements.forEach(el => {
      // Clean text nodes
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
      let node;
      while (node = walker.nextNode()) {
        if (node.textContent.includes('{{')) {
          const before = node.textContent.length;
          node.textContent = node.textContent.replace(/\\{\\{[^}]*\\}\\}/g, '');
          if (node.textContent.length < before) removed++;
        }
      }

      // Clean attributes
      ['alt', 'title', 'placeholder', 'aria-label', 'content'].forEach(attr => {
        if (el.hasAttribute(attr) && el.getAttribute(attr).includes('{{')) {
          const before = el.getAttribute(attr);
          el.setAttribute(attr, before.replace(/\\{\\{[^}]*\\}\\}/g, ''));
          if (el.getAttribute(attr) !== before) removed++;
        }
      });
    });

    console.log(\`[mBoost] Cleaned up \${removed} remaining placeholders\`);
    return removed;
  }

  // -------------------------------------------------------------------------
  // Step 5: Mark Template as Ready
  // -------------------------------------------------------------------------

  function markReady() {
    document.body.classList.add('pmb-ready');
    console.log('[mBoost] Template hydration complete ✓');
  }

  // -------------------------------------------------------------------------
  // Main Execution
  // -------------------------------------------------------------------------

  async function init() {
    try {
      // CRITICAL: Fix resource URLs FIRST so CSS loads correctly
      fixCriticalResources();

      // Give browser a moment to load fixed CSS
      await new Promise(r => setTimeout(r, 100));

      // Get product from dataLayer
      const product = getProductFromDataLayer();
      if (!product) {
        console.error('[mBoost] Cannot hydrate without product data');
        return;
      }

      // Fetch additional data
      const stockData = await fetchStockData(product.product_Id);
      const soldCount = await fetchProductsSold(product.product_Id);

      // Hydrate placeholders
      const hydratedCount = hydratePlaceholders(product, stockData);

      // Clean up any remaining placeholders
      const cleanedCount = cleanupRemainingPlaceholders();

      // Mark as ready
      markReady();

      console.log(\`[mBoost] Successfully hydrated template for: \${product.product_name}\`);

    } catch (error) {
      console.error('[mBoost] Hydration failed:', error);
    }
  }

  // Run when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
`;
}

// Export for use in stage9-generate-hydrate.js
module.exports = { generateSGSHydrate };

// If run directly, output the script
if (require.main === module) {
  console.log(generateSGSHydrate());
}
