#!/usr/bin/env node

/**
 * Quick Bundle - Build and open a production-equivalent app in <1 minute
 *
 * This script:
 * 1. Skips lint/type checks
 * 2. Reuses existing Swift helper binaries (caching)
 * 3. Skips obfuscation (dev test build)
 * 4. Builds to directory (not DMG)
 * 5. Opens the app automatically
 *
 * Usage:
 *   pnpm run quick-bundle
 *   pnpm run quick-bundle --no-open   # Don't open app after build
 *   pnpm run quick-bundle --force     # Force rebuild Swift helpers
 */

const { spawnSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(ROOT, '..', '..');
const RELEASE_DIR = path.join(REPO_ROOT, 'release', 'mac-arm64');
const APP_PATH = path.join(RELEASE_DIR, 'Aglit AI.app');

const args = process.argv.slice(2);
const noOpen = args.includes('--no-open');
const forceRebuild = args.includes('--force');

function log(msg) {
  console.log(`⚡ [quick-bundle] ${msg}`);
}

function run(cmd, cmdArgs, options = {}) {
  const startTime = Date.now();
  const result = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      APPLE_SKIP_NOTARIZE: '1', // Sign but skip notarization for speed
      ...(forceRebuild ? { AGLIT_FORCE_REBUILD: '1' } : {}),
    },
    ...options,
  });
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

  if (result.status !== 0) {
    console.error(`❌ Command failed: ${cmd} ${cmdArgs.join(' ')}`);
    process.exit(result.status || 1);
  }

  return elapsed;
}

async function main() {
  const totalStart = Date.now();

  log('Starting quick bundle (no lint, no type-check, no notarization)...\n');

  // Clean release dir
  if (fs.existsSync(RELEASE_DIR)) {
    fs.rmSync(RELEASE_DIR, { recursive: true, force: true });
  }

  // Step 1: Build Swift helpers (uses caching)
  log('Step 1/4: Building native helpers (cached)...');
  run('pnpm', ['run', 'build:screen-capture-helper']);
  run('pnpm', ['run', 'build:camera-capture-helper']);
  run('pnpm', ['run', 'build:home-assistant-helper']);
  run('pnpm', ['run', 'build:sdk-xpc-client']);
  run('pnpm', ['run', 'build:sdk-xpc-broker']);
  run('pnpm', ['run', 'build:kokoro-tts-helper']);

  // Step 2: Build dependencies if needed
  log('\nStep 2/4: Building dependencies...');
  run('pnpm', ['run', 'build:deps']);

  // Step 3: Build UI + Electron + API
  log('\nStep 3/4: Building app...');

  // Clean dist but preserve dist-electron native helpers
  if (fs.existsSync(path.join(ROOT, 'dist'))) {
    fs.rmSync(path.join(ROOT, 'dist'), { recursive: true, force: true });
  }
  if (fs.existsSync(path.join(ROOT, 'dist-dev'))) {
    fs.rmSync(path.join(ROOT, 'dist-dev'), { recursive: true, force: true });
  }

  run('pnpm', ['run', 'build:ui']);
  run('pnpm', ['run', 'build:electron']);
  run('pnpm', ['run', 'prepare:runtime']);
  run('pnpm', ['run', 'build:api']);
  run('pnpm', ['run', 'sync:interfaces']);

  // Obfuscation removed - code already minified, obfuscation caused V8 crashes

  // Step 4: Package to directory
  log('\nStep 4/4: Packaging app...');
  run('pnpm', [
    'exec',
    'electron-builder',
    '--config',
    'electron-builder.config.cjs',
    '--mac',
    '--dir',
  ]);

  const totalElapsed = ((Date.now() - totalStart) / 1000).toFixed(1);

  if (!fs.existsSync(APP_PATH)) {
    console.error(`❌ App not found at ${APP_PATH}`);
    process.exit(1);
  }

  log(`\n✅ Build complete in ${totalElapsed}s`);
  log(`   App: ${APP_PATH}`);

  if (!noOpen) {
    log('\n🚀 Opening app...');
    spawn('open', [APP_PATH], { detached: true, stdio: 'ignore' }).unref();
  }
}

main().catch(err => {
  console.error('❌ Quick bundle failed:', err);
  process.exit(1);
});
