'use strict';
// A running older listener still invokes the selected revision's release adapter.
// Adopt its persistent build area inside that same authorized Pipeline job.
const fs = require('node:fs'), path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { authorizePipelineRelease,authorizePipelineListenerPreparation } = require('./pipeline-release-authorize.cjs');
const { acquireLane } = require('./pipeline-build-lane.cjs');
async function runCachedResource({ resource, output, sha, jobId }) {
  if (process.env.AGLIT_PIPELINE_BUILD_LANE) return false;
  const config = await authorizePipelineListenerPreparation();
  if(config?.listenerUpdateOnly===true){
    if(resource!=='public-worker'||config.authorized!==false||config.listenerPreparationAuthorized!==true||config.sourceSha!==sha)throw Error('Original fixed listener operation required');
    return false; // The selected-source adapter handles the private handoff directly.
  }
  if (!config || config.authorized !== true) throw Error('Pipeline authorization required for persistent build adoption');
  return runCachedBuild({config,resource,output,sha,jobId,authorize:authorizePipelineRelease,command:[process.execPath,'scripts/deploy/pipeline-resource-release.cjs',resource,output]});
}
async function runCachedBuild({config,resource,output,sha,jobId,authorize,command,env={}}) {
  let child, stopping = false;
  const forward = signal => { stopping = true; child?.kill(signal); };
  const interrupt = () => forward('SIGINT'), terminate = () => forward('SIGTERM');
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  function run(executable, args, options = {}) {
    if (stopping) return Promise.reject(Error('Pipeline release stopped'));
    return new Promise((resolve, reject) => {
      child = spawn(executable, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: options.capture ? ['ignore', 'ignore', 'pipe'] : 'inherit' });
      let diagnostic = '';
      if(options.capture)child.stderr.on('data', bytes => { if(diagnostic.length<16000)diagnostic+=bytes.toString().slice(0,16000-diagnostic.length); });
      child.once('error', reject);
      child.once('close', (code, signal) => {
        child = undefined;
        if(code===0)return resolve();
        if(executable==='git')console.error(JSON.stringify({pipelineSourceFailure:{jobId,phase:args.includes('fetch')?'fetch':args[0],exitCode:code,signal,
          reason:/authentication|username|password/i.test(diagnostic)?'authentication':/untracked|overwritten|local changes/i.test(diagnostic)?'source-conflict':/lock/i.test(diagnostic)?'source-lock':'source-transfer'}}));
        reject(Error('Pipeline cached release command failed'));
      });
    });
  }
  let lane;
  try {
    // The legacy caller already holds the heavy lease. Never wait for a lane
    // while holding it: newer listeners acquire these locks in the other order.
    lane = await acquireLane({ config, job: { id: jobId, sha, resourceId: resource }, run, authorize, outputs: output, wait: false });
    const provenance = path.join(path.dirname(output), 'source-provenance.json');
    const tree = execFileSync('git', ['rev-parse', sha + '^{tree}'], { cwd: lane.source, encoding: 'utf8' }).trim();
    fs.writeFileSync(provenance, JSON.stringify({ version: 1, jobId, sourceRoot: lane.source, sourceCommit: sha, sourceTree: tree }) + '\n', { flag: 'wx', mode: 0o600 });
    await run(process.execPath, ['scripts/deploy/pipeline-build-and-run.cjs', resource, ...command], {
      cwd: lane.source, env: { ...lane.env, ...env, AGLIT_DEPLOY_WORK_DIR: lane.cache, AGLIT_DEPLOY_COMMITTED_SOURCE: '1', AGLIT_DEPLOY_SOURCE_COMMIT: sha, AGLIT_DEPLOY_SOURCE_GIT_ROOT: config.repo, AGLIT_DEPLOY_SOURCE_MANIFEST: provenance, AGLIT_DEPLOY_SOURCE_BRANCH: 'master', AGLIT_DEPLOY_ALLOW_PREPARED_REUSE: '1' },
    });
    return true;
  } finally {
    lane?.close(); process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', terminate);
  }
}
module.exports = { runCachedResource, runCachedBuild };
