#!/usr/bin/env node
/**
 * Extract bundled Python virtual environments at app startup.
 *
 * This script:
 * 1. Checks if bundled venvs exist in resources/python-venvs/
 * 2. Extracts any that aren't already in the app's python-venvs/ directory
 * 3. Validates extraction by checking for the Python binary
 *
 * Called from the app startup sequence before any Python-dependent features.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

/**
 * Get the app installation path (where bundled resources live)
 */
function getAppInstallationPath() {
  // In packaged app: process.resourcesPath points to Resources folder
  if (process.resourcesPath && !process.resourcesPath.includes('node_modules')) {
    return process.resourcesPath;
  }
  // In development: use the desktop-app package root
  return path.resolve(__dirname, '..', '..');
}

/**
 * Get the path where venvs should be extracted to
 */
function getVenvDestPath() {
  return path.join(getAppInstallationPath(), 'python-venvs');
}

function log(msg) {
  console.log(`[extract-venvs] ${msg}`);
}

function extractVenv(archivePath, destDir, venvName) {
  const venvPath = path.join(destDir, venvName);
  const pythonPath = path.join(venvPath, 'bin', 'python3');

  // Skip if already extracted and valid
  if (fs.existsSync(pythonPath)) {
    const result = spawnSync(pythonPath, ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (result.status === 0) {
      log(`✅ ${venvName} already extracted`);
      return true;
    }
    // Invalid venv, remove and re-extract
    log(`⚠️  ${venvName} invalid, re-extracting...`);
    fs.rmSync(venvPath, { recursive: true, force: true });
  }

  log(`📦 Extracting ${venvName}...`);
  const startTime = Date.now();

  // Extract the archive
  const result = spawnSync('tar', ['-xzf', archivePath, '-C', destDir], {
    stdio: 'pipe',
    timeout: 300000, // 5 minute timeout
  });

  if (result.status !== 0) {
    log(`❌ Failed to extract ${venvName}: ${result.stderr?.toString()}`);
    return false;
  }

  // Verify extraction
  if (!fs.existsSync(pythonPath)) {
    log(`❌ ${venvName} extracted but Python not found at ${pythonPath}`);
    return false;
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  log(`✅ ${venvName} extracted (${elapsed}s)`);
  return true;
}

async function main() {
  const appPath = getAppInstallationPath();
  const bundlePath = path.join(appPath, 'resources', 'python-venvs');
  const manifestPath = path.join(bundlePath, 'manifest.json');

  // Check if bundles exist
  if (!fs.existsSync(manifestPath)) {
    log('No bundled venvs found (manifest.json missing)');
    return { extracted: 0, skipped: 0, failed: 0 };
  }

  // Read manifest
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  log(`Found ${manifest.bundles.length} bundled venv(s) for ${manifest.platform}`);

  // Ensure destination exists
  const destPath = getVenvDestPath();
  fs.mkdirSync(destPath, { recursive: true });

  // Extract each bundle
  let extracted = 0;
  let skipped = 0;
  let failed = 0;

  for (const bundle of manifest.bundles) {
    const archivePath = path.join(bundlePath, bundle.archive);
    if (!fs.existsSync(archivePath)) {
      log(`⚠️  Archive not found: ${bundle.archive}`);
      failed++;
      continue;
    }

    const venvPath = path.join(destPath, bundle.name);
    const pythonPath = path.join(venvPath, 'bin', 'python3');

    // Check if already extracted
    if (fs.existsSync(pythonPath)) {
      const result = spawnSync(pythonPath, ['--version'], { encoding: 'utf8', timeout: 5000 });
      if (result.status === 0) {
        skipped++;
        continue;
      }
    }

    // Extract
    if (extractVenv(archivePath, destPath, bundle.name)) {
      extracted++;
    } else {
      failed++;
    }
  }

  log(`\nSummary: ${extracted} extracted, ${skipped} already present, ${failed} failed`);
  return { extracted, skipped, failed };
}

// Run if called directly
if (require.main === module) {
  main()
    .then(result => {
      if (result.failed > 0) {
        process.exit(1);
      }
    })
    .catch(err => {
      console.error('Extraction failed:', err);
      process.exit(1);
    });
}

module.exports = { main, getAppInstallationPath, getVenvDestPath };
