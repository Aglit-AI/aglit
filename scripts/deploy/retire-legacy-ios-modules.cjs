#!/usr/bin/env node
'use strict';
// Explicit recovery of two compiler-cache kinds, never release settlement.
const fs = require('node:fs'), path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (![2, 3].includes(args.length) || args[0] !== '--owner-observation' || !path.isAbsolute(args[1]) || args.length === 3 && args[2] !== '--apply') throw Error('One exact owner observation and optional --apply required');
const source = path.resolve(__dirname, '../..');
function heavy() {
  const file = path.join(require('node:os').homedir(), '.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & 0o022 || stat.size > 32768) throw Error('Original heavy owner required');
  const owner = JSON.parse(fs.readFileSync(file));
  const parent = execFileSync('/bin/ps', ['-p', String(process.ppid), '-o', 'args='], { encoding: 'utf8', timeout: 5000, maxBuffer: 32768 });
  if (owner.pid !== process.ppid || owner.family !== 'build' || Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID) !== process.ppid || !parent.includes(path.join(source, 'scripts/deploy/with-heavy-deploy-lease.js'))) throw Error('Original nonwaiting machine-heavy wrapper required');
}
(async () => {
  if (process.platform !== 'darwin') throw Error('Native original Agle recovery required');
  heavy();
  const config = JSON.parse(fs.readFileSync(process.env.AGLIT_PIPELINE_RUNNER_CONFIG));
  const policy = require('./pipeline-package-store.cjs');
  const root = require('./pipeline-build-lane.cjs').pipelineRoot(config);
  const artifacts = require('./pipeline-build-workspace.cjs').artifactRoot(config);
  const close = await policy.acquireStore({ store: path.join(root, 'shared/package-store'), jobId: 'idle-legacy-ios-module-retention', wait: false });
  try {
    heavy(); policy.assertIdleLanes(root);
    const child = spawnSync('python3', [path.join(__dirname, 'retire-legacy-ios-modules.py'), ...args], {
      encoding: 'utf8', timeout: 600000, maxBuffer: 65536,
      env: { ...process.env, AGLIT_LEGACY_IOS_ARTIFACT_ROOT: artifacts },
    });
    process.stdout.write(child.stdout || '');
    if (child.error || child.status !== 0) {
      // Diagnose native admission without exposing exception text or command inputs.
      const frames = Array.from((child.stderr || '').matchAll(/File "([^"]+)", line (\d+)/g))
        .filter(match => ['retire-legacy-ios-modules.py', 'pipeline-failed-candidate-retention.py', 'prune-merged-worktrees.py'].includes(path.basename(match[1])))
        .map(match => ({ file: path.basename(match[1]), line: Number(match[2]) }));
      const errorClass = (child.stderr || '').match(/^([A-Za-z]{1,48}(?:Error|Exception)):/m)?.[1];
      console.error(JSON.stringify({ legacyIosModuleFailure: { exit: child.status, signal: child.signal, errorClass, frames,
        spawnError: ['ENOENT', 'ETIMEDOUT', 'ENOBUFS', 'EACCES'].includes(child.error?.code) ? child.error.code : undefined } }));
    }
    if (child.error || child.status !== 0) throw Error('Legacy compiler recovery deferred; original evidence preserved');
  } finally { close(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
