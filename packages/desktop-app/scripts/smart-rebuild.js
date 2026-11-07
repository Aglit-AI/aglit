#!/usr/bin/env node

/**
 * Smart electron-rebuild that skips if native modules haven't changed.
 * Caches a hash of native module versions to avoid unnecessary rebuilds.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');
const { publicMacCompilerPolicy, publicWindowsCompilerPolicy } = require('./rebuild-native');

const CACHE_FILE = path.join(__dirname, '..', 'node_modules', '.rebuild-cache.json');
const NATIVE_MODULES = ['better-sqlite3', 'sharp', '@hurdlegroup/robotjs'];

function getModuleVersion(moduleName, resolveFromProject = false) {
  try {
    const pkgPath = resolveFromProject
      ? require.resolve(moduleName + '/package.json', { paths: [path.join(__dirname, '..')] })
      : path.join(__dirname, '..', 'node_modules', moduleName, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      return pkg.version;
    }
  } catch {
    // Ignore
  }
  return 'unknown';
}

function getElectronVersion() {
  try {
    const pkgPath = path.join(__dirname, '..', 'node_modules', 'electron', 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      return pkg.version;
    }
  } catch {
    // Ignore
  }
  return 'unknown';
}

function getCurrentHash() {
  const versions = {
    electron: getElectronVersion(),
    modules: {},
  };

  const compilerPolicy = publicMacCompilerPolicy();
  if (compilerPolicy) {
    versions.publicMacCompiler = compilerPolicy.cacheKey;
    versions.modules.gl = getModuleVersion('gl', true);
  }

  const windowsCompilerPolicy = publicWindowsCompilerPolicy();
  if (windowsCompilerPolicy) versions.publicWindowsCompiler = windowsCompilerPolicy.cacheKey;

  for (const mod of NATIVE_MODULES) {
    versions.modules[mod] = getModuleVersion(mod);
  }

  const hash = crypto.createHash('md5').update(JSON.stringify(versions)).digest('hex');
  return { hash, versions };
}

function getCachedHash() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    }
  } catch {
    // Ignore
  }
  return null;
}

function saveCachedHash(data) {
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2));
  } catch {
    // Ignore
  }
}

function runRebuild() {
  console.log('🔧 Running electron-rebuild...');
  execSync('node scripts/rebuild-native.js', {
    cwd: path.join(__dirname, '..'),
    stdio: 'inherit',
  });
}

function main() {
  const forceRebuild = process.argv.includes('--force') || process.argv.includes('-f');

  const current = getCurrentHash();
  const cached = getCachedHash();

  if (forceRebuild) {
    console.log('⚡ Force rebuild requested');
    runRebuild();
    saveCachedHash(current);
    return;
  }

  if (cached && cached.hash === current.hash) {
    console.log('✅ Native modules unchanged, skipping rebuild');
    console.log(`   Electron: ${current.versions.electron}`);
    for (const [mod, ver] of Object.entries(current.versions.modules)) {
      console.log(`   ${mod}: ${ver}`);
    }

    return;
  }

  if (cached) {
    console.log('📦 Native module versions changed:');
    if (cached.versions.electron !== current.versions.electron) {
      console.log(`   Electron: ${cached.versions.electron} → ${current.versions.electron}`);
    }
    for (const mod of NATIVE_MODULES) {
      const oldVer = cached.versions.modules[mod];
      const newVer = current.versions.modules[mod];
      if (oldVer !== newVer) {
        console.log(`   ${mod}: ${oldVer} → ${newVer}`);
      }
    }
  } else {
    console.log('📦 No rebuild cache found, running initial rebuild');
  }

  runRebuild();
  saveCachedHash(current);
}

main();
