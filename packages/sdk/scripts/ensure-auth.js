#!/usr/bin/env node
const { spawnSync } = require('child_process');

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { stdio: 'inherit', ...opts });
}

function ensureNpmAuth(registry = 'https://registry.npmjs.org') {
  const who = run('npm', ['whoami', '--registry', registry]);
  if (who.status === 0) {
    console.log(`[auth] npm auth OK for ${registry}`);
    return true;
  }

  console.log(`[auth] npm auth missing for ${registry}; starting npm login...`);
  const login = run('npm', ['login', '--registry', registry]);
  if (login.status === 0) {
    console.log('[auth] npm login succeeded');
    return true;
  }

  console.error('[auth] npm login failed; aborting deploy');
  return false;
}

function main() {
  const ok = ensureNpmAuth();
  if (!ok) process.exit(1);
}

main();
