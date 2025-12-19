#!/usr/bin/env node
const { spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  return res.status ?? 1;
}

function hasChanges() {
  const res = spawnSync('git', ['status', '--porcelain', '--', 'packages/sdk'], {
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    // If git is unavailable or fails, be safe and assume changes to avoid accidental publish.
    return true;
  }
  return res.stdout.trim().length > 0;
}

function main() {
  if (!hasChanges()) {
    console.log('[deploy] No changes in packages/sdk; skipping publish.');
    return;
  }

  const authScript = path.join(__dirname, 'ensure-auth.js');
  const authStatus = run('node', [authScript], { cwd: root });
  if (authStatus !== 0) {
    process.exit(authStatus);
  }

  const publishStatus = run('npm', ['publish'], { cwd: root });
  if (publishStatus !== 0) {
    process.exit(publishStatus);
  }
}

main();
