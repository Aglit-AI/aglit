#!/usr/bin/env node

/**
 * Electron builder afterPack hook
 * This runs after packaging to perform post-processing tasks
 */

const { installCLI } = require('./install-cli.js');
const { CloudflaredInstaller } = require('../../../scripts/install-cloudflared.js');
const path = require('path');
const fs = require('fs');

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

    // Install cloudflared for tunnel support
    console.log('📦 Installing cloudflared...');
    const installer = new CloudflaredInstaller();
    const success = await installer.install();

    if (success) {
      console.log('✅ Cloudflared installed successfully');
    } else {
      console.warn('⚠️  Cloudflared installation failed, but continuing build');
    }

    console.log('✅ AfterPack completed successfully');
  } catch (error) {
    console.warn('⚠️  AfterPack warning:', error.message);
    // Don't fail the build for installation issues
  }
};