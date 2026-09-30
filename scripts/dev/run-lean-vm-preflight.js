#!/usr/bin/env node

const { spawnSync } = require('child_process');
const path = require('path');

const repoRoot = path.join(__dirname, '..', '..');
const leanVmScript = path.join(repoRoot, 'scripts', 'dev', 'lean-vm.sh');

if (process.platform !== 'darwin') {
  process.exit(0);
}

if (process.env.AGLIT_SKIP_LEAN_VM === '1' || process.env.AGLIT_LEAN_VM_PREFLIGHT_DONE === '1') {
  process.exit(0);
}

const requestedArgs = (process.env.AGLIT_LEAN_VM_ARGS || '')
  .split(/\s+/)
  .map(arg => arg.trim())
  .filter(Boolean);
const extraArgs = requestedArgs;

// Local development cleanup must stay within its isolated data directory.
// Never let the retention helper default to the packaged application's sessions.
const { getDefaultDevUserDataPath } = require('../../packages/desktop-app/scripts/dev-user-data');
const { assertIsolatedDevUserDataPath } = require('../../packages/desktop-app/shared/user-data-isolation');
const os = require('node:os');
const defaultDevData = getDefaultDevUserDataPath();
const configuredDevData = process.env.AGLIT_DEV_USER_DATA_PATH || defaultDevData;
const devData = configuredDevData.startsWith('~/') ? path.join(os.homedir(), configuredDevData.slice(2)) : configuredDevData;
assertIsolatedDevUserDataPath(devData, defaultDevData.replace(/Aglit AI \(Dev\)$/, 'Aglit AI'));
const preflightEnv = { ...process.env, AGLIT_SESSION_PRUNE_DIR: path.join(devData, 'sessions') };

console.log('[dev] Running lean VM preflight before local dev startup.');
const result = spawnSync('bash', [leanVmScript, ...extraArgs], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: preflightEnv,
});

if (result.error) {
  console.warn(`[dev] Lean VM preflight could not start: ${result.error.message}`);
  process.exit(0);
}

if (typeof result.status === 'number' && result.status !== 0) {
  console.warn(`[dev] Lean VM preflight exited with ${result.status}; continuing dev startup.`);
}
