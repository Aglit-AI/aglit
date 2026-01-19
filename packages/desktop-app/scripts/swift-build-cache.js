#!/usr/bin/env node

/**
 * Shared utility for caching Swift builds.
 * Checks if a rebuild is needed by comparing source file mtimes to binary mtime.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

/**
 * Get the newest mtime of all Swift source files in a directory.
 * @param {string} sourceDir - The Swift package source directory
 * @returns {number} - The newest mtime in milliseconds
 */
function getNewestSourceMtime(sourceDir) {
  let newestMtime = 0;

  // Check Package.swift
  const packageSwift = path.join(sourceDir, 'Package.swift');
  if (fs.existsSync(packageSwift)) {
    newestMtime = Math.max(newestMtime, fs.statSync(packageSwift).mtimeMs);
  }

  // Check all Swift files in Sources/
  const sourcesDir = path.join(sourceDir, 'Sources');
  if (fs.existsSync(sourcesDir)) {
    const findResult = spawnSync('find', [sourcesDir, '-name', '*.swift', '-type', 'f'], {
      encoding: 'utf8',
    });
    if (findResult.status === 0 && findResult.stdout) {
      const files = findResult.stdout.trim().split('\n').filter(Boolean);
      for (const file of files) {
        try {
          newestMtime = Math.max(newestMtime, fs.statSync(file).mtimeMs);
        } catch {
          // File may have been deleted
        }
      }
    }
  }

  return newestMtime;
}

/**
 * Check if a Swift binary needs to be rebuilt.
 * @param {string} binaryPath - Path to the compiled binary
 * @param {string} sourceDir - The Swift package source directory
 * @param {string} helperName - Name for logging
 * @returns {boolean} - True if rebuild is needed
 */
function needsRebuild(binaryPath, sourceDir, helperName) {
  // Always rebuild if binary doesn't exist
  if (!fs.existsSync(binaryPath)) {
    return true;
  }

  const binaryMtime = fs.statSync(binaryPath).mtimeMs;
  const sourceMtime = getNewestSourceMtime(sourceDir);

  if (sourceMtime > binaryMtime) {
    console.log(`[${helperName}] Source files changed, rebuilding...`);
    return true;
  }

  const binaryAge = Date.now() - binaryMtime;
  const ageStr = binaryAge < 60000
    ? `${Math.round(binaryAge / 1000)}s ago`
    : binaryAge < 3600000
      ? `${Math.round(binaryAge / 60000)}m ago`
      : `${Math.round(binaryAge / 3600000)}h ago`;

  console.log(`[${helperName}] ⚡ Binary up-to-date (built ${ageStr}), skipping rebuild`);
  return false;
}

/**
 * Force rebuild by passing --force flag
 */
function forceRebuild() {
  return process.argv.includes('--force') || process.env.AGLIT_FORCE_REBUILD === '1';
}

module.exports = { needsRebuild, forceRebuild, getNewestSourceMtime };
