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
const platform = process.platform;
const isMac = platform === 'darwin';
const isWindows = platform === 'win32';
const isLinux = platform === 'linux';

const releaseRootOverride = (process.env.AGLIT_RELEASE_DIR || '').trim();
const releaseRoot = releaseRootOverride
  ? path.isAbsolute(releaseRootOverride)
    ? releaseRootOverride
    : path.resolve(REPO_ROOT, releaseRootOverride)
  : path.join(REPO_ROOT, 'release');

const RELEASE_DIR = isMac
  ? path.join(releaseRoot, 'mac-arm64')
  : isWindows
    ? path.join(releaseRoot, 'win-unpacked')
    : path.join(releaseRoot, 'linux-unpacked');

const APP_PATH = isMac
  ? path.join(RELEASE_DIR, 'Aglit AI.app')
  : isWindows
    ? path.join(RELEASE_DIR, 'Aglit AI.exe')
    : path.join(RELEASE_DIR, 'Aglit AI');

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
    shell: isWindows,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      APPLE_SKIP_NOTARIZE: '1', // Sign but skip notarization for speed
      // Quick-bundle is for fast iteration; keep the bundle small by allowing runtime venv downloads.
      // (Whisper/Kokoro/etc. venv archives will be fetched on first run if not bundled.)
      AGLIT_ALLOW_RUNTIME_VENV_DOWNLOAD: '1',
      ...(forceRebuild ? { AGLIT_FORCE_REBUILD: '1' } : {}),
    },
    ...options,
  });
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

  if (result.status !== 0) {
    if (result.error) {
      console.error(`??? Command error: ${result.error.message}`);
    }
    console.error(`??? Command failed: ${cmd} ${cmdArgs.join(' ')}`);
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

  // Step 1: Build native helpers (uses caching)
  log('Step 1/4: Building native helpers (cached)...');
  run('pnpm', ['run', 'build:screen-capture-helper']);
  run('pnpm', ['run', 'build:camera-capture-helper']);
  if (isWindows) {
    run('pnpm', ['run', 'build:windows-audio-capture-helper']);
    run('pnpm', ['run', 'build:windows-window-enumeration-helper']);
  }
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
  const builderTarget = isMac ? '--mac' : isWindows ? '--win' : '--linux';
  run('pnpm', [
    'exec',
    'electron-builder',
    '--config',
    'electron-builder.config.cjs',
    builderTarget,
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
    log('\nOpening app...');
    if (isMac) {
      spawn('open', [APP_PATH], { detached: true, stdio: 'ignore' }).unref();
    } else if (isWindows) {
      spawn('cmd', ['/c', 'start', '', APP_PATH], { detached: true, stdio: 'ignore' }).unref();
    }
  }
}

main().catch(err => {
  console.error('❌ Quick bundle failed:', err);
  process.exit(1);
});
