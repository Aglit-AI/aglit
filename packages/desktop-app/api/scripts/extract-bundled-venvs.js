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
const { spawn, spawnSync } = require('child_process');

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

/**
 * Extract a venv archive asynchronously to avoid blocking the event loop.
 * This allows other startup tasks to run in parallel.
 */
async function extractVenvAsync(archivePath, destDir, venvName) {
  const venvPath = path.join(destDir, venvName);
  const pythonPath = path.join(venvPath, 'bin', 'python3');

  // Skip if already extracted and valid (quick sync check is OK)
  if (fs.existsSync(pythonPath)) {
    const result = spawnSync(pythonPath, ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (result.status === 0) {
      // Already extracted, no need to log
      return { extracted: false, skipped: true };
    }
    // Invalid venv, remove and re-extract
    log(`⚠️  ${venvName} invalid, re-extracting...`);
    fs.rmSync(venvPath, { recursive: true, force: true });
  }

  log(`📦 Extracting ${venvName}...`);
  const startTime = Date.now();

  // Extract the archive ASYNCHRONOUSLY to not block the event loop
  return new Promise((resolve) => {
    const tarProcess = spawn('tar', ['-xzf', archivePath, '-C', destDir], {
      stdio: 'pipe',
    });

    let stderr = '';
    tarProcess.stderr?.on('data', (data) => {
      stderr += data.toString();
    });

    tarProcess.on('close', (code) => {
      if (code !== 0) {
        log(`❌ Failed to extract ${venvName}: ${stderr}`);
        resolve({ extracted: false, skipped: false, failed: true });
        return;
      }

      // Verify extraction
      if (!fs.existsSync(pythonPath)) {
        log(`❌ ${venvName} extracted but Python not found at ${pythonPath}`);
        resolve({ extracted: false, skipped: false, failed: true });
        return;
      }

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      log(`✅ ${venvName} extracted (${elapsed}s)`);
      resolve({ extracted: true, skipped: false });
    });

    tarProcess.on('error', (err) => {
      log(`❌ Failed to spawn tar for ${venvName}: ${err.message}`);
      resolve({ extracted: false, skipped: false, failed: true });
    });
  });
}

async function main() {
  const appPath = getAppInstallationPath();
  // In production, venvs are at Resources/python-venvs/ (electron-builder copies resources/ contents up)
  // In dev, venvs are at desktop-app/resources/python-venvs/
  const isPackaged = process.resourcesPath && !process.resourcesPath.includes('node_modules');
  const bundlePath = isPackaged
    ? path.join(appPath, 'python-venvs')
    : path.join(appPath, 'resources', 'python-venvs');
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

  // Extract each bundle - run ALL extractions in parallel to not block event loop
  // This allows initializeServices to run concurrently
  const extractionPromises = [];

  for (const bundle of manifest.bundles) {
    const archivePath = path.join(bundlePath, bundle.archive);
    if (!fs.existsSync(archivePath)) {
      log(`⚠️  Archive not found: ${bundle.archive}`);
      extractionPromises.push(Promise.resolve({ extracted: false, skipped: false, failed: true }));
      continue;
    }

    // Start extraction asynchronously (don't await here - run in parallel)
    extractionPromises.push(extractVenvAsync(archivePath, destPath, bundle.name));
  }

  // Wait for all extractions to complete
  const results = await Promise.all(extractionPromises);

  // Tally results
  let extracted = 0;
  let skipped = 0;
  let failed = 0;

  for (const result of results) {
    if (result.extracted) extracted++;
    else if (result.skipped) skipped++;
    else if (result.failed) failed++;
  }

  if (extracted > 0 || failed > 0) {
    log(`\nSummary: ${extracted} extracted, ${skipped} already present, ${failed} failed`);
  }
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
