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
  // Create destination directory
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(dest, { recursive: true });
  }

  // Get directory contents
  const entries = fs.readdirSync(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    try {
      if (entry.isSymbolicLink()) {
        // Copy symlinks as symlinks
        const linkTarget = fs.readlinkSync(srcPath);
        fs.symlinkSync(linkTarget, destPath);
      } else if (entry.isDirectory()) {
        copyDirSync(srcPath, destPath);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, destPath);
      }
      // Skip sockets, FIFOs, and other special files
    } catch (error) {
      console.warn(`⚠️  Skipping ${srcPath}: ${error.message}`);
    }
  }
}

/**
 * Ensure Playwright browsers are installed and bundled for distribution
 * @param {Object} options - Configuration options
 * @param {string} options.logPrefix - Prefix for log messages
 * @param {boolean} options.bundleForDistribution - Whether to copy browsers to staging for bundling (default: true)
 * @returns {Promise<boolean>} - True if browsers are installed, false otherwise
 */
async function ensurePlaywrightBrowsers(options = {}) {
  const { logPrefix = '[PlaywrightInstaller]', bundleForDistribution = true } = options;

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

    if (chromiumDirs.length === 0) {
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

      // Re-scan for chromium after installation
      const newChromiumDirs = fs.readdirSync(playwrightCacheDir).filter(dir => dir.startsWith('chromium-'));
      if (newChromiumDirs.length === 0) {
        console.error(`${logPrefix} ❌ Chromium not found after installation`);
        return false;
      }
      chromiumDirs.push(...newChromiumDirs);
    } else {
      console.log(`${logPrefix} ✅ Chromium already installed: ${chromiumDirs[0]}`);
    }

    // Bundle browsers for distribution if requested
    if (bundleForDistribution) {
      console.log(`${logPrefix} 📦 Copying browsers to staging directory for bundling...`);

      // Staging directory in the project
      const projectRoot = path.resolve(__dirname, '..', '..');
      const stagingDir = path.join(projectRoot, 'packages', 'desktop-app', 'resources', 'playwright-browsers');

      // Clean staging directory if it exists
      if (fs.existsSync(stagingDir)) {
        console.log(`${logPrefix} 🧹 Cleaning existing staging directory...`);
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }

      // Copy each chromium browser to staging
      for (const chromiumDir of chromiumDirs) {
        const sourcePath = path.join(playwrightCacheDir, chromiumDir);
        const destPath = path.join(stagingDir, chromiumDir);

        console.log(`${logPrefix} 📋 Copying ${chromiumDir} to staging...`);
        copyDirSync(sourcePath, destPath);
        console.log(`${logPrefix} ✅ Copied ${chromiumDir}`);
      }

      console.log(`${logPrefix} 🎁 Browsers staged for bundling at: ${stagingDir}`);
    }

    console.log(`${logPrefix} 🎉 Playwright browsers are ready!`);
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
