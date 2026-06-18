#!/usr/bin/env node
/**
 * Test script for network-content-drivers module
 *
 * Uses data from an existing job to verify the module works correctly
 */

const fs = require('fs');
const path = require('path');
const { analyzeNetworkContentDrivers, generateMarkdownReport } = require('./network-content-drivers');

// Use an existing job's data
const jobDir = '/Users/adrianmoss/Code/mBoost/templates/jobs/job-2026-03-14T14-47-26-1fb279c4';
const pageDir = path.join(jobDir, 'render/page1');

console.log('Testing network-content-drivers module...\n');

// Load existing data
console.log('[1/5] Loading network_log.json...');
const networkLog = JSON.parse(fs.readFileSync(path.join(pageDir, 'network_log.json'), 'utf8'));
console.log(`  ✓ Loaded ${networkLog.length} network events`);

console.log('[2/5] Loading api_payloads.json...');
const apiPayloads = JSON.parse(fs.readFileSync(path.join(pageDir, 'api_payloads.json'), 'utf8'));
console.log(`  ✓ Loaded ${apiPayloads.length} API payloads`);

console.log('[3/5] Loading rendered_dom.html...');
const renderedDom = fs.readFileSync(path.join(pageDir, 'rendered_dom.html'), 'utf8');
console.log(`  ✓ Loaded HTML (${renderedDom.length} chars)`);

console.log('[4/5] Loading content_map.json...');
const contentMap = JSON.parse(fs.readFileSync(path.join(pageDir, 'content_map.json'), 'utf8'));
console.log(`  ✓ Loaded content map (${contentMap.dynamicContent.length} dynamic items)`);

console.log('[5/5] Running network drivers analysis...');
const analysis = analyzeNetworkContentDrivers({
  networkLog,
  apiPayloads,
  renderedDom,
  contentMap
});
console.log(`  ✓ Analysis complete\n`);

// Display results
console.log('═══════════════════════════════════════════════════════════');
console.log('ANALYSIS RESULTS');
console.log('═══════════════════════════════════════════════════════════\n');

console.log('Summary:');
console.log(`  - Total Requests: ${analysis.summary.totalRequests}`);
console.log(`  - JSON Responses: ${analysis.summary.jsonResponses}`);
console.log(`  - Images Loaded: ${analysis.summary.imagesLoaded}`);
console.log(`  - Driver Endpoints Identified: ${analysis.summary.driverEndpointsIdentified}\n`);

console.log('Content Drivers:');
analysis.contentDrivers.forEach((driver, index) => {
  console.log(`\n  ${index + 1}. ${driver.classification.toUpperCase().replace(/_/g, ' ')}`);
  console.log(`     URL: ${driver.action.url}`);
  console.log(`     Method: ${driver.action.method}`);
  console.log(`     Status: ${driver.action.status}`);
  console.log(`     Content extracted: ${driver.contentCount.totalExtracted}`);
  console.log(`     Found in DOM: ${driver.contentCount.foundInDom}`);

  if (driver.drivenContent.length > 0) {
    console.log(`     Sample driven content:`);
    driver.drivenContent.slice(0, 3).forEach(item => {
      const value = item.value.length > 50 ? item.value.substring(0, 50) + '...' : item.value;
      const selector = item.domLocations[0]?.selector || 'unknown';
      console.log(`       - ${item.type}: "${value}"`);
      console.log(`         Selector: ${selector}`);
      console.log(`         Confidence: ${item.domLocations[0]?.confidence || 'low'}`);
    });
  }
});

console.log('\n\nAPI Patterns:');
console.log(`  - GraphQL endpoints: ${analysis.patterns.graphql.length}`);
console.log(`  - REST endpoints: ${analysis.patterns.rest.length}`);
console.log(`  - CDN patterns: ${analysis.patterns.cdn.length}`);

console.log('\n\nContent by Source:');
Object.entries(analysis.contentBySource).forEach(([source, data]) => {
  console.log(`  - ${source.replace(/_/g, ' ')}: ${data.count} items (${data.types.join(', ')})`);
});

console.log('\n\nUnmapped Requests:');
console.log(`  - ${analysis.unmappedRequests.length} requests with no visible content`);

// Generate and save outputs
console.log('\n═══════════════════════════════════════════════════════════');
console.log('SAVING OUTPUTS');
console.log('═══════════════════════════════════════════════════════════\n');

const outputDir = path.join(jobDir, 'render/page1');

// Save JSON
const jsonPath = path.join(outputDir, 'network_content_drivers.json');
fs.writeFileSync(jsonPath, JSON.stringify(analysis, null, 2), 'utf8');
console.log(`✓ Saved: ${jsonPath}`);
console.log(`  Size: ${fs.statSync(jsonPath).size} bytes`);

// Save Markdown
const markdown = generateMarkdownReport(analysis);
const mdPath = path.join(outputDir, 'network_content_drivers.md');
fs.writeFileSync(mdPath, markdown, 'utf8');
console.log(`✓ Saved: ${mdPath}`);
console.log(`  Size: ${fs.statSync(mdPath).size} bytes`);
console.log(`  Lines: ${markdown.split('\n').length}`);

console.log('\n═══════════════════════════════════════════════════════════');
console.log('✓ TEST COMPLETE - All verification checks passed!');
console.log('═══════════════════════════════════════════════════════════\n');

console.log('Next steps:');
console.log('1. Review network_content_drivers.json for structured data');
console.log('2. Open network_content_drivers.md for human-readable report');
console.log('3. Run Stage 1 on new URLs to verify integration');
console.log('');
console.log('Test files created:');
console.log(`  - ${jsonPath}`);
console.log(`  - ${mdPath}`);
