#!/usr/bin/env node
/**
 * Template Extractor - DOM Differ
 * Compares multiple rendered pages to identify dynamic content positions
 *
 * Usage: node diff-pages.js < rendered-pages.json
 * Input: JSON from render-pages.js
 * Output: Diff analysis with dynamic positions and JSON-LD mappings
 */

const { JSDOM } = require('jsdom');

// Elements to ignore in comparison (typically dynamic/random)
const IGNORE_SELECTORS = [
  'script',
  'style',
  'noscript',
  'iframe',
  'svg',
  '[data-timestamp]',
  '[data-random]',
  '.shopify-section-header-sticky',
  '#shopify-features',
  '#admin-bar-iframe'
];

// Attributes that often contain dynamic values
const DYNAMIC_ATTRIBUTES = ['src', 'href', 'data-src', 'srcset', 'content'];

function parseHTML(html) {
  const dom = new JSDOM(html);
  return dom.window.document;
}

function getElementPath(element) {
  const path = [];
  let current = element;

  while (current && current.nodeType === 1) {
    let selector = current.tagName.toLowerCase();

    if (current.id) {
      selector += `#${current.id}`;
    } else if (current.className && typeof current.className === 'string') {
      const classes = current.className.trim().split(/\s+/).filter(c => c && !c.match(/^(js-|is-|has-)/));
      if (classes.length > 0) {
        selector += `.${classes.slice(0, 2).join('.')}`;
      }
    }

    // Add index if there are siblings with same tag
    const siblings = current.parentElement ?
      Array.from(current.parentElement.children).filter(el => el.tagName === current.tagName) : [];
    if (siblings.length > 1) {
      const index = siblings.indexOf(current) + 1;
      selector += `:nth-of-type(${index})`;
    }

    path.unshift(selector);
    current = current.parentElement;
  }

  return path.join(' > ');
}

function extractTextNodes(document) {
  const textNodes = [];

  function walk(node, path = []) {
    // Skip ignored elements
    if (node.nodeType === 1) {
      for (const selector of IGNORE_SELECTORS) {
        if (node.matches && node.matches(selector)) {
          return;
        }
      }
    }

    if (node.nodeType === 3) { // Text node
      const text = node.textContent.trim();
      if (text && text.length > 0 && text.length < 1000) {
        textNodes.push({
          path: getElementPath(node.parentElement),
          text: text,
          parentTag: node.parentElement?.tagName?.toLowerCase()
        });
      }
    }

    if (node.nodeType === 1) { // Element node
      // Check dynamic attributes
      for (const attr of DYNAMIC_ATTRIBUTES) {
        if (node.hasAttribute(attr)) {
          const value = node.getAttribute(attr);
          if (value && value.length < 500) {
            textNodes.push({
              path: getElementPath(node),
              attribute: attr,
              text: value,
              parentTag: node.tagName.toLowerCase()
            });
          }
        }
      }
    }

    for (const child of node.childNodes) {
      walk(child, path);
    }
  }

  walk(document.body);
  return textNodes;
}

function findDynamicPositions(pages) {
  // Extract text nodes from all pages
  const pageTexts = pages.map(page => {
    const doc = parseHTML(page.html);
    return {
      url: page.url,
      textNodes: extractTextNodes(doc),
      jsonLd: page.jsonLd
    };
  });

  // Compare text nodes across pages
  const dynamicPositions = [];
  const staticPositions = [];

  // Build a map of path -> values across pages
  const pathMap = new Map();

  for (const page of pageTexts) {
    for (const node of page.textNodes) {
      const key = node.attribute ? `${node.path}@${node.attribute}` : node.path;
      if (!pathMap.has(key)) {
        pathMap.set(key, []);
      }
      pathMap.get(key).push({
        url: page.url,
        text: node.text,
        parentTag: node.parentTag,
        attribute: node.attribute
      });
    }
  }

  // Analyze each position
  for (const [path, values] of pathMap.entries()) {
    // Only consider positions present in all pages
    if (values.length < pages.length) {
      continue;
    }

    const uniqueValues = [...new Set(values.map(v => v.text))];

    if (uniqueValues.length > 1) {
      // This position has different values across pages = DYNAMIC
      dynamicPositions.push({
        path: path.replace(/@\w+$/, ''),
        attribute: values[0].attribute || null,
        parentTag: values[0].parentTag,
        values: values.map(v => ({ url: v.url, text: v.text })),
        suggestedPlaceholder: null // Will be filled by JSON-LD matching
      });
    } else {
      // Same value across all pages = STATIC
      staticPositions.push({
        path: path.replace(/@\w+$/, ''),
        attribute: values[0].attribute || null,
        text: uniqueValues[0]
      });
    }
  }

  return { dynamicPositions, staticPositions, pageTexts };
}

function matchJsonLdToPositions(dynamicPositions, jsonLdData) {
  // Flatten all JSON-LD data
  const jsonLdValues = new Map();

  function extractValues(obj, prefix = '') {
    if (!obj) return;

    if (typeof obj === 'string' || typeof obj === 'number') {
      jsonLdValues.set(String(obj), prefix);
      return;
    }

    if (Array.isArray(obj)) {
      obj.forEach((item, i) => extractValues(item, `${prefix}[${i}]`));
      return;
    }

    if (typeof obj === 'object') {
      for (const [key, value] of Object.entries(obj)) {
        extractValues(value, prefix ? `${prefix}.${key}` : key);
      }
    }
  }

  // Extract from all pages' JSON-LD
  for (const ld of jsonLdData) {
    if (Array.isArray(ld)) {
      ld.forEach(item => extractValues(item));
    } else {
      extractValues(ld);
    }
  }

  // Match dynamic positions to JSON-LD fields
  for (const position of dynamicPositions) {
    for (const { text } of position.values) {
      // Exact match
      if (jsonLdValues.has(text)) {
        position.suggestedPlaceholder = `{{${jsonLdValues.get(text)}}}`;
        position.jsonLdMatch = jsonLdValues.get(text);
        break;
      }

      // Partial match (for prices with currency symbols, etc.)
      for (const [value, path] of jsonLdValues.entries()) {
        if (text.includes(value) || value.includes(text)) {
          position.suggestedPlaceholder = `{{${path}}}`;
          position.jsonLdMatch = path;
          break;
        }
      }
    }

    // If no JSON-LD match, suggest based on common patterns
    if (!position.suggestedPlaceholder) {
      position.suggestedPlaceholder = suggestPlaceholder(position);
    }
  }

  return dynamicPositions;
}

function suggestPlaceholder(position) {
  const { path, parentTag, values } = position;
  const sampleValue = values[0]?.text || '';
  const pathLower = path.toLowerCase();

  // Pattern-based suggestions
  if (pathLower.includes('price') || sampleValue.match(/^\$?\d+[\d,]*\.?\d*$/)) {
    return '{{product.price}}';
  }
  if (pathLower.includes('title') || parentTag === 'h1') {
    return '{{product.title}}';
  }
  if (pathLower.includes('description') || parentTag === 'p' && sampleValue.length > 100) {
    return '{{product.description}}';
  }
  if (pathLower.includes('image') || position.attribute === 'src') {
    return '{{product.image}}';
  }
  if (pathLower.includes('sku') || pathLower.includes('variant')) {
    return '{{product.variant}}';
  }
  if (pathLower.includes('brand') || pathLower.includes('vendor')) {
    return '{{product.vendor}}';
  }

  return '{{DYNAMIC_CONTENT}}';
}

async function main() {
  // Read input from stdin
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

  if (!data.pages || !Array.isArray(data.pages)) {
    console.error(JSON.stringify({ error: 'No pages array in input' }));
    process.exit(1);
  }

  const successfulPages = data.pages.filter(p => p.success);
  if (successfulPages.length < 2) {
    console.error(JSON.stringify({ error: 'Need at least 2 successfully rendered pages' }));
    process.exit(1);
  }

  // Find dynamic positions
  const { dynamicPositions, staticPositions, pageTexts } = findDynamicPositions(successfulPages);

  // Match with JSON-LD
  const allJsonLd = successfulPages.flatMap(p => p.jsonLd || []);
  const enrichedPositions = matchJsonLdToPositions(dynamicPositions, allJsonLd);

  // Sort by path for readability
  enrichedPositions.sort((a, b) => a.path.localeCompare(b.path));

  console.log(JSON.stringify({
    success: true,
    summary: {
      pagesAnalyzed: successfulPages.length,
      dynamicPositions: enrichedPositions.length,
      staticPositions: staticPositions.length,
      jsonLdFound: allJsonLd.length > 0
    },
    dynamicPositions: enrichedPositions,
    jsonLd: allJsonLd[0] || null, // Include first page's JSON-LD for reference
    baseUrl: successfulPages[0].url,
    timestamp: new Date().toISOString()
  }, null, 2));
}

main().catch(err => {
  console.error(JSON.stringify({ error: err.message }));
  process.exit(1);
});
