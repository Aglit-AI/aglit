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
    desktopPkg.dependencies?.electron;

  if (!rawVersion) {
    throw new Error('Electron version is missing from packages/desktop-app/package.json');
  }

  const electronVersion = String(rawVersion).replace(/^[^0-9]+/, '');

  console.log('🔧 [rebuild-native] Rebuilding native modules for Electron');
  console.log(`   • electron version: ${electronVersion}`);
  console.log(`   • architecture: ${process.arch}`);

  // node-pty 1.1+, better-sqlite3 13+, and sharp ship N-API prebuilds.
  // Rebuilding node-pty would also pick up provider CLIs' optional legacy
  // copies, which do not compile against Electron 43's V8 headers. Keytar and
  // headless-gl remain ABI-bound and must be rebuilt for the selected Electron.
  const onlyModules = ['@github/keytar', '@hurdlegroup/robotjs', 'gl'];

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
