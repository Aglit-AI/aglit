'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Run under the existing deploy lock, once in the outer launcher. Source-cache
// collection owns its own stage locks. User-authorized merged-worktree collection
// uses Git ancestry and fresh native activity checks rather than task completion.
function runDeployStartupCleanup({ args, env = process.env, repoRoot, stateDir, pruneSources, log }) {
  if (env.AGLIT_DEPLOY_COMMITTED_SOURCE === '1' || env.AGLIT_DEPLOY_STARTUP_CLEANUP_DONE === '1') return;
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
  // Record every registration before attempting the authorized merged cleanup.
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
    log(`Registered ${census.registeredCount} worktrees. Inventory: ${ledger}`);
    if (process.platform !== 'darwin') {
      log('Merged-worktree cleanup deferred: native reference checks currently support macOS only.');
    } else {
      const cleanup = spawnSync(env.AGLIT_PYTHON_EXECUTABLE || 'python3', [
        path.join(repoRoot, 'scripts/deploy/prune-merged-worktrees.py'),
        '--repo', repoRoot, '--apply', '--fetch', '--min-age-hours', '48',
        '--max-removals', '2', '--budget-seconds', '30',
      ], { encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
      const cleanupLedger = path.join(ledgerDir, 'deploy-worktree-cleanup.jsonl');
      fs.writeFileSync(cleanupLedger, cleanup.stdout || '');
      if (cleanup.error || cleanup.status !== 0) {
        throw new Error(cleanup.error?.message || `worktree collector exited ${cleanup.status}`);
      }
      const records = cleanup.stdout.trim().split('\n').map(line => JSON.parse(line));
      const result = records.at(-1);
      if (!result.summary || result.representedCount !== result.registeredCount) {
        throw new Error('incomplete worktree cleanup ledger');
      }
      log(`Merged worktrees removed=${result.summary.removed}, preserved=${result.summary.keep}. Ledger: ${cleanupLedger}`);
    }
  } catch (error) {
    log(`Worktree cleanup deferred: ${error.message}`);
  }
  const after = freeBytes();
  const delta = before === null || after === null ? 'unknown' : `${after - before} bytes`;
  log(`Startup cleanup finished in ${Date.now() - started}ms; filesystem free-byte change=${delta} (includes concurrent writes).`);
}

module.exports = { runDeployStartupCleanup };
