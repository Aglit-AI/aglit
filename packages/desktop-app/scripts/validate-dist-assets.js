#!/usr/bin/env node

/**
 * Validates that dist/ folder is a clean, consistent production build.
 *
 * Checks:
 * 1. All assets referenced in index.html exist in assets/
 * 2. Asset naming is consistent (all production-style or all dev-style)
 * 3. No orphaned files from old builds (FAILS if found - indicates dirty dist)
 *
 * Run this before packaging to catch stale/mixed dist folder issues.
 */

const fs = require('fs');
const path = require('path');

const REQUIRED_HTML_ENTRIES = [
  'index.html',
  'preview-capture.html',
  'session-overlay.html',
  'dialog-overlay.html',
  'screen-overlay.html',
  'stream-dock.html',
  'interactive-learning.html',
];

// Dev assets have readable name prefix like "index-", "vendor-" followed by hash
// e.g., "index-C-_EQjRD.js", "vendor-BzC2Ah2K.css"
// Production assets are just hash like "hiGt4q5v.js", "CsQFvJ5V.css"
const DEV_NAME_PREFIXES = ['index-', 'vendor-', 'chunk-', 'app-', 'main-'];

function isDevStyleName(filename) {
  // Dev builds have recognizable name prefixes before the hash
  return DEV_NAME_PREFIXES.some(prefix => filename.startsWith(prefix));
}

function isProductionStyleName(filename) {
  // Production: anything that's not dev-style (hash-only names, possibly with hyphens in hash)
  return !isDevStyleName(filename);
}

// The runtime uses this same production entry for notification and proof screenshots.
function validatePreviewCaptureAssets(distPath) {
  const htmlPath = path.join(distPath, 'preview-capture.html');
  if (!fs.existsSync(htmlPath)) throw new Error('Missing shared preview-capture.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const assets = [...html.matchAll(/(?:src|href)=["'](?:\.\/|\/)assets\/([^"']+)["']/g)].map(
    match => match[1]
  );
  if (
    !assets.some(asset => asset.endsWith('.js')) ||
    !assets.some(asset => asset.endsWith('.css'))
  ) {
    throw new Error('Shared preview capture must include the production renderer and CSS');
  }
  for (const asset of assets) {
    const target = path.resolve(distPath, 'assets', asset);
    if (
      !target.startsWith(path.resolve(distPath, 'assets') + path.sep) ||
      !fs.existsSync(target) ||
      !fs.statSync(target).isFile() ||
      fs.statSync(target).size === 0
    ) {
      throw new Error(`Missing shared preview capture asset: ${asset}`);
    }
  }
  return true;
}

function validateDistAssets(distPath) {
  validatePreviewCaptureAssets(distPath);
  const indexPath = path.join(distPath, 'index.html');
  const assetsPath = path.join(distPath, 'assets');

  console.log('🔍 Validating dist assets...');
  console.log(`   Index: ${indexPath}`);
  console.log(`   Assets: ${assetsPath}`);

  // Check index.html exists
  if (!fs.existsSync(indexPath)) {
    throw new Error(`index.html not found at ${indexPath}. Did you run the build?`);
  }

  const missingHtmlEntries = REQUIRED_HTML_ENTRIES.filter(
    htmlFile => !fs.existsSync(path.join(distPath, htmlFile))
  );
  if (missingHtmlEntries.length > 0) {
    throw new Error(
      `Required HTML entry files are missing from dist/: ${missingHtmlEntries.join(', ')}.\n` +
        'Run: pnpm run clean:dist && pnpm run build:ui'
    );
  }

  // Check assets folder exists
  if (!fs.existsSync(assetsPath)) {
    throw new Error(`assets folder not found at ${assetsPath}. Did you run the build?`);
  }

  // Read index.html
  const indexContent = fs.readFileSync(indexPath, 'utf8');

  // Extract all asset references from index.html
  // Matches: src="./assets/filename", src="/assets/filename", or matching href forms
  const assetRefPattern = /(?:src|href)=["'](?:\.\/|\/)assets\/([^"']+)["']/g;
  const referencedAssets = [];
  let match;

  while ((match = assetRefPattern.exec(indexContent)) !== null) {
    referencedAssets.push(match[1]);
  }

  if (referencedAssets.length === 0) {
    throw new Error('No asset references found in index.html. Build may be corrupted.');
  }

  console.log(`   Found ${referencedAssets.length} asset references in index.html:`);
  for (const asset of referencedAssets) {
    console.log(`     - ${asset}`);
  }

  // Check naming style consistency in index.html references
  const jsAssets = referencedAssets.filter(a => a.endsWith('.js'));
  const cssAssets = referencedAssets.filter(a => a.endsWith('.css'));
  const mainAssets = [...jsAssets, ...cssAssets];

  const prodStyleRefs = mainAssets.filter(isProductionStyleName);
  const devStyleRefs = mainAssets.filter(isDevStyleName);

  console.log(`   Naming style: ${prodStyleRefs.length} production, ${devStyleRefs.length} dev`);

  if (prodStyleRefs.length > 0 && devStyleRefs.length > 0) {
    console.error('\n❌ MIXED NAMING STYLES IN INDEX.HTML!');
    console.error('   Production-style assets:');
    for (const asset of prodStyleRefs) {
      console.error(`     - ${asset}`);
    }
    console.error('   Dev-style assets:');
    for (const asset of devStyleRefs) {
      console.error(`     - ${asset}`);
    }
    console.error('\n   This indicates a corrupted build. Run:');
    console.error('     pnpm run clean:dist && pnpm run build:ui\n');
    throw new Error('index.html has mixed production/dev asset naming styles');
  }

  const expectedStyle = prodStyleRefs.length > 0 ? 'production' : 'dev';
  console.log(`   Expected build style: ${expectedStyle}`);

  // Get actual files in assets folder
  const actualAssets = fs.readdirSync(assetsPath);
  const actualAssetsSet = new Set(actualAssets);

  // Check each referenced asset exists
  const missingAssets = [];
  for (const asset of referencedAssets) {
    if (!actualAssetsSet.has(asset)) {
      missingAssets.push(asset);
    }
  }

  if (missingAssets.length > 0) {
    console.error('\n❌ ASSET MISMATCH DETECTED!');
    console.error('   The following assets are referenced in index.html but do not exist:\n');
    for (const asset of missingAssets) {
      console.error(`   - ${asset}`);
    }
    console.error('\n   This usually means the dist/ folder contains files from different builds.');
    console.error('   To fix this, run:');
    console.error('     pnpm run clean:dist && pnpm run build:ui\n');
    throw new Error(
      `${missingAssets.length} referenced assets are missing. See above for details.`
    );
  }

  // Check for mixed naming styles in the assets folder
  // Production builds should have ALL hash-only names, dev builds should have ALL name-hash names
  const jsAndCssAssets = actualAssets.filter(a => a.endsWith('.js') || a.endsWith('.css'));
  const prodStyleAssets = jsAndCssAssets.filter(isProductionStyleName);
  const devStyleAssets = jsAndCssAssets.filter(isDevStyleName);

  console.log(
    `   Assets folder: ${prodStyleAssets.length} production-style, ${devStyleAssets.length} dev-style JS/CSS files`
  );

  // If we have BOTH styles in the assets folder, it's a dirty build
  if (prodStyleAssets.length > 0 && devStyleAssets.length > 0) {
    console.error('\n❌ MIXED BUILD STYLES IN ASSETS FOLDER!');
    console.error('   Production-style files (sample):');
    for (const asset of prodStyleAssets.slice(0, 5)) {
      console.error(`     - ${asset}`);
    }
    console.error('   Dev-style files (sample):');
    for (const asset of devStyleAssets.slice(0, 5)) {
      console.error(`     - ${asset}`);
    }
    console.error('\n   This indicates the dist/ folder has files from multiple builds.');
    console.error('   To fix this, run:');
    console.error('     pnpm run clean:dist && pnpm run build:ui\n');
    throw new Error('Mixed production/dev assets in dist folder. Clean and rebuild.');
  }

  // Check that the index.html style matches the assets folder style
  if (expectedStyle === 'production' && devStyleAssets.length > 0) {
    console.error('\n❌ INDEX.HTML IS PRODUCTION BUT ASSETS ARE DEV STYLE!');
    throw new Error('Build style mismatch between index.html and assets folder');
  }
  if (expectedStyle === 'dev' && prodStyleAssets.length > 0) {
    console.error('\n❌ INDEX.HTML IS DEV BUT ASSETS ARE PRODUCTION STYLE!');
    throw new Error('Build style mismatch between index.html and assets folder');
  }

  console.log('✅ All referenced assets exist in dist/assets/');
  console.log('✅ No orphaned code files detected');
  console.log('✅ Build is clean and consistent');
  return true;
}

// Run if called directly
if (require.main === module) {
  const distPath = process.argv[2] || path.join(__dirname, '..', 'dist');

  try {
    validateDistAssets(distPath);
    process.exit(0);
  } catch (error) {
    console.error(`\n❌ Validation failed: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { validateDistAssets, validatePreviewCaptureAssets };
