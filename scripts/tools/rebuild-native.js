#!/usr/bin/env node

/**
 * Rebuild Electron native modules used during development.
 * Avoids the CLI wrapper bug by calling @electron/rebuild directly.
 */

const path = require('path');
const { rebuild } = require('@electron/rebuild');

async function main() {
  const projectRoot = path.resolve(__dirname, '..', '..');
  const desktopPkgPath = path.join(projectRoot, 'packages', 'desktop-app', 'package.json');
  const desktopPkg = require(desktopPkgPath);

  const rawVersion =
    process.env.ELECTRON_VERSION ||
    desktopPkg.devDependencies?.electron ||
    desktopPkg.dependencies?.electron ||
    '30.0.9';

  const electronVersion = String(rawVersion).replace(/^[^0-9]+/, '');

  console.log('🔧 [rebuild-native] Rebuilding native modules for Electron');
  console.log(`   • electron version: ${electronVersion}`);
  console.log(`   • architecture: ${process.arch}`);

  const onlyModules = ['better-sqlite3', 'node-pty', 'sharp'];

  await rebuild({
    buildPath: projectRoot,
    electronVersion,
    arch: process.arch,
    force: true,
    onlyModules,
  });

  console.log('✅ [rebuild-native] Electron rebuild complete');
}

main().catch(error => {
  console.error('❌ [rebuild-native] Failed to rebuild native modules:', error);
  process.exitCode = 1;
});
