/**
 * Shared path resolver for the template extraction pipeline.
 *
 * Parses --brand and --type from process.argv and resolves to:
 *   templates/Working file/extracted/{brand}/{type}/
 *
 * Each stage reads/writes to its own subfolder:
 *   stage1/, stage2/, stage3/, stage4/, stage5/, output/
 *
 * Also supports legacy job ID format for backwards compatibility.
 */

const path = require('path');
const fs = require('fs');

const MBOOST_ROOT = path.resolve(__dirname, '..', '..');
const EXTRACTED_BASE = path.join(MBOOST_ROOT, 'templates', 'Working file', 'extracted');

function parseArgs(argv) {
  const args = argv || process.argv.slice(2);
  let brand = null;
  let type = null;
  let positional = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--brand' && args[i + 1]) {
      brand = args[++i];
    } else if (args[i] === '--type' && args[i + 1]) {
      type = args[++i];
    } else {
      positional.push(args[i]);
    }
  }

  // Legacy: if first positional looks like a job ID, convert
  if (!brand && positional[0] && positional[0].startsWith('job-')) {
    console.warn('[WARN] Legacy job ID format detected. Use --brand and --type instead.');
    // Try to read manifest from old job dir
    const legacyDir = path.join(MBOOST_ROOT, 'templates', 'jobs', positional[0]);
    if (fs.existsSync(path.join(legacyDir, 'manifest.json'))) {
      const manifest = JSON.parse(fs.readFileSync(path.join(legacyDir, 'manifest.json'), 'utf8'));
      // Extract domain as brand
      if (manifest.urls && manifest.urls[0]) {
        try {
          const url = new URL(manifest.urls[0]);
          brand = url.hostname.replace(/^www\./, '');
        } catch (e) {}
      }
      type = 'PDP'; // default
    }
    return {
      brand,
      type,
      positional,
      legacyJobId: positional[0],
      legacyJobDir: legacyDir
    };
  }

  return { brand, type, positional, legacyJobId: null, legacyJobDir: null };
}

function resolvePaths(brand, type) {
  if (!brand || !type) {
    console.error('Error: --brand and --type are required.');
    console.error('Usage: node stageN.js --brand livepadel --type PDP [additional args]');
    process.exit(1);
  }

  const templateDir = path.join(EXTRACTED_BASE, brand, type);

  return {
    root: MBOOST_ROOT,
    extractedBase: EXTRACTED_BASE,
    templateDir,
    stage1: path.join(templateDir, 'stage1'),
    stage2: path.join(templateDir, 'stage2'),
    stage3: path.join(templateDir, 'stage3'),
    stage4: path.join(templateDir, 'stage4'),
    stage5: path.join(templateDir, 'stage5'),
    output: path.join(templateDir, 'output'),
    manifest: path.join(templateDir, 'manifest.json'),
    brand,
    type
  };
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

module.exports = { parseArgs, resolvePaths, ensureDir, MBOOST_ROOT, EXTRACTED_BASE };
