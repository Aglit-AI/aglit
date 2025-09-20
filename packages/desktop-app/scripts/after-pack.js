#!/usr/bin/env node

/**
 * Electron builder afterPack hook
 * This runs after packaging to perform post-processing tasks
 */

const { installCLI } = require('./install-cli.js');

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
    console.log('✅ AfterPack completed successfully');
  } catch (error) {
    console.warn('⚠️  AfterPack warning:', error.message);
    // Don't fail the build for CLI installation issues
  }
};