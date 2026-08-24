#!/usr/bin/env node

/**
 * Ensure sharp's platform-specific dependencies (libvips) are installed.
 * Uses require.resolve so it works with pnpm's node_modules layout.
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const LOG_PREFIX = '[install-sharp]';

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

function error(message) {
  console.error(`${LOG_PREFIX} ${message}`);
}

function resolveSharpInstaller() {
  const searchRoots = [
    path.join(__dirname, '..'), // packages/desktop-app
    path.join(__dirname, '..', '..', '..'), // monorepo root
  ];

  try {
    const sharpEntryPath = require.resolve('sharp', { paths: searchRoots });
    const pkgPath = path.join(path.dirname(sharpEntryPath), '..', 'package.json');
    const installerPath = path.join(path.dirname(pkgPath), 'install', 'libvips.js');
    if (fs.existsSync(installerPath)) {
      return installerPath;
    }
    return null;
  } catch (resolveError) {
    error(
      `Failed to locate sharp's installer via require.resolve: ${
        resolveError?.message || resolveError
      }`
    );
    return null;
  }
}

function main() {
  const installerPath = resolveSharpInstaller();
  if (!installerPath) {
    log('Sharp installer script not found (newer versions bundle platform binaries). Skipping.');
    return;
  }

  log(`Running sharp installer at ${installerPath}`);

  const result = spawnSync(process.execPath, [installerPath], {
    stdio: 'inherit',
    env: {
      ...process.env,
      SHARP_IGNORE_GLOBAL_LIBVIPS: '1',
    },
  });

  if (result.error) {
    error(`Failed to execute sharp installer: ${result.error.message}`);
    process.exit(1);
  }

  if (result.status !== 0) {
    error(`Sharp installer exited with code ${result.status}`);
    process.exit(result.status ?? 1);
  }

  log('Sharp installer completed successfully');
}

if (require.main === module) {
  main();
}
