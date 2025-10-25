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

  // Copy @aglit-ai packages to node_modules for MCP server
  console.log('📦 Copying @aglit-ai packages to node_modules...');
  const aglitAiDir = path.join(packageNodeModules, '@aglit-ai');
  if (!fs.existsSync(aglitAiDir)) {
    fs.mkdirSync(aglitAiDir, { recursive: true });
  }

  const aglitAiPackages = ['types', 'crypto'];
  for (const pkg of aglitAiPackages) {
    const sourcePkg = path.join(projectRoot, 'packages', pkg);
    const targetPkg = path.join(aglitAiDir, pkg);

    if (fs.existsSync(sourcePkg)) {
      console.log(`  Copying @aglit-ai/${pkg}...`);

      // Copy the entire package directory
      copyRecursive(sourcePkg, targetPkg);

      console.log(`  ✅ Copied @aglit-ai/${pkg}`);
    } else {
      console.warn(`  ⚠️  @aglit-ai/${pkg} not found at ${sourcePkg}`);
    }
  }

  console.log('✅ beforePack completed');
};

// Helper function to copy directories recursively
function copyRecursive(src, dest) {
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(dest, { recursive: true });
  }

  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    // Skip node_modules and other unwanted directories
    if (entry.name === 'node_modules' || entry.name === '.git') {
      continue;
    }

    if (entry.isDirectory()) {
      copyRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}
