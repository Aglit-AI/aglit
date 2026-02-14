#!/usr/bin/env node

/**
 * Fix node-pty Debug symlink for development mode
 *
 * node-pty in development mode looks for build/Debug/pty.node
 * but electron-rebuild only creates build/Release/pty.node
 *
 * This script creates a Debug -> Release symlink so development mode works.
 */

const fs = require('fs');
const path = require('path');

function resolveNodePtyPackagePath() {
  const searchPaths = [
    path.join(__dirname, '..'), // packages/desktop-app
    path.join(__dirname, '../../../'), // monorepo root (legacy location)
  ];

  try {
    const pkgPath = require.resolve('node-pty/package.json', { paths: searchPaths });
    return path.dirname(pkgPath);
  } catch (error) {
    // Fallback to manual locations in case require.resolve fails.
    for (const basePath of searchPaths) {
      const manualPkgPath = path.join(basePath, 'node_modules', 'node-pty', 'package.json');
      if (fs.existsSync(manualPkgPath)) {
        return path.dirname(manualPkgPath);
      }
    }
  }

  return null;
}

const nodePtyPackagePath = resolveNodePtyPackagePath();

if (!nodePtyPackagePath) {
  console.log('ℹ️  [fix-node-pty] node-pty not found; skipping fixes');
  process.exit(0);
}

const nodePtyBuildPath = path.join(nodePtyPackagePath, 'build');
const debugPath = path.join(nodePtyBuildPath, 'Debug');
const releasePath = path.join(nodePtyBuildPath, 'Release');
const ptyNodePath = path.join(releasePath, 'pty.node');

function ensureExecutable(filePath, label) {
  if (!fs.existsSync(filePath)) {
    return false;
  }
  try {
    const stats = fs.statSync(filePath);
    const nextMode = stats.mode | 0o111;
    if ((stats.mode & 0o111) !== 0o111) {
      fs.chmodSync(filePath, nextMode);
      console.log(`✅ [fix-node-pty] Added execute permission to ${label}`);
    }
    return true;
  } catch (error) {
    console.warn(`⚠️  [fix-node-pty] Failed to set executable bit on ${label}:`, error.message);
    return false;
  }
}

try {
  // Ensure helper binaries are executable for node-pty prebuild/runtime loading.
  const prebuildDir = path.join(
    nodePtyPackagePath,
    'prebuilds',
    `${process.platform}-${process.arch}`
  );
  const prebuildSpawnHelper = path.join(prebuildDir, 'spawn-helper');
  const releaseSpawnHelper = path.join(releasePath, 'spawn-helper');

  const fixedAnySpawnHelper =
    ensureExecutable(
      prebuildSpawnHelper,
      `prebuild spawn-helper (${process.platform}-${process.arch})`
    ) || ensureExecutable(releaseSpawnHelper, 'Release spawn-helper');

  if (!fixedAnySpawnHelper && process.platform !== 'win32') {
    console.log('⚠️  [fix-node-pty] spawn-helper not found; node-pty may fail to spawn terminals');
  }

  // Setup Debug -> Release symlink when rebuilt native binary exists.
  if (!fs.existsSync(releasePath) || !fs.existsSync(ptyNodePath)) {
    console.log('ℹ️  [fix-node-pty] Release pty.node not found; skipping Debug symlink setup');
  } else {
    if (fs.existsSync(debugPath)) {
      const stats = fs.lstatSync(debugPath);
      if (stats.isSymbolicLink()) {
        fs.unlinkSync(debugPath);
        console.log('🗑️  [fix-node-pty] Removed old Debug symlink');
      } else if (stats.isDirectory()) {
        // If it's a real directory, don't touch it
        console.log('✅ [fix-node-pty] Debug directory already exists (not a symlink), keeping it');
        process.exit(0);
      }
    }

    // Create Debug -> Release symlink
    fs.symlinkSync('Release', debugPath, 'dir');
    console.log('✅ [fix-node-pty] Created Debug -> Release symlink for development mode');
  }
} catch (error) {
  console.error('❌ [fix-node-pty] Failed to apply node-pty startup fixes:', error.message);
  // Don't fail startup if these fixes fail
  process.exit(0);
}
