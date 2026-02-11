#!/usr/bin/env node
/**
 * postdeploy runs after `pnpm run deploy`.
 *
 * A deploy can succeed (release + upload) even if a local dev rebuild fails.
 * On Windows, electron-rebuild can intermittently fail with EPERM due to AV scans.
 * Treat postdeploy as best-effort so deploy doesn't look "failed" after publishing.
 */

const { spawnSync } = require('child_process');
const path = require('path');

const PROJECT_ROOT = path.join(__dirname, '..');

function main() {
  console.log('[postdeploy] Rebuilding native modules for local development (best-effort)...');

  const res = spawnSync('node', ['scripts/rebuild-native.js'], {
    cwd: PROJECT_ROOT,
    stdio: 'inherit',
    env: process.env,
    shell: false,
  });

  if ((res.status ?? 1) !== 0) {
    console.warn('[postdeploy] WARNING: Native rebuild failed; continuing anyway.');
    process.exit(0);
  }
}

main();
