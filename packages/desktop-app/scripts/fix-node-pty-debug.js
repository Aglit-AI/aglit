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

function resolveNodePtyBuildPath() {
  const searchPaths = [
    path.join(__dirname, '..'), // packages/desktop-app
    path.join(__dirname, '../../../'), // monorepo root (legacy location)
  ];

  try {
    const pkgPath = require.resolve('node-pty/package.json', { paths: searchPaths });
    return path.join(path.dirname(pkgPath), 'build');
  } catch (error) {
    // Fallback to manual locations in case require.resolve fails (shouldn't happen in pnpm)
    for (const basePath of searchPaths) {
      const manualPath = path.join(basePath, 'node_modules', 'node-pty', 'build');
      if (fs.existsSync(manualPath)) {
        return manualPath;
      }
    }
  }

  return null;
}

const nodePtyBuildPath = resolveNodePtyBuildPath();

if (!nodePtyBuildPath) {
  console.log('ℹ️  [fix-node-pty] node-pty not found; skipping Debug symlink setup');
  process.exit(0);
}

const debugPath = path.join(nodePtyBuildPath, 'Debug');
const releasePath = path.join(nodePtyBuildPath, 'Release');
const ptyNodePath = path.join(releasePath, 'pty.node');

try {
  // Check if Release directory exists
  if (!fs.existsSync(releasePath)) {
    console.log('⚠️  [fix-node-pty] Release directory not found, run pnpm run rebuild');
    process.exit(0);
  }

  // Check if pty.node exists
  if (!fs.existsSync(ptyNodePath)) {
    console.log('⚠️  [fix-node-pty] pty.node not found, run pnpm run rebuild');
    process.exit(0);
  }

  // Remove existing Debug directory or symlink if it exists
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
} catch (error) {
  console.error('❌ [fix-node-pty] Failed to create Debug symlink:', error.message);
  // Don't fail the build if symlink creation fails
  process.exit(0);
}
