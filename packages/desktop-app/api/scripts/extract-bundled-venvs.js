#!/usr/bin/env node
/**
 * Extract bundled Python virtual environments at app startup.
 *
 * This script:
 * 1. Checks if bundled venvs exist in resources/python-venvs/
 * 2. Extracts any that aren't already in the app's python-venvs/<platform>/ directory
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
 * Get the user data path (where extracted venvs should live)
 * This is writable and persists across app updates.
 */
function getUserDataPath() {
  const os = require('os');
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    return override.startsWith('~/') ? path.join(os.homedir(), override.slice(2)) : override;
  }
  // Determine if we're in dev mode
  const isDevMode =
    process.env.NODE_ENV === 'development' ||
    (process.resourcesPath && process.resourcesPath.includes('node_modules'));
  const appName = isDevMode ? 'Aglit AI (Dev)' : 'Aglit AI';
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, appName);
  }
  return path.join(os.homedir(), '.config', appName);
}

/**
 * Get the path where venvs should be extracted to.
 * In production, this is the user data directory (writable, persists across updates).
 * In development, this is the desktop-app package root.
 */
function getVenvDestPath() {
  const isPackaged = process.resourcesPath && !process.resourcesPath.includes('node_modules');
  const platformSegment = process.platform;
  if (isPackaged) {
    // Production: extract to user data directory (writable)
    return path.join(getUserDataPath(), 'python-venvs', platformSegment);
  }
  // Development: use package root
  return path.join(getAppInstallationPath(), 'python-venvs', platformSegment);
}

function log(msg) {
  console.log(`[extract-venvs] ${msg}`);
}

/**
 * Get the path to the bundled Python standalone in the app bundle.
 * This is where python-standalone lives regardless of where venvs are extracted.
 */
function getBundledPythonPath() {
  const appPath = getAppInstallationPath();
  return process.platform === 'win32'
    ? path.join(appPath, 'python-standalone', 'python', 'python.exe')
    : path.join(appPath, 'python-standalone', 'python', 'bin', 'python3.11');
}

/**
 * Fix Python symlinks in a venv to point to the bundled Python in the app bundle.
 * After extraction to user data, the relative symlinks won't work, so we need
 * to relink them to the absolute path of python-standalone in the app bundle.
 */
function fixPythonSymlinks(venvPath) {
  if (process.platform === 'win32') {
    return false;
  }

  const binDir = path.join(venvPath, 'bin');
  if (!fs.existsSync(binDir)) {
    return false;
  }

  const bundledPython = getBundledPythonPath();
  if (!fs.existsSync(bundledPython)) {
    log(`⚠️  Bundled Python not found at ${bundledPython}`);
    return false;
  }

  // Python symlinks to fix: python, python3, python3.11
  const pythonLinks = ['python', 'python3', 'python3.11'];

  for (const linkName of pythonLinks) {
    const linkPath = path.join(binDir, linkName);
    try {
      const stats = fs.lstatSync(linkPath);
      if (stats.isSymbolicLink()) {
        // Remove old symlink and create new one pointing to bundled Python
        fs.unlinkSync(linkPath);
        fs.symlinkSync(bundledPython, linkPath);
      }
    } catch {
      // Link doesn't exist, skip
    }
  }

  return true;
}

/**
 * Check if a venv's python symlink points to our bundled Python.
 * In production, this must be an absolute path to the app bundle.
 * In dev, a relative path is acceptable.
 */
function isUsingBundledPython(pythonPath, destDir) {
  try {
    if (process.platform === 'win32') {
      return fs.existsSync(pythonPath);
    }
    const stats = fs.lstatSync(pythonPath);
    if (!stats.isSymbolicLink()) {
      return false;
    }
    const target = fs.readlinkSync(pythonPath);
    const bundledPython = getBundledPythonPath();
    const isPackaged = process.resourcesPath && !process.resourcesPath.includes('node_modules');

    // In packaged mode, ONLY accept absolute path to bundled Python
    // Relative paths don't work when venvs are in user data but python-standalone is in app bundle
    if (isPackaged) {
      return target === bundledPython;
    }

    // In dev mode, accept either absolute or relative path
    const correctRelativePath = '../../../python-standalone/python/bin/python3.11';
    return target === bundledPython || target === correctRelativePath;
  } catch {
    return false;
  }
}

/**
 * Extract a venv archive asynchronously to avoid blocking the event loop.
 * This allows other startup tasks to run in parallel.
 */
async function extractVenvAsync(archivePath, destDir, venvName) {
  const venvPath = path.join(destDir, venvName);
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonBinary = process.platform === 'win32' ? 'python.exe' : 'python3';
  const pythonPath = path.join(venvPath, binDir, pythonBinary);

  // Skip if already extracted and valid with bundled Python
  if (fs.existsSync(pythonPath)) {
    const isPackaged = process.resourcesPath && !process.resourcesPath.includes('node_modules');

    // Check if symlink points to bundled Python
    if (!isUsingBundledPython(pythonPath, destDir)) {
      // Try to fix symlinks first before re-extracting (much faster)
      if (isPackaged) {
        log(`🔗 ${venvName} has incorrect symlinks, fixing...`);
        if (fixPythonSymlinks(venvPath)) {
          // Verify the fix worked
          const result = spawnSync(pythonPath, ['--version'], { encoding: 'utf8', timeout: 5000 });
          if (result.status === 0) {
            log(`✅ ${venvName} symlinks fixed successfully`);
            return { extracted: false, skipped: true, fixed: true };
          }
        }
        // Symlink fix failed, need to re-extract
        log(`⚠️  ${venvName} symlink fix failed, re-extracting...`);
      } else {
        log(`⚠️  ${venvName} uses wrong Python, re-extracting...`);
      }
      fs.rmSync(venvPath, { recursive: true, force: true });
    } else {
      const result = spawnSync(pythonPath, ['--version'], { encoding: 'utf8', timeout: 5000 });
      if (result.status === 0) {
        // Already extracted and using bundled Python
        return { extracted: false, skipped: true };
      }
      // Invalid venv, remove and re-extract
      log(`⚠️  ${venvName} invalid, re-extracting...`);
      fs.rmSync(venvPath, { recursive: true, force: true });
    }
  }

  log(`📦 Extracting ${venvName}...`);
  const startTime = Date.now();

  // Extract the archive ASYNCHRONOUSLY to not block the event loop
  return new Promise(resolve => {
    const tarProcess = spawn('tar', ['-xzf', archivePath, '-C', destDir], {
      stdio: 'pipe',
    });

    let stderr = '';
    tarProcess.stderr?.on('data', data => {
      stderr += data.toString();
    });

    tarProcess.on('close', code => {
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

      // Fix Python symlinks to point to bundled Python in app bundle
      // This is necessary because venvs are extracted to user data but
      // python-standalone remains in the app bundle
      const isPackaged = process.resourcesPath && !process.resourcesPath.includes('node_modules');
      if (isPackaged) {
        if (fixPythonSymlinks(venvPath)) {
          log(`🔗 ${venvName} symlinks fixed to use bundled Python`);
        } else {
          log(`⚠️  ${venvName} symlink fix failed - STT/TTS may not work`);
        }
      }

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      log(`✅ ${venvName} extracted (${elapsed}s)`);
      resolve({ extracted: true, skipped: false });
    });

    tarProcess.on('error', err => {
      log(`❌ Failed to spawn tar for ${venvName}: ${err.message}`);
      resolve({ extracted: false, skipped: false, failed: true });
    });
  });
}

async function main() {
  const appPath = getAppInstallationPath();
  // In production, venvs are at Resources/python-venvs/<platform>/ (electron-builder copies resources/ contents up)
  // In dev, venvs are at desktop-app/resources/python-venvs/<platform>/
  const isPackaged = process.resourcesPath && !process.resourcesPath.includes('node_modules');
  const bundleBasePath = isPackaged
    ? path.join(appPath, 'python-venvs')
    : path.join(appPath, 'resources', 'python-venvs');
  const bundlePath = path.join(bundleBasePath, process.platform);
  const manifestPath = path.join(bundlePath, 'manifest.json');

  // Check if bundles exist
  if (!fs.existsSync(manifestPath)) {
    log(`No bundled venvs found (manifest.json missing for ${process.platform})`);
    return { extracted: 0, skipped: 0, failed: 0 };
  }

  // Read manifest
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.platform && manifest.platform !== process.platform) {
    const bundleCount = Array.isArray(manifest.bundles) ? manifest.bundles.length : 0;
    log(
      `⚠️  Bundled venvs are for ${manifest.platform}, but current platform is ${process.platform}. ` +
        'Skipping extraction.'
    );
    return { extracted: 0, skipped: 0, failed: bundleCount };
  }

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
