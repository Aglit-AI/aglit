#!/usr/bin/env node

/**
 * Clean all build caches for a fresh rebuild.
 *
 * Clears:
 * - Python venv bundles (resources/python-venvs/)
 * - Swift build artifacts (native/<module>/.build/)
 * - Node modules cache (node_modules/.cache/)
 * - Dist directories (dist, dist-dev, dist-electron)
 *
 * Usage:
 *   pnpm run clean          # Clean common caches (safe default)
 *   pnpm run clean --swift  # Clean only Swift build caches
 *   pnpm run clean --venvs  # Clean only Python venv bundles
 *   pnpm run clean --all    # Clean all caches, including venv bundles
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function log(msg) {
  console.log(`[clean] ${msg}`);
}

function rmDir(dir, label) {
  if (fs.existsSync(dir)) {
    const sizeBefore = getDirSize(dir);
    const sizeMB = (sizeBefore / 1024 / 1024).toFixed(1);
    fs.rmSync(dir, { recursive: true, force: true });
    log(`✓ ${label}: ${sizeMB} MB freed`);
    return sizeBefore;
  }
  return 0;
}

function getDirSize(dir) {
  try {
    const result = spawnSync('du', ['-sk', dir], { encoding: 'utf8' });
    if (result.status === 0) {
      const kb = parseInt(result.stdout.split('\t')[0], 10);
      return kb * 1024;
    }
  } catch {
    // Fallback
  }
  return 0;
}

function cleanSwiftBuilds() {
  log('Cleaning Swift build caches...');
  const nativeDir = path.join(ROOT, 'native');
  let totalFreed = 0;

  if (fs.existsSync(nativeDir)) {
    const subdirs = fs.readdirSync(nativeDir, { withFileTypes: true });
    for (const sub of subdirs) {
      if (sub.isDirectory()) {
        const buildDir = path.join(nativeDir, sub.name, '.build');
        totalFreed += rmDir(buildDir, `native/${sub.name}/.build`);
      }
    }
  }

  return totalFreed;
}

function cleanPythonVenvs() {
  log('Cleaning Python venv bundles...');
  const venvBundleDir = path.join(ROOT, 'resources', 'python-venvs');
  return rmDir(venvBundleDir, 'resources/python-venvs');
}

function cleanNodeCache() {
  log('Cleaning Node.js caches...');
  const cacheDir = path.join(ROOT, 'node_modules', '.cache');
  return rmDir(cacheDir, 'node_modules/.cache');
}

function cleanDist() {
  log('Cleaning dist directories...');
  let totalFreed = 0;

  totalFreed += rmDir(path.join(ROOT, 'dist'), 'dist');
  totalFreed += rmDir(path.join(ROOT, 'dist-dev'), 'dist-dev');
  totalFreed += rmDir(path.join(ROOT, 'dist-electron'), 'dist-electron');

  return totalFreed;
}

function main() {
  const args = process.argv.slice(2);
  const swiftOnly = args.includes('--swift');
  const venvsOnly = args.includes('--venvs');
  const distOnly = args.includes('--dist');
  const cleanAll = args.includes('--all');

  log('🧹 Cleaning build caches...\n');

  let totalFreed = 0;

  if (swiftOnly) {
    totalFreed += cleanSwiftBuilds();
  } else if (venvsOnly) {
    totalFreed += cleanPythonVenvs();
  } else if (distOnly) {
    totalFreed += cleanDist();
  } else if (cleanAll) {
    totalFreed += cleanSwiftBuilds();
    totalFreed += cleanPythonVenvs();
    totalFreed += cleanNodeCache();
    totalFreed += cleanDist();
  } else {
    // Safe default: keep bundled venv manifests so desktop dev can boot immediately.
    totalFreed += cleanSwiftBuilds();
    totalFreed += cleanNodeCache();
    totalFreed += cleanDist();
  }

  const totalMB = (totalFreed / 1024 / 1024).toFixed(1);
  log(`\n✨ Done! Freed ${totalMB} MB total`);
  log('Next build will rebuild all cached artifacts.');
}

main();
