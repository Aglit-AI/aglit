'use strict';
const fs = require('node:fs'), path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { installDependencies } = require('./pipeline-build-lane.cjs');
const resourceId = process.argv[2], command = process.argv.slice(3);
const lane = { lane: process.env.AGLIT_PIPELINE_BUILD_LANE, source: process.env.AGLIT_PIPELINE_SOURCE, store: process.env.pnpm_config_store_dir };
const job = { id: process.env.AGLIT_PIPELINE_BUILD_JOB_ID || process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID, sha: process.env.AGLIT_DEPLOY_SOURCE_REVISION, ...(resourceId === 'desktop' ? {} : { resourceId }) };
let child, stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; child?.kill(signal); });
function run(executable, args, options = {}) {
  if (stopping) return Promise.reject(Error('Pipeline build stopped'));
  return new Promise((resolve, reject) => {
    child = spawn(executable, args, { cwd: options.cwd || lane.source, env: { ...process.env, ...options.env }, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => { child = undefined; code === 0 ? resolve() : reject(Error('Pipeline build command failed')); });
  });
}
(async () => {
  if (!Object.values(lane).every(p => typeof p === 'string' && path.isAbsolute(p)) || !command.length || !/^[A-Za-z0-9._-]+$/.test(job.id || '') || !/^[a-f0-9]{40}$/.test(job.sha || '')) throw Error('Missing Pipeline build identity');
  if (fs.realpathSync(lane.source) !== fs.realpathSync(process.cwd()) || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== job.sha) throw Error('Pipeline build source mismatch');
  const owner = JSON.parse(fs.readFileSync(path.join(lane.lane, '.build-lock', 'owner.json'), 'utf8'));
  if (owner.jobId !== job.id || owner.source !== job.sha) throw Error('Pipeline build lock mismatch');
  await installDependencies({ lane, job, run });
  process.env.AGLIT_PIPELINE_DEPENDENCIES_READY = '1';
  await run(command[0], command.slice(1));
})().catch(() => { console.error('Pipeline build stopped; source and cached outputs preserved'); process.exitCode = 1; });
