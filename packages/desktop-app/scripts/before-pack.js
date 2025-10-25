#!/usr/bin/env node

/**
 * Electron builder beforePack hook
 * Fixes monorepo issues with missing LICENSE files
 */

const fs = require('fs');
const path = require('path');

module.exports = async function beforePack(context) {
  console.log('🔧 Running beforePack hook...');

  // Fix node-pty LICENSE missing in monorepo
  const projectRoot = path.join(__dirname, '..', '..', '..');
  const nodePtyLicense = path.join(projectRoot, 'node_modules', 'node-pty', 'LICENSE');
  const packageNodeModules = path.join(__dirname, '..', 'node_modules');

  if (fs.existsSync(nodePtyLicense)) {
    // Ensure node_modules/node-pty exists in package directory
    const targetDir = path.join(packageNodeModules, 'node-pty');
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const targetLicense = path.join(targetDir, 'LICENSE');
    if (!fs.existsSync(targetLicense)) {
      console.log('📄 Copying node-pty LICENSE to fix monorepo issue...');
      fs.copyFileSync(nodePtyLicense, targetLicense);
      console.log('✅ LICENSE file copied');
    }
  }

  console.log('✅ beforePack completed');
};
