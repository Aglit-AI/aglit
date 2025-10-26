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
 * Ensure Playwright browsers are installed
 * @param {Object} options - Configuration options
 * @param {string} options.logPrefix - Prefix for log messages
 * @returns {Promise<boolean>} - True if browsers are installed, false otherwise
 */
async function ensurePlaywrightBrowsers(options = {}) {
  const { logPrefix = '[PlaywrightInstaller]' } = options;

  console.log(`${logPrefix} 🚀 Checking Playwright browsers...`);

  try {
    // Check if Playwright is installed
    const playwrightPath = require.resolve('playwright');
    if (!playwrightPath) {
      console.log(`${logPrefix} ⚠️  Playwright not found, skipping browser installation`);
      return false;
    }

    console.log(`${logPrefix} ✅ Playwright found at: ${playwrightPath}`);

    // Get Playwright's browsers cache directory
    const playwrightCacheDir = process.env.PLAYWRIGHT_BROWSERS_PATH ||
                                path.join(os.homedir(), '.cache', 'ms-playwright');

    console.log(`${logPrefix} 📁 Browser cache directory: ${playwrightCacheDir}`);

    // Check if Chromium is already installed
    const chromiumDirs = fs.existsSync(playwrightCacheDir)
      ? fs.readdirSync(playwrightCacheDir).filter(dir => dir.startsWith('chromium-'))
      : [];

    if (chromiumDirs.length > 0) {
      console.log(`${logPrefix} ✅ Chromium already installed: ${chromiumDirs[0]}`);
      console.log(`${logPrefix} 🎉 Playwright browsers are ready!`);
      return true;
    }

    console.log(`${logPrefix} 📦 Installing Playwright browsers (Chromium only)...`);

    // Run npx playwright install chromium --with-deps
    const result = spawnSync('npx', ['playwright', 'install', 'chromium', '--with-deps'], {
      stdio: 'inherit',
      shell: true,
      env: {
        ...process.env,
        // Ensure we install to the standard location
        PLAYWRIGHT_BROWSERS_PATH: playwrightCacheDir,
      },
    });

    if (result.error) {
      console.error(`${logPrefix} ❌ Failed to install Playwright browsers:`, result.error);
      return false;
    }

    if (result.status !== 0) {
      console.error(`${logPrefix} ❌ Playwright browser installation failed with exit code ${result.status}`);
      return false;
    }

    console.log(`${logPrefix} ✅ Playwright browsers installed successfully!`);
    return true;

  } catch (error) {
    console.error(`${logPrefix} ❌ Error during Playwright browser installation:`, error);
    return false;
  }
}

// Allow direct execution
if (require.main === module) {
  ensurePlaywrightBrowsers()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('Fatal error:', error);
      process.exit(1);
    });
}

module.exports = { ensurePlaywrightBrowsers };
