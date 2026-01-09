#!/usr/bin/env node
/**
 * Deploy script for @aglit-ai/sdk
 *
 * Usage: node scripts/deploy.js
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  return res.status ?? 1;
}

function bumpPatch(version) {
  const parts = version.split('.').map(n => parseInt(n, 10));
  if (parts.length < 3 || parts.some(isNaN)) return version;
  parts[2] += 1;
  return parts.join('.');
}

function main() {
  // Build first
  console.log('[deploy] Building @aglit-ai/sdk...');
  const buildStatus = run('npm', ['run', 'build'], { cwd: root });
  if (buildStatus !== 0) {
    console.error('[deploy] Build failed');
    process.exit(buildStatus);
  }

  // Ensure npm auth
  const authScript = path.join(__dirname, 'ensure-auth.js');
  if (fs.existsSync(authScript)) {
    const authStatus = run('node', [authScript], { cwd: root });
    if (authStatus !== 0) {
      process.exit(authStatus);
    }
  }

  // Read current version and bump patch
  const pkgFile = path.join(root, 'package.json');
  const pkgData = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  const currentVersion = pkgData.version || '0.1.0';
  const nextVersion = bumpPatch(currentVersion);

  // Update version
  pkgData.version = nextVersion;
  fs.writeFileSync(pkgFile, JSON.stringify(pkgData, null, 2) + '\n', 'utf8');

  console.log(`[deploy] Publishing @aglit-ai/sdk (v${nextVersion})...`);
  const status = run('npm', ['publish', '--access', 'public'], { cwd: root });
  if (status !== 0) {
    console.error('[deploy] Publish failed');
    process.exit(status);
  }

  console.log('[deploy] @aglit-ai/sdk published successfully.');
}

main();
