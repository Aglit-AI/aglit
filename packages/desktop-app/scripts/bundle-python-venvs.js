#!/usr/bin/env node
/**
 * Bundle Python virtual environments for distribution with the app.
 *
 * This script:
 * 1. Downloads standalone Python (python-build-standalone) if not present
 * 2. Fixes venv symlinks to use bundled Python instead of system Python
 * 3. Compresses specified venvs into tar.gz archives
 * 4. Places them in resources/python-venvs/ for Electron to bundle
 * 5. Skips platform-specific venvs (e.g., kokoro-tts only on Windows)
 *
 * Usage:
 *   node scripts/bundle-python-venvs.js [--platform darwin|win32|linux]
 *
 * The bundled venvs are extracted at first run if not already present.
 */

const fs = require('fs');
const path = require('path');
const { execSync, spawnSync } = require('child_process');
const os = require('os');
const { bundlePython } = require('./bundle-python');

const ROOT = path.resolve(__dirname, '..');
const VENV_SOURCE = path.join(ROOT, 'python-venvs');
const BUNDLE_DEST = path.join(ROOT, 'resources', 'python-venvs');

// Venvs to bundle per platform
// null = all platforms, array = specific platforms only
const VENV_CONFIGS = {
  whisper: { platforms: null, description: 'Speech-to-text (STT)' },
  vision: { platforms: null, description: 'Screen understanding' },
  eventkit: { platforms: ['darwin'], description: 'Apple Calendar/Contacts' },
  'home-assistant': { platforms: null, description: 'Smart home' },
  'kokoro-tts': { platforms: ['win32'], description: 'Text-to-speech (Windows)' },
  // Optional venvs - not bundled by default
  // 'whisper-diarize-local': { platforms: null, description: 'Speaker diarization' },
};

function log(msg) {
  console.log(`[bundle-venvs] ${msg}`);
}

/**
 * Fix Python symlinks in a venv to use the bundled Python.
 *
 * The bundled app structure will be:
 * - Resources/python-standalone/python/bin/python3.11
 * - Resources/python-venvs/whisper/bin/python3 -> ../../python-standalone/python/bin/python3.11
 *
 * This function rewrites the symlinks to use relative paths to the bundled Python.
 */
function fixVenvPythonSymlinks(venvPath, platform) {
  const binDir = platform === 'win32'
    ? path.join(venvPath, 'Scripts')
    : path.join(venvPath, 'bin');

  if (!fs.existsSync(binDir)) {
    log(`  ⚠️  bin directory not found: ${binDir}`);
    return;
  }

  // Relative path from venv/bin to python-standalone/python/bin
  // Resources/python-venvs/whisper/bin -> Resources/python-standalone/python/bin
  const relativePythonPath = platform === 'win32'
    ? '..\\..\\python-standalone\\python\\python.exe'
    : '../../python-standalone/python/bin/python3.11';

  const pythonLinks = platform === 'win32'
    ? ['python.exe', 'python3.exe']
    : ['python', 'python3', 'python3.11'];

  for (const linkName of pythonLinks) {
    const linkPath = path.join(binDir, linkName);

    // Check if it's a symlink
    try {
      const stats = fs.lstatSync(linkPath);
      if (stats.isSymbolicLink()) {
        const currentTarget = fs.readlinkSync(linkPath);

        // Skip if already pointing to bundled Python
        if (currentTarget.includes('python-standalone')) {
          continue;
        }

        // Remove old symlink and create new one
        fs.unlinkSync(linkPath);
        fs.symlinkSync(relativePythonPath, linkPath);
        log(`  🔗 Fixed symlink: ${linkName} -> ${relativePythonPath}`);
      }
    } catch (err) {
      // Not a symlink or doesn't exist, skip
      if (err.code !== 'ENOENT') {
        log(`  ⚠️  Could not fix ${linkName}: ${err.message}`);
      }
    }
  }
}

/**
 * Sign all Mach-O binaries in a directory for macOS notarization.
 * This must be done BEFORE compressing into tar.gz.
 */
function signBinariesInVenv(venvPath) {
  if (process.platform !== 'darwin') {
    return; // Only sign on macOS
  }

  // Skip signing if SKIP_CODE_SIGNING is set or no identity
  if (process.env.SKIP_CODE_SIGNING === '1') {
    log(`  ⏭️  Skipping binary signing (SKIP_CODE_SIGNING=1)`);
    return;
  }

  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') {
    log(`  ⏭️  Skipping binary signing (CSC_IDENTITY_AUTO_DISCOVERY=false)`);
    return;
  }

  const identity = process.env.CSC_NAME || 'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)';

  log(`  🔏 Signing native binaries in venv...`);

  // Find all potential Mach-O binaries: .so, .dylib, and executables
  // Use file command to identify actual Mach-O files
  const findResult = spawnSync(
    'find',
    [
      venvPath,
      '-type',
      'f',
      '(',
      '-name',
      '*.so',
      '-o',
      '-name',
      '*.dylib',
      '-o',
      '-perm',
      '+111',
      ')',
    ],
    { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }
  );

  if (findResult.status !== 0 || !findResult.stdout) {
    log(`  ⚠️  No binaries found to sign`);
    return;
  }

  const candidates = findResult.stdout.trim().split('\n').filter(Boolean);
  let signedCount = 0;
  let skippedCount = 0;

  for (const filePath of candidates) {
    // Check if it's actually a Mach-O binary
    const fileResult = spawnSync('file', ['-b', filePath], { encoding: 'utf8' });
    if (!fileResult.stdout || !fileResult.stdout.includes('Mach-O')) {
      skippedCount++;
      continue;
    }

    // Sign with hardened runtime and timestamp
    const signResult = spawnSync(
      'codesign',
      ['--force', '--sign', identity, '--options', 'runtime', '--timestamp', filePath],
      { encoding: 'utf8' }
    );

    if (signResult.status === 0) {
      signedCount++;
    } else {
      // Log but don't fail - some binaries may already be signed or have issues
      const errMsg = signResult.stderr?.trim() || '';
      if (errMsg && !errMsg.includes('is already signed')) {
        // Only log first few errors in detail to avoid spam
        if (signedCount === 0 && skippedCount < 3) {
          log(`  ⚠️  Could not sign: ${path.relative(venvPath, filePath)}`);
          log(`      Error: ${errMsg}`);
        }
      }
      // Count as skipped if couldn't sign
      skippedCount++;
    }
  }

  log(`  ✅ Signed ${signedCount} binaries (skipped ${skippedCount} non-Mach-O files)`);
}

function getPlatform() {
  const args = process.argv.slice(2);
  const platformIdx = args.indexOf('--platform');
  if (platformIdx !== -1 && args[platformIdx + 1]) {
    return args[platformIdx + 1];
  }
  return process.platform;
}

function shouldBundleVenv(venvName, platform) {
  const config = VENV_CONFIGS[venvName];
  if (!config) return false;
  if (config.platforms === null) return true;
  return config.platforms.includes(platform);
}

async function compressVenvAsync(venvName, platform) {
  const venvPath = path.join(VENV_SOURCE, venvName);
  if (!fs.existsSync(venvPath)) {
    log(`⚠️  Skipping ${venvName} - not found at ${venvPath}`);
    return null;
  }

  const archiveName = `${venvName}.tar.gz`;
  const archivePath = path.join(BUNDLE_DEST, archiveName);

  // Check if cached archive exists and is newer than source
  // NOTE: We skip caching for now to ensure symlinks are always fixed
  // TODO: Add smarter cache invalidation based on symlink targets
  const skipCache = true;
  if (!skipCache && fs.existsSync(archivePath)) {
    const archiveStat = fs.statSync(archivePath);
    const venvStat = fs.statSync(venvPath);
    // If archive is newer than venv directory, reuse it
    if (archiveStat.mtime > venvStat.mtime) {
      const sizeMB = (archiveStat.size / 1024 / 1024).toFixed(1);
      log(`⚡ ${venvName}: ${sizeMB} MB (cached)`);
      return { name: venvName, path: archivePath, size: archiveStat.size };
    }
  }

  log(`📦 Processing ${venvName}...`);
  const startTime = Date.now();

  // Fix Python symlinks to use bundled Python
  fixVenvPythonSymlinks(venvPath, platform);

  // Sign all native binaries BEFORE compressing (required for notarization)
  signBinariesInVenv(venvPath);

  log(`  📦 Compressing ${venvName}...`);

  // Use tar with gzip compression - async version for parallelism
  return new Promise((resolve) => {
    const { spawn } = require('child_process');
    const tarProcess = spawn('tar', ['-czf', archivePath, '-C', VENV_SOURCE, venvName]);

    tarProcess.on('close', (code) => {
      if (code !== 0) {
        log(`❌ Failed to compress ${venvName}`);
        resolve(null);
        return;
      }

      const stats = fs.statSync(archivePath);
      const sizeMB = (stats.size / 1024 / 1024).toFixed(1);
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

      log(`✅ ${venvName}: ${sizeMB} MB (${elapsed}s)`);
      resolve({ name: venvName, path: archivePath, size: stats.size });
    });

    tarProcess.on('error', (err) => {
      log(`❌ Failed to compress ${venvName}: ${err.message}`);
      resolve(null);
    });
  });
}

function createManifest(bundles, platform) {
  const manifest = {
    version: 1,
    platform,
    createdAt: new Date().toISOString(),
    bundles: bundles.map(b => ({
      name: b.name,
      archive: path.basename(b.path),
      size: b.size,
    })),
  };

  const manifestPath = path.join(BUNDLE_DEST, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  log(`📋 Created manifest: ${manifestPath}`);
  return manifest;
}

async function main() {
  const platform = getPlatform();
  log(`🎯 Bundling venvs for platform: ${platform}`);

  // Ensure destination directory exists
  fs.mkdirSync(BUNDLE_DEST, { recursive: true });

  // Bundle standalone Python first
  log(`🐍 Ensuring standalone Python is bundled...`);
  await bundlePython();

  // Determine which venvs to bundle
  const venvsToBunble = Object.keys(VENV_CONFIGS).filter(name => shouldBundleVenv(name, platform));

  log(`📦 Venvs to bundle: ${venvsToBunble.join(', ')}`);

  // Compress venvs in parallel for speed (pass platform for symlink fixing)
  log(`📦 Compressing ${venvsToBunble.length} venvs in parallel...`);
  const startTime = Date.now();
  const results = await Promise.all(venvsToBunble.map(name => compressVenvAsync(name, platform)));
  const bundles = results.filter(Boolean);
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  log(`📦 All compressions complete in ${elapsed}s`);

  if (bundles.length === 0) {
    log('⚠️  No venvs bundled');
    return;
  }

  // Create manifest
  const manifest = createManifest(bundles, platform);

  // Summary
  const totalSize = bundles.reduce((sum, b) => sum + b.size, 0);
  const totalMB = (totalSize / 1024 / 1024).toFixed(1);
  log(`\n✅ Bundled ${bundles.length} venvs (${totalMB} MB total)`);
}

main().catch(err => {
  console.error('Bundle failed:', err);
  process.exit(1);
});
