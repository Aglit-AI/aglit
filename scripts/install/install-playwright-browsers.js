#!/usr/bin/env node

/**
 * Playwright browser installer
 * Ensures Playwright browsers (Chromium) are installed and available
 */

const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

/**
 * Copy directory recursively, handling symlinks
 */
function copyDirSync(src, dest) {
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(dest, { recursive: true });
  }

  const entries = fs.readdirSync(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    try {
      if (entry.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(srcPath);
        fs.symlinkSync(linkTarget, destPath);
      } else if (entry.isDirectory()) {
        copyDirSync(srcPath, destPath);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, destPath);
      }
    } catch (error) {
      console.warn(`[PlaywrightInstaller] Skipping ${srcPath}: ${error.message}`);
    }
  }
}

function getDefaultPlaywrightCacheDir() {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData && localAppData.trim()) {
      return path.join(localAppData, 'ms-playwright');
    }
    return path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
  }

  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  }

  return path.join(os.homedir(), '.cache', 'ms-playwright');
}

function listChromiumDirs(cacheDir) {
  if (!fs.existsSync(cacheDir)) {
    return [];
  }
  return fs.readdirSync(cacheDir).filter(dir => dir.startsWith('chromium-'));
}

function resolvePlaywrightCliPath() {
  const candidates = [];

  const addCandidate = candidate => {
    if (typeof candidate === 'string' && candidate.trim()) {
      candidates.push(candidate);
    }
  };

  try {
    addCandidate(require.resolve('playwright/cli'));
  } catch {}

  try {
    addCandidate(require.resolve('playwright/cli.js'));
  } catch {}

  try {
    const playwrightRoot = path.dirname(require.resolve('playwright/package.json'));
    addCandidate(path.join(playwrightRoot, 'cli.js'));
  } catch {}

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Ensure Playwright browsers are installed and optionally staged for bundling.
 * @param {Object} options - Configuration options
 * @param {string} options.logPrefix - Prefix for log messages
 * @param {boolean} options.bundleForDistribution - Whether to copy browsers to staging for bundling
 * @param {string} options.playwrightCacheDir - Optional override for Playwright cache directory
 * @returns {Promise<boolean>} True when Chromium is available
 */
async function ensurePlaywrightBrowsers(options = {}) {
  const {
    logPrefix = '[PlaywrightInstaller]',
    bundleForDistribution = false,
    playwrightCacheDir: cacheDirOverride,
  } = options;

  console.log(`${logPrefix} Checking Playwright browsers...`);

  try {
    const playwrightPath = require.resolve('playwright');
    if (!playwrightPath) {
      console.log(`${logPrefix} Playwright package not found`);
      return false;
    }

    const playwrightCacheDir =
      cacheDirOverride ||
      process.env.PLAYWRIGHT_BROWSERS_PATH ||
      getDefaultPlaywrightCacheDir();
    console.log(`${logPrefix} Browser cache directory: ${playwrightCacheDir}`);

    const chromiumDirs = listChromiumDirs(playwrightCacheDir);
    if (chromiumDirs.length === 0) {
      const cliPath = resolvePlaywrightCliPath();
      if (!cliPath) {
        console.error(`${logPrefix} Failed to resolve Playwright CLI`);
        return false;
      }

      const installArgs = [cliPath, 'install', 'chromium'];
      if (process.platform === 'linux') {
        installArgs.push('--with-deps');
      }

      const installEnv = { ...process.env };
      if (cacheDirOverride || process.env.PLAYWRIGHT_BROWSERS_PATH) {
        installEnv.PLAYWRIGHT_BROWSERS_PATH = playwrightCacheDir;
      } else {
        delete installEnv.PLAYWRIGHT_BROWSERS_PATH;
      }

      const result = spawnSync(process.execPath, installArgs, {
        stdio: 'inherit',
        env: installEnv,
      });

      if (result.error) {
        console.error(`${logPrefix} Playwright install command failed:`, result.error);
        return false;
      }
      if (result.status !== 0) {
        console.error(`${logPrefix} Playwright install exited with code ${result.status}`);
        return false;
      }
    } else {
      console.log(`${logPrefix} Chromium already installed: ${chromiumDirs[0]}`);
    }

    const installedChromiumDirs = listChromiumDirs(playwrightCacheDir);
    if (installedChromiumDirs.length === 0) {
      console.error(`${logPrefix} Chromium not found after install`);
      return false;
    }

    if (bundleForDistribution) {
      const projectRoot = path.resolve(__dirname, '..', '..');
      const stagingDir = path.join(
        projectRoot,
        'packages',
        'desktop-app',
        'resources',
        'playwright-browsers'
      );

      if (fs.existsSync(stagingDir)) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }

      for (const chromiumDir of installedChromiumDirs) {
        const sourcePath = path.join(playwrightCacheDir, chromiumDir);
        const destPath = path.join(stagingDir, chromiumDir);
        copyDirSync(sourcePath, destPath);
      }

      console.log(`${logPrefix} Browsers staged at: ${stagingDir}`);
    }

    console.log(`${logPrefix} Playwright browsers are ready`);
    return true;
  } catch (error) {
    console.error(`${logPrefix} Error during Playwright installation:`, error);
    return false;
  }
}

if (require.main === module) {
  ensurePlaywrightBrowsers()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('[PlaywrightInstaller] Fatal error:', error);
      process.exit(1);
    });
}

module.exports = { ensurePlaywrightBrowsers };
