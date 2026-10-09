'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Run under the existing deploy lock, once in the outer launcher. Source-cache
// collection owns its own stage locks; worktree ownership is not available here.
function runDeployStartupCleanup({ args, env = process.env, repoRoot, stateDir, pruneSources, log }) {
  if (env.AGLIT_DEPLOY_COMMITTED_SOURCE === '1') return;
  if (args.some(arg => ['--dry-run', '-n', '--scan-only', '--skip-startup-cleanup'].includes(arg))) {
    log('Skipping deploy startup cleanup (preview or explicit opt-out).');
    return;
  }
  const started = Date.now();
  const freeBytes = () => {
    try {
      const stat = fs.statfsSync(stateDir);
      return stat.bavail * stat.bsize;
    } catch { return null; }
  };
  const before = freeBytes();
  try {
    pruneSources(path.join(stateDir, 'committed-source'), null);
  } catch (error) {
    log(`Deploy-source cleanup deferred: ${error.message}`);
  }
  // Inventory every registration without inferring completion from branch names,
  // age or merge status. The owner-aware maintenance task handles actual removal.
  try {
    const result = spawnSync(env.AGLIT_PYTHON_EXECUTABLE || 'python3', [
      path.join(repoRoot, 'scripts/dev/registered-worktree-census.py'),
      '--repo', repoRoot, '--budget-seconds', '1',
    ], { encoding: 'utf8', timeout: 15000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    if (result.error || result.status !== 0) {
      throw new Error(result.error?.message || `census exited ${result.status}`);
    }
    const census = JSON.parse(result.stdout);
    if (census.registrationComplete !== true || census.registeredCount !== census.worktrees?.length) {
      throw new Error('incomplete registered-worktree inventory');
    }
    const ledgerDir = path.join(stateDir, 'maintenance');
    fs.mkdirSync(ledgerDir, { recursive: true });
    const ledger = path.join(ledgerDir, 'deploy-worktrees.json');
    const temporary = `${ledger}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(census, null, 2)}\n`);
    fs.renameSync(temporary, ledger);
    log(`Worktrees: ${census.registeredCount} preserved; automatic removal requires fresh canonical owner checks. Inventory: ${ledger}`);
  } catch (error) {
    log(`Worktree cleanup deferred; inventory unavailable: ${error.message}`);
  }
  const after = freeBytes();
  const delta = before === null || after === null ? 'unknown' : `${after - before} bytes`;
  log(`Startup cleanup finished in ${Date.now() - started}ms; filesystem free-byte change=${delta} (includes concurrent writes).`);
}

module.exports = { runDeployStartupCleanup };
