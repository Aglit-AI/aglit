#!/usr/bin/env node

/**
 * Electron builder beforePack hook
 * - Validates dist assets before packaging
 * - Fixes monorepo issues with missing LICENSE files
 */

const fs = require('fs');
const path = require('path');
const { validateDistAssets } = require('./validate-dist-assets');
const { validateMainFile } = require('./validate-electron-main-bundle');

module.exports = async function beforePack(context) {
  console.log('🔧 Running beforePack hook...');

  // CRITICAL: Validate dist assets match index.html before packaging
  // This prevents shipping builds with mismatched/stale assets
  const distPath = path.join(__dirname, '..', 'dist');
  console.log('🔍 Validating dist assets before packaging...');
  try {
    validateDistAssets(distPath);
  } catch (error) {
    console.error('\n❌ PACKAGING ABORTED: Asset validation failed');
    console.error(error.message);
    console.error('\nTo fix this, run:');
    console.error('  pnpm run clean:dist && pnpm run build:ui\n');
    process.exit(1);
  }

  if (process.platform === 'darwin' && process.env.AGLIT_DISABLE_SPARKLE !== '1') {
    try {
      console.log('✨ Ensuring Sparkle tools are available...');
      const { ensureSparkleTools } = require('./ensure-sparkle-cli');
      ensureSparkleTools();
    } catch (error) {
      console.error('\n❌ PACKAGING ABORTED: Sparkle tools setup failed');
      console.error(error.message || error);
      process.exit(1);
    }
  }

  // Ensure the Electron main bundle isn't truncated before packaging
  const mainPath = path.join(
    __dirname,
    '..',
    'dist-electron',
    'desktop-app',
    'electron',
    'main.js'
  );
  try {
    validateMainFile(mainPath);
    console.log('✅ Electron main bundle passed syntax validation');
  } catch (error) {
    console.error('\n❌ PACKAGING ABORTED: Electron main bundle is invalid');
    console.error(error.message);
    console.error('\nTo fix this, run:');
    console.error('  pnpm run build:electron\n');
    process.exit(1);
  }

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

  // Copy @img packages (sharp native bindings) from root node_modules
  // pnpm hoists these to root, but electron-builder only packages local node_modules
  console.log('📦 Copying @img packages (sharp native bindings)...');
  const imgDir = path.join(packageNodeModules, '@img');
  if (!fs.existsSync(imgDir)) {
    fs.mkdirSync(imgDir, { recursive: true });
  }

  const rootImgDir = path.join(projectRoot, 'node_modules', '@img');
  if (fs.existsSync(rootImgDir)) {
    const imgPackages = fs.readdirSync(rootImgDir);
    for (const pkg of imgPackages) {
      const sourcePkg = path.join(rootImgDir, pkg);
      const targetPkg = path.join(imgDir, pkg);

      // Skip if already exists (not a symlink)
      if (fs.existsSync(targetPkg)) {
        const stats = fs.lstatSync(targetPkg);
        if (!stats.isSymbolicLink()) {
          console.log(`  ✅ @img/${pkg} already exists`);
          continue;
        }
        // Remove symlink, we need real files for packaging
        fs.unlinkSync(targetPkg);
      }

      console.log(`  Copying @img/${pkg}...`);
      copyRecursive(sourcePkg, targetPkg);
      console.log(`  ✅ Copied @img/${pkg}`);
    }
  } else {
    console.warn('  ⚠️  @img packages not found in root node_modules');
  }

  if (process.platform === 'win32') {
    syncTransformersSharpDlls({ packageNodeModules, projectRoot });
  }

  // Copy cloudflared package from root node_modules
  // pnpm hoists this to root, but electron-builder expects it in local node_modules
  console.log('📦 Copying cloudflared package...');
  const cloudflaredSource = path.join(projectRoot, 'node_modules', 'cloudflared');
  const cloudflaredTarget = path.join(packageNodeModules, 'cloudflared');

  if (fs.existsSync(cloudflaredSource)) {
    // Skip if already exists (not a symlink)
    if (fs.existsSync(cloudflaredTarget)) {
      const stats = fs.lstatSync(cloudflaredTarget);
      if (!stats.isSymbolicLink()) {
        console.log('  ✅ cloudflared already exists');
      } else {
        // Remove symlink, we need real files for packaging
        fs.unlinkSync(cloudflaredTarget);
        copyRecursive(cloudflaredSource, cloudflaredTarget);
        console.log('  ✅ Copied cloudflared');
      }
    } else {
      copyRecursive(cloudflaredSource, cloudflaredTarget);
      console.log('  ✅ Copied cloudflared');
    }
  } else {
    console.warn('  ⚠️  cloudflared not found in root node_modules');
  }

  // Bundle Python virtual environments for the target platform
  console.log('📦 Bundling Python virtual environments...');
  const platform = context.electronPlatformName; // darwin, win32, linux
  try {
    const { spawnSync } = require('child_process');
    const bundleScript = path.join(__dirname, 'bundle-python-venvs.js');
    const result = spawnSync('node', [bundleScript, '--platform', platform], {
      stdio: 'inherit',
      cwd: path.join(__dirname, '..'),
    });
    if (result.status !== 0) {
      console.warn('⚠️  Python venv bundling failed, continuing without bundled venvs');
    }
  } catch (error) {
    console.warn('⚠️  Python venv bundling error:', error.message);
  }

  // Explicitly copy python-standalone to resources (electron-builder struggles with symlinks)
  console.log('📦 Copying Python standalone runtime...');
  const pythonStandaloneSrc = path.join(__dirname, '..', 'resources', 'python-standalone');
  const pythonStandaloneDest = path.join(
    __dirname,
    '..',
    'resources',
    'python-standalone-packaged'
  );
  if (fs.existsSync(pythonStandaloneSrc)) {
    // Copy with symlink preservation
    copyRecursiveWithSymlinks(pythonStandaloneSrc, pythonStandaloneDest);
    console.log('  ✅ Copied python-standalone for packaging');
  } else {
    console.warn('  ⚠️  python-standalone not found, venvs may not work in packaged app');
  }

  // Bundle Kokoro MLX models if available
  console.log('📦 Bundling Kokoro MLX models...');
  try {
    const { spawnSync } = require('child_process');
    const bundleScript = path.join(__dirname, 'bundle-kokoro-mlx-models.js');
    const result = spawnSync('node', [bundleScript], {
      stdio: 'inherit',
      cwd: path.join(__dirname, '..'),
    });
    if (result.status !== 0) {
      console.warn('⚠️  Kokoro MLX model bundling failed, continuing without bundled models');
    }
  } catch (error) {
    console.warn('⚠️  Kokoro MLX model bundling error:', error.message);
  }

  console.log('✅ beforePack completed');
};

function syncTransformersSharpDlls({ packageNodeModules, projectRoot }) {
  const roots = [packageNodeModules, path.join(projectRoot, 'node_modules')];
  const platformDir = process.arch === 'arm64' ? 'win32-arm64' : 'win32-x64';

  for (const root of roots) {
    const sharpDir = path.join(root, '@xenova', 'transformers', 'node_modules', 'sharp');
    const vendorDir = path.join(sharpDir, 'vendor');
    const releaseDir = path.join(sharpDir, 'build', 'Release');

    if (!fs.existsSync(vendorDir) || !fs.existsSync(releaseDir)) {
      continue;
    }

    const versions = fs
      .readdirSync(vendorDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory());
    let copied = 0;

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
      console.log(`  ✅ Copied ${copied} libvips DLLs for transformers sharp`);
    }

    return;
  }
}

// Helper function to copy directories recursively with symlink support
function copyRecursiveWithSymlinks(src, dest) {
  // Remove existing destination to ensure clean copy
  if (fs.existsSync(dest)) {
    fs.rmSync(dest, { recursive: true, force: true });
  }

  fs.mkdirSync(dest, { recursive: true });

  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isSymbolicLink()) {
      // Copy symlink as symlink (preserving relative target)
      const linkTarget = fs.readlinkSync(srcPath);
      fs.symlinkSync(linkTarget, destPath);
    } else if (entry.isDirectory()) {
      copyRecursiveWithSymlinks(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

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
