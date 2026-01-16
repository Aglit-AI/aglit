#!/usr/bin/env node
/**
 * Bundle Python virtual environments for distribution with the app.
 *
 * This script:
 * 1. Compresses specified venvs into tar.gz archives
 * 2. Places them in resources/python-venvs/ for Electron to bundle
 * 3. Skips platform-specific venvs (e.g., kokoro-tts only on Windows)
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

const ROOT = path.resolve(__dirname, '..');
const VENV_SOURCE = path.join(ROOT, 'python-venvs');
const BUNDLE_DEST = path.join(ROOT, 'resources', 'python-venvs');

// Venvs to bundle per platform
// null = all platforms, array = specific platforms only
const VENV_CONFIGS = {
  whisper: { platforms: null, description: 'Speech-to-text (STT)' },
  vision: { platforms: null, description: 'Screen understanding' },
  eventkit: { platforms: ['darwin'], description: 'Apple Calendar/Contacts' },
  'kokoro-tts': { platforms: ['win32'], description: 'Text-to-speech (Windows)' },
  // Optional venvs - not bundled by default
  // 'whisper-diarize-local': { platforms: null, description: 'Speaker diarization' },
  // 'home-assistant': { platforms: null, description: 'Smart home' },
};

function log(msg) {
  console.log(`[bundle-venvs] ${msg}`);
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

function compressVenv(venvName) {
  const venvPath = path.join(VENV_SOURCE, venvName);
  if (!fs.existsSync(venvPath)) {
    log(`⚠️  Skipping ${venvName} - not found at ${venvPath}`);
    return null;
  }

  const archiveName = `${venvName}.tar.gz`;
  const archivePath = path.join(BUNDLE_DEST, archiveName);

  log(`📦 Compressing ${venvName}...`);
  const startTime = Date.now();

  // Use tar with gzip compression
  const result = spawnSync('tar', ['-czf', archivePath, '-C', VENV_SOURCE, venvName], {
    stdio: 'inherit',
  });

  if (result.status !== 0) {
    log(`❌ Failed to compress ${venvName}`);
    return null;
  }

  const stats = fs.statSync(archivePath);
  const sizeMB = (stats.size / 1024 / 1024).toFixed(1);
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

  log(`✅ ${venvName}: ${sizeMB} MB (${elapsed}s)`);
  return { name: venvName, path: archivePath, size: stats.size };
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

  // Determine which venvs to bundle
  const venvsToBunble = Object.keys(VENV_CONFIGS).filter(name => shouldBundleVenv(name, platform));

  log(`📦 Venvs to bundle: ${venvsToBunble.join(', ')}`);

  // Compress each venv
  const bundles = [];
  for (const venvName of venvsToBunble) {
    const result = compressVenv(venvName);
    if (result) {
      bundles.push(result);
    }
  }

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
