#!/usr/bin/env node

/**
 * Electron builder afterPack hook
 * This runs after packaging to perform post-processing tasks
 */

const { installCLI } = require('./install-cli.js');
const { ensurePodman } = require('./install-podman.js');
const { ensurePython } = require('../../../scripts/install-python.js');
const { CloudflaredInstaller } = require('../../../scripts/install-cloudflared.js');
const { ensureProviderModules } = require('../../../scripts/install-provider-modules.js');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

/**
 * AfterPack hook for electron-builder
 * @param {Object} context - The electron-builder context
 */
module.exports = async function afterPack(context) {
  console.log('🔧 Running afterPack hook...');
  console.log(`📁 App path: ${context.appOutDir}`);
  console.log(`🎯 Platform: ${context.electronPlatformName}`);

  try {
    // Run CLI installation
    console.log('📦 Installing CLI...');
    await installCLI();

    // Ensure Python runtime is available for bundled tooling
    console.log('📦 Ensuring Python runtime...');
    if (typeof ensurePython === 'function') {
      const pythonReady = await ensurePython({ logPrefix: '[PythonInstaller:afterPack]' });
      if (pythonReady) {
        console.log('✅ Python runtime ensured');
      } else {
        console.warn('⚠️  Python installation skipped or failed during packaging');
      }
    } else {
      console.warn('⚠️  Python installer export missing during packaging step');
    }

    console.log('📦 Ensuring Podman runtime...');
    const podmanReady = await ensurePodman({ logPrefix: '[PodmanInstaller:afterPack]' });

    if (podmanReady) {
      console.log('✅ Podman runtime ensured');
    } else {
      console.warn('⚠️  Podman installation skipped or failed during packaging');
    }

    // Install cloudflared for tunnel support
    console.log('📦 Installing cloudflared...');
    const installer = new CloudflaredInstaller();
    const success = await installer.install();

    if (success) {
      console.log('✅ Cloudflared installed successfully');
    } else {
      console.warn('⚠️  Cloudflared installation failed, but continuing build');
    }

    // Install provider modules (Claude, Codex) to ~/.aglit-ai/provider-modules
    console.log('📦 Installing provider modules...');
    const providerSuccess = await ensureProviderModules({
      logPrefix: '[ProviderInstaller:afterPack]',
    });
    if (providerSuccess) {
      console.log('✅ Provider modules installed successfully');
    } else {
      console.warn('⚠️  Provider modules installation failed, but continuing build');
    }

    // Skip re-signing on macOS - electron-builder handles proper code signing
    // Re-signing with ad-hoc would break notarization
    if (process.platform === 'darwin') {
      console.log('✅ Skipping ad-hoc re-sign (electron-builder handles proper signing)');
    }

    // Remove problematic vendor directories that cause notarization issues
    if (context.electronPlatformName === 'darwin') {
      console.log('🧹 Cleaning up problematic vendor directories...');
      const appPath = path.join(
        context.appOutDir,
        `${context.packager.appInfo.productFilename}.app`
      );
      const vendorDirs = [
        path.join(
          appPath,
          'Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-code/vendor'
        ),
        path.join(
          appPath,
          'Contents/Resources/app.asar.unpacked/node_modules/@openai/codex/vendor'
        ),
      ];

      for (const dir of vendorDirs) {
        if (fs.existsSync(dir)) {
          console.log(`  🗑️  Removing: ${dir}`);
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }
      console.log('✅ Vendor cleanup completed');
    }

    console.log('✅ AfterPack completed successfully');
  } catch (error) {
    console.warn('⚠️  AfterPack warning:', error.message);
    if (error && error.code === 'CODESIGN_FAILED') {
      throw error;
    }
    // Don't fail the build for installation issues
  }
};
