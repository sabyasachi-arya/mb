/**
 * Network Content Drivers Analysis
 *
 * Generates comprehensive mapping of network actions → driven content
 *
 * Outputs:
 * - network_content_drivers.json (structured data)
 * - network_content_drivers.md (human-readable report)
 *
 * Usage:
 *   const { analyzeNetworkContentDrivers, generateMarkdownReport } = require('./network-content-drivers');
 *   const analysis = analyzeNetworkContentDrivers({ networkLog, apiPayloads, renderedDom, contentMap });
 *   const markdown = generateMarkdownReport(analysis);
 */

const { JSDOM } = require('jsdom');

/**
 * Extract file ID from CDN/image URLs
 */
function extractFileId(url) {
  // Shopify CDN pattern
  const shopifyMatch = url.match(/cdn\/shop\/(?:files|products)\/([^?]+)/);
  if (shopifyMatch) {
    const fileId = shopifyMatch[1].replace(/[-_]\d+x\d*|[-_]?\d*x\d+/g, ''); // Remove size suffix
    return fileId.split('.')[0]; // Remove extension
  }

  // Generic file path extraction
  const pathMatch = url.match(/\/([^/]+)\.(jpg|jpeg|png|gif|webp|svg)/i);
  if (pathMatch) {
    return pathMatch[1];
  }

  return null;
}

/**
 * Classify request type based on URL, content type, and payload
 */
function classifyRequest(request, hasPayload = false, hasProductData = false) {
  const url = request.url || '';
  const contentType = request.contentType || '';
  const resourceType = request.resourceType || '';

  // Analytics/tracking
  if (url.includes('analytics') || url.includes('/track') || url.includes('beacon') ||
      url.includes('telemetry') || url.includes('segment.')) {
    return 'analytics_api';
  }

  // Product APIs
  if (hasProductData || url.includes('/products/') || url.includes('product.json')) {
    return 'product_api';
  }

  // GraphQL endpoints
  if (url.includes('graphql') || url.includes('/gql')) {
    return hasProductData ? 'product_api' : 'configuration_api';
  }

  // API/JSON endpoints
  if (contentType.includes('application/json') || url.endsWith('.json')) {
    return 'configuration_api';
  }

  // Static assets
  if (resourceType === 'image' || /\.(jpg|jpeg|png|gif|webp|svg)$/i.test(url)) {
    return 'static_asset';
  }
  if (resourceType === 'stylesheet' || url.endsWith('.css')) {
    return 'static_asset';
  }
  if (resourceType === 'script' || url.endsWith('.js')) {
    return 'static_asset';
  }
  if (resourceType === 'font' || /\.(woff|woff2|ttf|otf)$/i.test(url)) {
    return 'static_asset';
  }

  // HTML fragments
  if (contentType.includes('text/html')) {
    return 'html_fragment';
  }

  return 'other';
}

/**
 * Find DOM element containing text and generate CSS selector
 * @param {string} value - Text to search for
 * @param {Document} document - JSDOM document object (reused across calls)
 * @param {string} domString - HTML string (for fallback simple search)
 */
function findContentWithSelector(value, document, domString) {
  try {
    // Simple regex search first (fast, low memory)
    if (!domString.includes(value)) {
      return [];
    }

    const locations = [];

    // Only do JSDOM traversal for first 3 matches to save memory
    const walker = document.createTreeWalker(
      document.body,
      4, // NodeFilter.SHOW_TEXT
      null
    );

    let node;
    const foundElements = new Set();
    let matchCount = 0;
    const maxMatches = 3; // Limit to save memory

    while (node = walker.nextNode() && matchCount < maxMatches) {
      if (node.textContent && node.textContent.includes(value)) {
        const element = node.parentElement;
        if (element && !foundElements.has(element)) {
          foundElements.add(element);
          matchCount++;

          const selector = generateSelector(element);
          locations.push({
            selector,
            match: 'exact',
            confidence: 'high',
            count: 1
          });
        }
      }
    }

    return locations;
  } catch (e) {
    // JSDOM parsing failed, fallback to simple check
    return [];
  }
}

/**
 * Generate CSS selector for an element
 */
function generateSelector(element) {
  if (!element || !element.tagName) return 'unknown';

  const tag = element.tagName.toLowerCase();
  const id = element.id ? `#${element.id}` : '';

  // Get first 3 classes (if they exist)
  let classes = '';
  if (element.className && typeof element.className === 'string') {
    const classList = element.className.split(/\s+/).filter(c => c.length > 0).slice(0, 3);
    if (classList.length > 0) {
      classes = '.' + classList.join('.');
    }
  }

  // If we have id or classes, use them
  if (id || classes) {
    return `${tag}${id}${classes}`;
  }

  // Fallback: tag with nth-child
  return tag;
}

/**
 * Find image elements containing file ID and generate selector
 * @param {string} fileId - Image file ID to search for
 * @param {Document} document - JSDOM document object (reused across calls)
 * @param {string} domString - HTML string (for fallback simple search)
 */
function findImageWithSelector(fileId, document, domString) {
  try {
    // Simple check first (fast, low memory)
    if (!domString.includes(fileId)) {
      return [];
    }

    const locations = [];
    const images = document.querySelectorAll('img, source, [style*="background"]');

    let matchCount = 0;
    const maxMatches = 3; // Limit to save memory

    for (let i = 0; i < images.length && matchCount < maxMatches; i++) {
      const img = images[i];
      const src = img.getAttribute('src') || img.getAttribute('srcset') || img.getAttribute('style') || '';
      if (src.includes(fileId)) {
        const selector = generateSelector(img);
        locations.push({
          selector,
          match: 'image_file_id',
          pattern: fileId,
          confidence: 'medium'
        });
        matchCount++;
      }
    }

    return locations;
  } catch (e) {
    return [];
  }
}

/**
 * Main analysis function
 *
 * @param {Object} options
 * @param {Array} options.networkLog - All network requests/responses
 * @param {Array} options.apiPayloads - JSON API responses
 * @param {String} options.renderedDom - Final page HTML
 * @param {Object} options.contentMap - Existing content map (optional, for cross-reference)
 * @returns {Object} Network content drivers analysis
 */
function analyzeNetworkContentDrivers({ networkLog, apiPayloads, renderedDom, contentMap }) {
  const analysis = {
    summary: {
      totalRequests: 0,
      jsonResponses: 0,
      htmlFragments: 0,
      imagesLoaded: 0,
      driverEndpointsIdentified: 0
    },
    contentDrivers: [],
    patterns: {
      graphql: [],
      rest: [],
      cdn: []
    },
    contentBySource: {},
    unmappedRequests: []
  };

  // Create a single JSDOM instance to reuse (memory optimization)
  let document = null;
  try {
    const { window } = new JSDOM(renderedDom);
    document = window.document;
  } catch (e) {
    console.error('  [Warning] JSDOM parsing failed, selector detection disabled');
    // Continue without selector detection
  }

  // Helper: Import extraction/classification from stage1 logic
  const extractJsonStrings = (obj, path = '', results = []) => {
    if (obj === null || obj === undefined) return results;

    if (typeof obj === 'string' && obj.trim().length >= 2) {
      const trimmed = obj.trim();
      results.push({
        path,
        value: trimmed,
        type: classifyContentType(trimmed, path)
      });
    } else if (Array.isArray(obj)) {
      obj.forEach((item, index) => {
        extractJsonStrings(item, `${path}[${index}]`, results);
      });
    } else if (typeof obj === 'object') {
      for (const key of Object.keys(obj)) {
        extractJsonStrings(obj[key], path ? `${path}.${key}` : key, results);
      }
    } else if (typeof obj === 'number' && !isNaN(obj)) {
      results.push({
        path,
        value: String(obj),
        type: 'number'
      });
    }

    return results;
  };

  const classifyContentType = (value, path) => {
    const lowerPath = path.toLowerCase();

    if (value.startsWith('http') || value.startsWith('//') || value.includes('cdn.shopify.com')) {
      if (/\.(jpg|jpeg|png|gif|webp|svg)/i.test(value)) return 'image_url';
      if (/\.(js|css)/i.test(value)) return 'asset_url';
      return 'url';
    }

    if (lowerPath.includes('image') || lowerPath.includes('media') || lowerPath.includes('src')) {
      return 'image_url';
    }

    if (lowerPath.includes('title') || lowerPath.includes('name')) return 'title';
    if (lowerPath.includes('price')) return 'price';
    if (lowerPath.includes('description') || lowerPath.includes('body')) return 'description';
    if (lowerPath.includes('sku') || lowerPath.includes('barcode')) return 'sku';
    if (lowerPath.includes('variant')) return 'variant';
    if (lowerPath.includes('handle')) return 'handle';
    if (lowerPath.includes('vendor') || lowerPath.includes('brand')) return 'vendor';
    if (lowerPath.includes('tag')) return 'tag';
    if (lowerPath.includes('option')) return 'option';
    if (/<[^>]+>/.test(value)) return 'html';

    return 'text';
  };

  // Step 1: Build request → response map
  const requestResponseMap = new Map();
  const responses = networkLog.filter(e => e.type === 'response');

  responses.forEach(resp => {
    const key = resp.url;
    if (!requestResponseMap.has(key)) {
      requestResponseMap.set(key, resp);
    }
  });

  // Step 2: Analyze each API payload (JSON responses)
  const payloadMap = new Map();
  apiPayloads.forEach(payload => {
    payloadMap.set(payload.url, payload);
  });

  analysis.summary.jsonResponses = apiPayloads.length;

  apiPayloads.forEach(payload => {
    const resp = requestResponseMap.get(payload.url);
    if (!resp) return;

    // Parse JSON body
    let jsonBody = {};
    try {
      jsonBody = JSON.parse(payload.body);
    } catch (e) {
      // Invalid JSON, skip
      return;
    }

    // Extract all content from JSON
    const extractedContent = extractJsonStrings(jsonBody);

    // Limit processing to first 100 items to reduce memory usage
    const itemsToProcess = extractedContent.slice(0, 100);

    // Correlate with DOM
    const drivenContent = [];
    let foundInDomCount = 0;

    itemsToProcess.forEach(item => {
      if (item.value.length < 3) return; // Skip very short values

      let domLocations = [];

      if (item.type === 'image_url') {
        // Extract file ID and search for it in DOM
        const fileId = extractFileId(item.value);
        if (fileId && document) {
          const imageLocations = findImageWithSelector(fileId, document, renderedDom);
          if (imageLocations.length > 0) {
            domLocations = imageLocations;
            foundInDomCount++;
          }
        }
      } else {
        // Text content - search with selector
        if (document) {
          const textLocations = findContentWithSelector(item.value, document, renderedDom);
          if (textLocations.length > 0) {
            domLocations = textLocations;
            foundInDomCount++;
          }
        }

        // Fallback: simple check without selector (works even if document is null)
        if (domLocations.length === 0 && renderedDom.includes(item.value)) {
          domLocations = [{
            match: 'exact',
            selector: 'unknown',
            confidence: 'low',
            count: 1
          }];
          foundInDomCount++;
        }
      }

      if (domLocations.length > 0) {
        drivenContent.push({
          type: item.type,
          value: item.value.length > 100 ? item.value.substring(0, 100) + '...' : item.value,
          apiPath: item.path,
          domLocations
        });
      }
    });

    // Build content type summary
    const contentTypes = extractedContent.map(i => i.type);
    const uniqueContentTypes = [...new Set(contentTypes)];

    // Classify this endpoint
    const classification = classifyRequest(
      { url: payload.url, contentType: payload.contentType },
      true,
      payload.hasProductData
    );

    // Build driver entry
    const driver = {
      action: {
        method: payload.method || 'GET',
        url: payload.url,
        resourceType: 'xhr',
        contentType: payload.contentType,
        status: payload.status,
        timing: {
          duration: resp.timestamp ? Date.now() - resp.timestamp : 0
        }
      },
      payloadSummary: {
        bodySize: payload.bodyLength,
        jsonPaths: [...new Set(extractedContent.map(i => i.path.split('[')[0].split('.').slice(0, 2).join('.')))].slice(0, 10),
        contentTypes: uniqueContentTypes,
        hasProductData: payload.hasProductData || false
      },
      drivenContent,
      contentCount: {
        totalExtracted: extractedContent.length,
        foundInDom: foundInDomCount,
        notFoundInDom: extractedContent.length - foundInDomCount
      },
      classification
    };

    analysis.contentDrivers.push(driver);
    analysis.summary.driverEndpointsIdentified++;

    // Track content by source
    if (!analysis.contentBySource[classification]) {
      analysis.contentBySource[classification] = {
        count: 0,
        types: new Set()
      };
    }
    analysis.contentBySource[classification].count += foundInDomCount;
    uniqueContentTypes.forEach(t => analysis.contentBySource[classification].types.add(t));

    // Track patterns
    if (payload.url.includes('graphql') || payload.url.includes('/gql')) {
      analysis.patterns.graphql.push({
        endpoint: payload.url,
        drivenContentTypes: uniqueContentTypes
      });
    } else if (payload.url.endsWith('.json')) {
      analysis.patterns.rest.push({
        endpoint: payload.url,
        method: payload.method || 'GET',
        drivenContentTypes: uniqueContentTypes
      });
    }
  });

  // Step 3: Analyze static assets (images, CSS, JS)
  const staticAssets = responses.filter(resp => {
    const classification = classifyRequest(resp);
    return classification === 'static_asset';
  });

  analysis.summary.imagesLoaded = staticAssets.filter(a =>
    a.resourceType === 'image' || /\.(jpg|jpeg|png|gif|webp|svg)$/i.test(a.url)
  ).length;

  // Group CDN patterns
  const cdnPatterns = new Map();
  staticAssets.forEach(asset => {
    const url = asset.url || '';
    const cdnMatch = url.match(/(https?:\/\/[^/]+\/[^/]+\/[^/]+)/);
    if (cdnMatch) {
      const pattern = cdnMatch[1] + '/**';
      if (!cdnPatterns.has(pattern)) {
        cdnPatterns.set(pattern, {
          pattern,
          resourceTypes: new Set(),
          count: 0
        });
      }
      cdnPatterns.get(pattern).resourceTypes.add(asset.resourceType || 'unknown');
      cdnPatterns.get(pattern).count++;
    }
  });

  analysis.patterns.cdn = Array.from(cdnPatterns.values()).map(p => ({
    pattern: p.pattern,
    resourceTypes: Array.from(p.resourceTypes),
    count: p.count
  }));

  // Step 4: Identify unmapped requests (loaded but drove no content)
  const mappedUrls = new Set(analysis.contentDrivers.map(d => d.action.url));
  const unmapped = responses.filter(resp => {
    return !mappedUrls.has(resp.url) &&
           classifyRequest(resp) === 'analytics_api';
  });

  analysis.unmappedRequests = unmapped.slice(0, 10).map(req => ({
    url: req.url,
    reason: 'No visible content driven (analytics beacon)'
  }));

  // Convert Sets to Arrays for JSON serialization
  Object.keys(analysis.contentBySource).forEach(key => {
    analysis.contentBySource[key].types = Array.from(analysis.contentBySource[key].types);
  });

  analysis.summary.totalRequests = networkLog.filter(e => e.type === 'request').length;

  return analysis;
}

/**
 * Generate human-readable Markdown report
 *
 * @param {Object} analysis - Output from analyzeNetworkContentDrivers()
 * @returns {String} Markdown formatted report
 */
function generateMarkdownReport(analysis) {
  let md = '# Network Content Drivers Report\n\n';

  md += '## Summary\n\n';
  md += `- **Total Requests**: ${analysis.summary.totalRequests}\n`;
  md += `- **JSON API Responses**: ${analysis.summary.jsonResponses}\n`;
  md += `- **Images Loaded**: ${analysis.summary.imagesLoaded}\n`;
  md += `- **Driver Endpoints Identified**: ${analysis.summary.driverEndpointsIdentified}\n\n`;

  md += '---\n\n';
  md += '## Content Drivers\n\n';
  md += 'Each section below shows a network action and the user-facing content it drives.\n\n';

  analysis.contentDrivers.forEach((driver, index) => {
    md += `### ${index + 1}. ${driver.classification.replace(/_/g, ' ').toUpperCase()}\n\n`;

    md += '**Action**:\n';
    md += `- Method: \`${driver.action.method}\`\n`;
    md += `- URL: \`${driver.action.url}\`\n`;
    md += `- Status: ${driver.action.status}\n`;
    md += `- Content-Type: ${driver.action.contentType}\n\n`;

    md += '**Payload Summary**:\n';
    md += `- Body Size: ${driver.payloadSummary.bodySize} bytes\n`;
    md += `- Has Product Data: ${driver.payloadSummary.hasProductData ? 'Yes' : 'No'}\n`;
    md += `- Content Types: ${driver.payloadSummary.contentTypes.join(', ')}\n`;
    md += `- Key JSON Paths: ${driver.payloadSummary.jsonPaths.slice(0, 5).join(', ')}\n\n`;

    md += '**Driven Content**:\n';
    md += `- Total Extracted: ${driver.contentCount.totalExtracted}\n`;
    md += `- Found in DOM: ${driver.contentCount.foundInDom}\n`;
    md += `- Not Found: ${driver.contentCount.notFoundInDom}\n\n`;

    if (driver.drivenContent.length > 0) {
      md += '**Content Items**:\n\n';
      md += '| Type | Value | API Path | DOM Selector | Confidence |\n';
      md += '|------|-------|----------|--------------|------------|\n';

      driver.drivenContent.slice(0, 10).forEach(item => {
        const selector = item.domLocations[0]?.selector || 'unknown';
        const confidence = item.domLocations[0]?.confidence || 'low';
        const valuePreview = item.value.length > 40 ? item.value.substring(0, 40) + '...' : item.value;
        const pathPreview = item.apiPath.length > 30 ? '...' + item.apiPath.substring(item.apiPath.length - 30) : item.apiPath;

        md += `| ${item.type} | ${valuePreview} | ${pathPreview} | \`${selector}\` | ${confidence} |\n`;
      });

      if (driver.drivenContent.length > 10) {
        md += `\n_...and ${driver.drivenContent.length - 10} more items_\n`;
      }
      md += '\n';
    }

    md += '---\n\n';
  });

  md += '## API Patterns\n\n';

  if (analysis.patterns.graphql.length > 0) {
    md += '### GraphQL Endpoints\n\n';
    analysis.patterns.graphql.forEach(pattern => {
      md += `- \`${pattern.endpoint}\`\n`;
      md += `  - Content Types: ${pattern.drivenContentTypes.join(', ')}\n`;
    });
    md += '\n';
  }

  if (analysis.patterns.rest.length > 0) {
    md += '### REST Endpoints\n\n';
    analysis.patterns.rest.forEach(pattern => {
      md += `- \`${pattern.method} ${pattern.endpoint}\`\n`;
      md += `  - Content Types: ${pattern.drivenContentTypes.join(', ')}\n`;
    });
    md += '\n';
  }

  if (analysis.patterns.cdn.length > 0) {
    md += '### CDN Patterns\n\n';
    md += '| Pattern | Resource Types | Count |\n';
    md += '|---------|----------------|-------|\n';
    analysis.patterns.cdn.forEach(pattern => {
      md += `| \`${pattern.pattern}\` | ${pattern.resourceTypes.join(', ')} | ${pattern.count} |\n`;
    });
    md += '\n';
  }

  md += '## Content by Source\n\n';
  md += '| Source Type | Count | Content Types |\n';
  md += '|-------------|-------|---------------|\n';
  Object.entries(analysis.contentBySource).forEach(([source, data]) => {
    md += `| ${source.replace(/_/g, ' ')} | ${data.count} | ${data.types.join(', ')} |\n`;
  });
  md += '\n';

  if (analysis.unmappedRequests.length > 0) {
    md += '## Unmapped Requests\n\n';
    md += 'These requests loaded but did not drive any visible user-facing content:\n\n';
    analysis.unmappedRequests.forEach(req => {
      md += `- \`${req.url}\`\n`;
      md += `  - Reason: ${req.reason}\n`;
    });
    md += '\n';
  }

  md += '---\n\n';
  md += `_Report generated: ${new Date().toISOString()}_\n`;

  return md;
}

module.exports = {
  analyzeNetworkContentDrivers,
  generateMarkdownReport,
  extractFileId,
  classifyRequest
};
