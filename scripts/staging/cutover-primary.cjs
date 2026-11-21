'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createRequire}=require('node:module');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const execute=promisify(execFile);
const {migratePrimary}=require('./cutover-transaction.cjs');
const {prepareCutoverEngine}=require('./cutover-engine.cjs');
const {verifyCutoverAccount}=require('./cutover-account.cjs');
const {readCutoverPlan}=require('./cutover-plan.cjs');
const {readSharedEngine}=require('./open-orange.cjs');
const {privateJson}=require('./runtime.cjs');

async function executePrimary({state,plan,binding,custody,gateway,previous,next,current,ingress,
  verifyStorageAndSeal,switchSlot,stopApi,startApi,checkReady,checkPublic}) {
  const assertBound=()=>custody.assertInstaller(state,binding.owner,binding.bindingSha256,binding.candidateSourceSha,binding.candidateArtifactSha256);
  assertBound();
  if(JSON.stringify(plan)!==JSON.stringify(readCutoverPlan(state)) || plan.candidateSourceSha!==binding.candidateSourceSha ||
     !previous || !ingress || gateway.upstreamsFile) throw Error('Original single-host migration approval required');
  const lock=path.join(state,'candidate.lock'),root=path.join(state,'migration-efto127');
  const tools=path.join(root,'tools'),captureDir=path.join(root,plan.captureName);
  const deps=createRequire(path.join(tools,'package.json')),rivet=createRequire(deps.resolve('rivetkit'));
  const engineBinary=fs.realpathSync(rivet('@rivetkit/engine-cli').getEnginePath());
  const engine=prepareCutoverEngine({state,artifact:next,endpoint:plan.endpoint,engineBinary,
    tailscaleBinary:'/Applications/Tailscale.app/Contents/MacOS/Tailscale',assertBound});
  const originalKeys=fs.readFileSync(path.join(state,'server/installation-keys.json'));
  const assertInstallationIdentity=()=>{
    if(!fs.readFileSync(path.join(state,'server/installation-keys.json')).equals(originalKeys))throw Error('Original Staging installation identity changed');
  };
  // The normal package check, data import and proof all use original-host private state.
  // Only audited artifact scripts are launched under the original CLI's Node binary.
  const run=async(script,args)=>{
    const file=path.join(next,script);
    if(path.dirname(file)!==next||fs.realpathSync(file)!==file)throw Error('Original migration helper required');
    await execute(process.execPath,[file,...args],{cwd:root,timeout:8*60*1000,maxBuffer:1024*1024,
      env:{HOME:os.homedir(),PATH:path.dirname(process.execPath)+':/usr/bin:/bin',AGLIT_FROZEN_CAPTURE:'1'}})
      .catch(error=>{throw Error('Staging migration helper failed: '+script+' ('+(error.code||error.signal||'failed')+')');});
  };
  const fd=fs.openSync(path.join(lock,'primary-activation.json'),'wx',0o600);
  try { fs.writeFileSync(fd,JSON.stringify({binding,plan,previous,next,engineBinary})); fs.fsyncSync(fd); }
  finally {fs.closeSync(fd);}
  await migratePrimary({state,custody,binding,captureDir,options:{tools},run,candidate:{
    engine,
    activateApi:async()=>{
      assertBound();assertInstallationIdentity();
      verifyStorageAndSeal('open-orange',readSharedEngine(state,true));
      switchSlot(current,previous,next);
      startApi();
      await checkReady();
      await ingress.activate();
    },
    prove:async()=>{
      assertBound();assertInstallationIdentity();
      await verifyCutoverAccount({socket:path.join(lock,'account.sock'),gateway,
        sourceSha:binding.candidateSourceSha,artifactSha256:binding.candidateArtifactSha256,
        accountSha256:plan.accountSha256,assertBound});
    },
    commit:async()=>{
      assertBound();assertInstallationIdentity();
      await checkReady();
      const receipt=privateJson(path.join(state,'server-install-'+path.basename(next),'installation.json'));
      if(receipt.sharedEngineSha256!==readSharedEngine(state,true).sha256)throw Error('Shared Staging installation receipt changed');
    },
    restoreApiSlot:async()=>{
      assertBound();
      if(fs.realpathSync(current)===next){await stopApi();switchSlot(current,next,previous);}
      else if(fs.realpathSync(current)!==previous)throw Error('Unrecognized Staging API slot');
      await ingress.rollback();
    },
    verifyPublic:async({rollback})=>{
      assertInstallationIdentity();
      await checkPublic(rollback?binding.previousSourceSha:binding.candidateSourceSha,
        rollback?binding.previousArtifactSha256:binding.candidateArtifactSha256,rollback?'miniflare':'open-orange');
    },
  }});
}
module.exports={executePrimary};
