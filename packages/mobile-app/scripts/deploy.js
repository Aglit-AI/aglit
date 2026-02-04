#!/usr/bin/env node

/**
 * Mobile deploy orchestrator
 * - macOS default: iOS
 * - Windows/Linux default: Android
 * - Use --ios, --android, or --all to override
 */

const { spawnSync } = require('child_process');
const path = require('path');

function log(message) {
  console.log(`[Mobile Deploy] ${message}`);
}

function error(message) {
  console.error(`[Mobile Deploy] ${message}`);
}

function run(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    stdio: 'inherit',
    cwd: process.cwd(),
    env: process.env,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function showHelp() {
  console.log(`
Mobile Deployment

Usage: pnpm run deploy [version-type] [options]

Target selection (optional):
  --ios       - Deploy iOS
  --android   - Deploy Android
  --all       - Deploy iOS then Android (macOS only)

Version Types:
  patch (default) - Increment patch version (0.1.0 -> 0.1.1)
  minor           - Increment minor version (0.1.0 -> 0.2.0)
  major           - Increment major version (0.1.0 -> 1.0.0)

Examples:
  pnpm run deploy                 # macOS->iOS, Windows/Linux->Android
  pnpm run deploy minor -- --ios  # Force iOS deploy
  pnpm run deploy -- --android    # Force Android deploy
  pnpm run deploy -- --all        # iOS then Android (macOS only)

This command delegates to:
  - scripts/deploy-ios.js
  - scripts/deploy-android.js
`);
}

function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    showHelp();
    return;
  }

  const wantsIos = args.includes('--ios');
  const wantsAndroid = args.includes('--android');
  const wantsAll = args.includes('--all');

  const filteredArgs = args.filter(
    arg => arg !== '--ios' && arg !== '--android' && arg !== '--all'
  );

  const isMac = process.platform === 'darwin';
  const isWindows = process.platform === 'win32';

  if (wantsAll) {
    if (!isMac) {
      error('--all is only supported on macOS (requires Xcode for iOS builds).');
      process.exit(1);
    }
    log('Deploying iOS...');
    run(path.join(__dirname, 'deploy-ios.js'), filteredArgs);
    log('Deploying Android...');
    run(path.join(__dirname, 'deploy-android.js'), [...filteredArgs, '--android-only']);
    return;
  }

  if (wantsIos && !isMac) {
    error('iOS deployment requires macOS with Xcode.');
    process.exit(1);
  }

  if (wantsIos) {
    run(path.join(__dirname, 'deploy-ios.js'), filteredArgs);
    return;
  }

  if (wantsAndroid) {
    run(path.join(__dirname, 'deploy-android.js'), [...filteredArgs, '--android-only']);
    return;
  }

  // Default: platform-appropriate deploy
  if (isMac) {
    log('Defaulting to iOS deployment on macOS.');
    run(path.join(__dirname, 'deploy-ios.js'), filteredArgs);
    return;
  }

  if (isWindows) {
    log('Defaulting to Android deployment on Windows.');
    run(path.join(__dirname, 'deploy-android.js'), [...filteredArgs, '--android-only']);
    return;
  }

  log('Defaulting to Android deployment on non-macOS.');
  run(path.join(__dirname, 'deploy-android.js'), [...filteredArgs, '--android-only']);
}

if (require.main === module) {
  main();
}
