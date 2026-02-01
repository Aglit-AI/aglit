#!/usr/bin/env node

/**
 * Ensures sharp works correctly in both dev and production.
 *
 * Problem: pnpm hoists @img/sharp-libvips-* to the workspace root, but sharp
 * looks for it relative to @img/sharp-darwin-arm64. This causes "Library not loaded"
 * errors for libvips-cpp.*.dylib.
 *
 * Solution: Create a symlink from where sharp expects libvips to where pnpm put it.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const LOG_PREFIX = '[fix-sharp]';
const log = msg => console.log(`${LOG_PREFIX} ${msg}`);
const warn = msg => console.warn(`${LOG_PREFIX} ⚠️  ${msg}`);
const error = msg => console.error(`${LOG_PREFIX} ❌ ${msg}`);

function tryLoadSharp() {
  try {
    // Clear require cache to get fresh load
    const sharpPath = require.resolve('sharp');
    delete require.cache[sharpPath];
    Object.keys(require.cache).forEach(key => {
      if (key.includes('sharp')) {
        delete require.cache[key];
      }
    });

    require('sharp');
    return { success: true };
  } catch (err) {
    return { success: false, error: err };
  }
}

function getPlatformInfo() {
  const platform = process.platform;
  const arch = process.arch;

  if (platform === 'darwin') {
    return {
      sharpPkg: arch === 'arm64' ? '@img/sharp-darwin-arm64' : '@img/sharp-darwin-x64',
      libvipsPkg:
        arch === 'arm64' ? '@img/sharp-libvips-darwin-arm64' : '@img/sharp-libvips-darwin-x64',
    };
  } else if (platform === 'linux') {
    return {
      sharpPkg: arch === 'arm64' ? '@img/sharp-linux-arm64' : '@img/sharp-linux-x64',
      libvipsPkg:
        arch === 'arm64' ? '@img/sharp-libvips-linux-arm64' : '@img/sharp-libvips-linux-x64',
    };
  } else if (platform === 'win32') {
    return {
      sharpPkg: arch === 'arm64' ? '@img/sharp-win32-arm64' : '@img/sharp-win32-x64',
      libvipsPkg:
        arch === 'arm64' ? '@img/sharp-libvips-win32-arm64' : '@img/sharp-libvips-win32-x64',
    };
  }

  return null;
}

function findPackage(pkgName, searchPaths) {
  for (const searchPath of searchPaths) {
    try {
      const pkgJsonPath = require.resolve(`${pkgName}/package.json`, { paths: [searchPath] });
      return path.dirname(pkgJsonPath);
    } catch {
      // Continue searching
    }
  }
  return null;
}

function createLibvipsSymlink() {
  const platformInfo = getPlatformInfo();
  if (!platformInfo) {
    warn(`Unsupported platform: ${process.platform}/${process.arch}`);
    return false;
  }

  const { sharpPkg, libvipsPkg } = platformInfo;
  const desktopAppDir = path.join(__dirname, '..');
  const workspaceRoot = path.join(__dirname, '..', '..', '..');

  // Specific locations to check
  const localNodeModules = path.join(desktopAppDir, 'node_modules');
  const rootNodeModules = path.join(workspaceRoot, 'node_modules');

  // Check both local and root node_modules for sharp's platform package
  const localSharpPath = path.join(localNodeModules, '@img', path.basename(sharpPkg));
  const rootSharpPath = path.join(rootNodeModules, '@img', path.basename(sharpPkg));

  let sharpPkgPath = null;
  if (fs.existsSync(localSharpPath)) {
    sharpPkgPath = localSharpPath;
  } else if (fs.existsSync(rootSharpPath)) {
    sharpPkgPath = rootSharpPath;
  }

  if (!sharpPkgPath) {
    warn(`Could not find ${sharpPkg} in local or root node_modules`);
    return false;
  }

  // Check both locations for libvips
  const localLibvipsPath = path.join(localNodeModules, '@img', path.basename(libvipsPkg));
  const rootLibvipsPath = path.join(rootNodeModules, '@img', path.basename(libvipsPkg));

  let libvipsPkgPath = null;
  if (fs.existsSync(localLibvipsPath)) {
    libvipsPkgPath = localLibvipsPath;
  } else if (fs.existsSync(rootLibvipsPath)) {
    libvipsPkgPath = rootLibvipsPath;
  }

  if (!libvipsPkgPath) {
    warn(`Could not find ${libvipsPkg} in local or root node_modules`);
    return false;
  }

  log(`Found ${sharpPkg} at: ${sharpPkgPath}`);
  log(`Found ${libvipsPkg} at: ${libvipsPkgPath}`);

  // Sharp looks for libvips relative to its location
  // If sharp is in local node_modules but libvips is at root, we need a symlink
  const sharpParent = path.dirname(sharpPkgPath);
  const libvipsPkgName = path.basename(libvipsPkgPath);
  const expectedLocation = path.join(sharpParent, libvipsPkgName);

  // If libvips is already in the same @img folder as sharp, we're good
  if (fs.existsSync(expectedLocation)) {
    const stats = fs.lstatSync(expectedLocation);
    if (stats.isSymbolicLink()) {
      const target = fs.readlinkSync(expectedLocation);
      const resolvedTarget = path.resolve(sharpParent, target);
      if (resolvedTarget === libvipsPkgPath) {
        log(`Symlink already correct: ${expectedLocation} -> ${target}`);
        return true;
      }
      // Wrong target, remove and recreate
      log(`Removing incorrect symlink: ${expectedLocation}`);
      fs.unlinkSync(expectedLocation);
    } else if (stats.isDirectory()) {
      // It's a real directory, that's fine
      log(`${libvipsPkgName} already exists as directory at ${expectedLocation}`);
      return true;
    }
  }

  // Create the symlink
  try {
    const relativePath = path.relative(sharpParent, libvipsPkgPath);
    fs.symlinkSync(relativePath, expectedLocation, 'dir');
    log(`Created symlink: ${expectedLocation} -> ${relativePath}`);
    return true;
  } catch (symlinkErr) {
    error(`Failed to create symlink: ${symlinkErr.message}`);
    return false;
  }
}

function syncSharpVendorDlls(sharpPkgPath) {
  if (process.platform !== 'win32') {
    return false;
  }

  const vendorDir = path.join(sharpPkgPath, 'vendor');
  const releaseDir = path.join(sharpPkgPath, 'build', 'Release');
  if (!fs.existsSync(vendorDir) || !fs.existsSync(releaseDir)) {
    return false;
  }

  const platformDir = process.arch === 'arm64' ? 'win32-arm64' : 'win32-x64';
  let copied = 0;

  const versions = fs
    .readdirSync(vendorDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory());
  for (const version of versions) {
    const libDir = path.join(vendorDir, version.name, platformDir, 'lib');
    if (!fs.existsSync(libDir)) {
      continue;
    }

    const dlls = fs.readdirSync(libDir).filter(file => file.toLowerCase().endsWith('.dll'));
    for (const dll of dlls) {
      const src = path.join(libDir, dll);
      const dest = path.join(releaseDir, dll);
      if (!fs.existsSync(dest)) {
        fs.copyFileSync(src, dest);
        copied += 1;
      }
    }
  }

  if (copied > 0) {
    log(`Copied ${copied} vendored libvips DLLs into ${releaseDir}`);
    return true;
  }

  return false;
}

function syncNestedSharpVendorDlls() {
  if (process.platform !== 'win32') {
    return;
  }

  const desktopAppDir = path.join(__dirname, '..');
  const workspaceRoot = path.join(__dirname, '..', '..', '..');
  const searchRoots = [
    path.join(desktopAppDir, 'node_modules'),
    path.join(workspaceRoot, 'node_modules'),
  ];

  for (const root of searchRoots) {
    const nestedSharpPath = path.join(root, '@xenova', 'transformers', 'node_modules', 'sharp');
    if (fs.existsSync(nestedSharpPath)) {
      syncSharpVendorDlls(nestedSharpPath);
      return;
    }
  }
}

function reinstallSharp() {
  log('Attempting to reinstall sharp...');
  try {
    // Just add sharp - pnpm will handle if it's already there
    execSync('pnpm add sharp', {
      cwd: path.join(__dirname, '..'),
      stdio: 'inherit',
    });
    return true;
  } catch (err) {
    error(`Failed to reinstall sharp: ${err.message}`);
    return false;
  }
}

function main() {
  syncNestedSharpVendorDlls();

  // First, try loading sharp
  const initialResult = tryLoadSharp();
  if (initialResult.success) {
    log('✅ Sharp loaded successfully');
    return;
  }

  log(`Sharp failed to load: ${initialResult.error.message}`);

  // Check if it's the libvips issue
  if (
    initialResult.error.message.includes('libvips') ||
    initialResult.error.message.includes('Library not loaded')
  ) {
    log('Attempting to fix libvips symlink...');

    if (createLibvipsSymlink()) {
      // Try loading again
      const retryResult = tryLoadSharp();
      if (retryResult.success) {
        log('✅ Sharp loaded successfully after symlink fix');
        return;
      }
      warn(`Sharp still fails after symlink fix: ${retryResult.error.message}`);
    }
  }

  // If we're in CI or non-interactive, don't try to reinstall
  if (process.env.CI || process.env.AGLIT_SKIP_SHARP_REINSTALL) {
    error('Sharp is broken. Run: pnpm remove sharp && pnpm add sharp');
    process.exit(1);
  }

  // Last resort: reinstall
  if (reinstallSharp()) {
    const finalResult = tryLoadSharp();
    if (finalResult.success) {
      log('✅ Sharp loaded successfully after reinstall');
      return;
    }
    error(`Sharp still broken after reinstall: ${finalResult.error.message}`);
  }

  error('Failed to fix sharp. Manual intervention required.');
  process.exit(1);
}

if (require.main === module) {
  main();
}

module.exports = { tryLoadSharp, createLibvipsSymlink };
