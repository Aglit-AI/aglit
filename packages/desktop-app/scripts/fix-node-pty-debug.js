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

const nodePtyPath = path.join(__dirname, '../../../node_modules/node-pty/build');
const debugPath = path.join(nodePtyPath, 'Debug');
const releasePath = path.join(nodePtyPath, 'Release');
const ptyNodePath = path.join(releasePath, 'pty.node');

try {
  // Check if Release directory exists
  if (!fs.existsSync(releasePath)) {
    console.log('⚠️  [fix-node-pty] Release directory not found, run npm run rebuild');
    process.exit(0);
  }

  // Check if pty.node exists
  if (!fs.existsSync(ptyNodePath)) {
    console.log('⚠️  [fix-node-pty] pty.node not found, run npm run rebuild');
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
