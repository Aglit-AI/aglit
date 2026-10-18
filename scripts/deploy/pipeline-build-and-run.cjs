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
    let timedOut=false;
    const timer=options.timeout?setTimeout(()=>{timedOut=true;child?.kill('SIGTERM');},options.timeout):undefined;
    child.once('error', error=>{clearTimeout(timer);reject(error);});
    child.once('close', code => { clearTimeout(timer);child = undefined; code === 0&&!timedOut ? resolve() : reject(Error(timedOut?'Pipeline build command timed out':'Pipeline build command failed')); });
  });
}
(async () => {
  if (!Object.values(lane).every(p => typeof p === 'string' && path.isAbsolute(p)) || !command.length || !/^[A-Za-z0-9._-]+$/.test(job.id || '') || !/^[a-f0-9]{40}$/.test(job.sha || '')) throw Error('Missing Pipeline build identity');
  if (fs.realpathSync(lane.source) !== fs.realpathSync(process.cwd()) || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== job.sha) throw Error('Pipeline build source mismatch');
  const owner = JSON.parse(fs.readFileSync(path.join(lane.lane, '.build-lock', 'owner.json'), 'utf8'));
  if (owner.jobId !== job.id || owner.source !== job.sha) throw Error('Pipeline build lock mismatch');
  if(resourceId==='public-worker'){
    const authorization=await require('./pipeline-release-authorize.cjs').authorizePipelineListenerPreparation();
    if(authorization.listenerUpdateOnly===true){
      const outputs=require('./pipeline-build-workspace.cjs').buildWorkspace(authorization,job.id).outputs;
      if(authorization.authorized!==false||authorization.listenerPreparationAuthorized!==true||authorization.sourceSha!==job.sha||command.length!==4||command[0]!==process.execPath||command[1]!=='scripts/deploy/pipeline-resource-release.cjs'||command[2]!=='public-worker'||command[3]!==outputs)throw Error('Original fixed listener preparation command required');
      await run(command[0],command.slice(1));return;
    }
  }
  if(resourceId==='model-proxy'){
    const config=JSON.parse(fs.readFileSync(process.env.AGLIT_PIPELINE_RUNNER_CONFIG));
    await require('./pipeline-package-store.cjs').assertCapacity(lane.store);
    require('./pipeline-model-proxy.cjs').compile(config,lane.source);
    await require('./pipeline-package-store.cjs').assertCapacity(lane.store);
    process.env.AGLIT_PIPELINE_DEPENDENCIES_READY='1';
    await run(command[0],command.slice(1));return;
  }
  // Worker publication compiles web code; desktop native lifecycle hooks are
  // unrelated and can strand dependency installation before compilation.
  let restore=()=>{};
  if(['desktop','public-worker'].includes(resourceId)){
    const paths=resourceId==='public-worker'?[path.relative(lane.source,require('./pipeline-package-root.cjs').pipelinePackageRoot(lane.source)).split(path.sep).join('/')+'/data/generated-enterprise-workspaces.json','packages/public-api-client/src/generated-routes.ts','packages/public-api/remote-access-dist']:['packages/public-api-client/src/generated-routes.ts'];
    const generatedNames=execFileSync('git',['ls-files','-z','--',...paths],{cwd:lane.source}).toString().split('\0').filter(Boolean);
    const crypto=require('node:crypto');
    const files=Object.fromEntries(generatedNames.map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(lane.source,name))).digest('hex')]));
    const native=path.join(require('./pipeline-lane-layout.cjs').sourceCacheRoot(lane.source,job.sha),'generated-source-checkpoints',job.id);fs.mkdirSync(native,{recursive:true,mode:0o700});
    restore=require('./pipeline-ios-generated-source.cjs').preserveGeneratedSource({root:lane.source,source:job.sha,runId:job.id,native,files,generatedNames});
  }
  try{
    await installDependencies({ lane, job, run, runtime:resourceId==='public-worker', stopped:()=>stopping });
    process.env.AGLIT_PIPELINE_DEPENDENCIES_READY = '1';
    await run(command[0], command.slice(1));
  }finally{restore();}
})().catch(error => { console.error('Pipeline build stopped: ' + String(error?.message || error).slice(0, 500) + '; source and cached outputs preserved'); process.exitCode = 1; });
