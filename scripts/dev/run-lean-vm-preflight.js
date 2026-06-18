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
const extraArgs = requestedArgs.length > 0 ? requestedArgs : ['--stop-managed-app'];

console.log('[dev] Running lean VM preflight before local dev startup.');
const result = spawnSync('bash', [leanVmScript, ...extraArgs], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: process.env,
});

if (result.error) {
  console.warn(`[dev] Lean VM preflight could not start: ${result.error.message}`);
  process.exit(0);
}

if (typeof result.status === 'number' && result.status !== 0) {
  console.warn(`[dev] Lean VM preflight exited with ${result.status}; continuing dev startup.`);
}
