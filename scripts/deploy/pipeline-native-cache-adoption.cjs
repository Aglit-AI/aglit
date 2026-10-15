'use strict';
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildWorkspace, artifactRoot } = require('./pipeline-build-workspace.cjs');
const { runCachedBuild } = require('./pipeline-selected-source-cache.cjs');
async function runCachedNative(args) {
  if (process.env.AGLIT_PIPELINE_BUILD_LANE || !args.includes('--pipeline-standard-archive') || !args.includes('--build-only')) return false;
  if (process.platform !== 'darwin') throw Error('Update the native Pipeline listener before using persistent Windows builds');
  const file = process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
  const candidate = process.env.AGLIT_PIPELINE_CANDIDATE_DIR;
  const sha = process.env.AGLIT_DEPLOY_SOURCE_REVISION;
  if (!file || !path.isAbsolute(file) || !candidate || !path.isAbsolute(candidate) || !/^[a-f0-9]{40}$/.test(sha || '')) throw Error('Existing native Pipeline job required');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const jobId = path.basename(path.dirname(candidate));
  const workspace = buildWorkspace(config, jobId);
  if (candidate !== path.join(artifactRoot(config), 'candidates', jobId, 'payload') || process.env.AGLIT_RELEASE_DIR !== workspace.outputs) throw Error('Native Pipeline output identity mismatch');
  const initial = JSON.parse(fs.readFileSync(workspace.manifest, 'utf8'));
  // This build-only child inherits custody from the still-running original job.
  // The parent owns server lease renewal and candidate admission/publication.
  const ancestors = new Set(); let pid = process.pid;
  for (let i = 0; i < 20 && pid > 1; i++) { pid = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim()); if (!Number.isSafeInteger(pid)) break; ancestors.add(pid); }
  if (!ancestors.has(initial.ownerPid)) throw Error('Native Pipeline owner is not an original parent');
  const authorize = async () => {
    const stat = fs.lstatSync(workspace.manifest), current = JSON.parse(fs.readFileSync(workspace.manifest, 'utf8'));
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) || current.jobId !== jobId || current.source !== sha || current.state !== 'preparing' || current.finished === true || current.ownerPid !== initial.ownerPid || current.outputs !== workspace.outputs || current.retainedCandidate !== candidate) throw Error('Native Pipeline build custody changed');
    process.kill(current.ownerPid, 0);
  };
  await authorize();
  // The old listener injected this flag only for the retired Git enrollment.
  const legacyEnrollment = Boolean(process.env.AGLIT_RUNTIME_RELEASE_FEED_URL);
  const commandArgs = legacyEnrollment ? args.filter(arg => arg !== '--force-rebuild-managed') : args;
  return runCachedBuild({ config, resource: 'desktop', output: workspace.outputs, sha, jobId, authorize,
    command: [process.execPath, 'packages/desktop-app/scripts/deploy.js', ...commandArgs],
    env: { AGLIT_PIPELINE_BUILD_JOB_ID: jobId, AGLIT_RUNTIME_RELEASE_FEED_URL: '', AGLIT_BUILD_RUNTIME_RELEASE: '' } });
}
module.exports = { runCachedNative };
