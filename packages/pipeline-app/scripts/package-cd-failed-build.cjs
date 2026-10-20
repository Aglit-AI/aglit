'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const {canonicalPackageOwner}=require('./package-cd-dispatcher.cjs');
const {parsePackageCdRecoveryStatus}=require('../src/package-cd-report.cjs');

const commit=/^[a-f0-9]{40}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const instant=value=>typeof value==='string' && Number.isFinite(Date.parse(value));
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const git=(directory,args)=>execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false','-c','diff.autoRefreshIndex=false','-c','maintenance.auto=false','-c','gc.auto=0',...args],{
  cwd:directory,encoding:'utf8',timeout:15000,maxBuffer:65536,stdio:['ignore','pipe','pipe'],
  env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'},
}).trim();
function releaseSignature(config,target) {
  const build=target.buildScript??'build',scope=target.rootScriptScope??'all';
  return JSON.stringify([target.package,path.resolve(target.directory),config.branch,target.stages,target.inputs||[],...(build==='build'?[]:[build]),...(scope==='all'?[]:[{rootScriptScope:scope}]),...(target.nativeBuildInput===undefined?[]:[{nativeBuildInput:target.nativeBuildInput}])]);
}
function recoveryClosed(state) {
  if (state.recovery===undefined) return true;
  const recovery=parsePackageCdRecoveryStatus(state.recovery);
  const terminal=recovery.status==='completed' || recovery.status==='blocked' && ['retry-failed','stale-state','configuration-changed','source-changed'].includes(recovery.reason);
  return terminal && Date.parse(recovery.completedAt)>=Date.parse(state.failedAt);
}
// A partial or foreign file is preserved. Only a byte-identical, privately held
// archive is idempotent; no rewrite, rename, unlink or repair is authorized here.
function exclusiveOrSame(file,bytes) {
  const existing=files.read(file);
  if (existing) {
    if (!existing.bytes.equals(bytes)) throw Error('Closed build archive differs; preserve the original evidence');
    return existing;
  }
  let descriptor;
  try { descriptor=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600); }
  catch(error) {
    if (error.code!=='EEXIST') throw error;
    const raced=files.read(file);
    if (!raced?.bytes.equals(bytes)) throw Error('Closed build archive ownership changed');
    return raced;
  }
  try { fs.writeFileSync(descriptor,bytes);fs.fsyncSync(descriptor); }
  finally { fs.closeSync(descriptor); }
  files.syncDirectory(path.dirname(file));
  const saved=files.read(file);
  if (!saved?.bytes.equals(bytes)) throw Error('Closed build archive bytes changed');
  return saved;
}

/** Preserve an ordinary target's closed build failure before a NEW source cycle.
 * Call only after fresh build-gate/capacity and matching-Retry checks. Native
 * callbacks close over the actual held package lane/serial runner and recovery
 * journal; caller-supplied IDs, a missing PID or a state marker alone grant none.
 * nextSource is a candidate from native integrated-head admission. This archive
 * is NOT ancestry or publication proof: the ordinary release must still perform
 * its exact watched fetch/fast-forward and verify the resulting admitted SHA. */
async function preserveClosedOccurrence({config,target,stateFile,nextSource,assertOrdinaryClosedPredecessor,serialOwner,assertRecoveryClosed},verification=false) {
  if (!['darwin','win32'].includes(process.platform) || config.branch!=='master' || target.platform && target.platform!==process.platform ||
      !commit.test(nextSource||'')) return false;
  if (typeof target.id!=='string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(target.id) || !path.isAbsolute(config.stateDirectory) ||
      !path.isAbsolute(target.directory) || typeof stateFile!=='string' || !path.isAbsolute(stateFile)) throw Error('Original ordinary target state required');
  const attempt=path.dirname(stateFile),occurrence=path.relative(path.join(config.stateDirectory,'build-attempts',target.id),attempt);
  const completedAttempt=process.platform==='darwin' && uuid.test(occurrence) && path.basename(stateFile)==='state.json' && samePath(target.directory,path.join(attempt,'source'));
  // A completed first recovery intent later runs ordinary CD in its own source.
  // Its caller must first verify that completed record's retained bindings.
  if (!samePath(stateFile,path.join(config.stateDirectory,target.id+'.json')) && !completedAttempt) throw Error('Original ordinary target state path required');
  files.directory(config.stateDirectory,true);
  files.directory(target.directory);
  const original=files.read(stateFile);
  if (!original) throw Error('Original failed build state unavailable');
  const state=JSON.parse(original.bytes);
  const matchingFailure=verification
    ? process.platform==='darwin' && target.package==='packages/model-proxy-service' && (target.buildScript??'build')==='build' &&
      JSON.stringify(target.stages)===JSON.stringify(['default','verify-production']) && state.phase==='waiting' && state.stage==='verify-production' &&
      JSON.stringify(state.completedStages)===JSON.stringify(['default']) && typeof state.error==='string' && state.error.length>0
    : state.phase==='build-failed' && state.stage==='build' && Array.isArray(state.completedStages) && state.completedStages.length===0;
  const historicalHost=!verification&&process.platform==='darwin'&&target.package==='packages/host-app'&&state.failureCommandClosed===false;
  if (!matchingFailure || state.failureCommandClosed!==true&&!historicalHost || state.id!==target.id || state.package!==target.package ||
      !commit.test(state.sha||'') || state.sha===nextSource || !instant(state.failedAt) ||
      state.legacyPublicationSettlement!==undefined || state.legacyStageMigrationRequired===true || !recoveryClosed(state)) return false;
  const signature=releaseSignature(config,target);
  if (state.signature!==signature || typeof assertRecoveryClosed!=='function') throw Error('Original failed build configuration and recovery custody required');
  if(verification){
    const scripts=JSON.parse(git(target.directory,['show',state.sha+':'+target.package+'/package.json'])).scripts;
    if(scripts?.['deploy:verify-production']!=='node scripts/deploy-package.mjs --verify-production'||
      Object.hasOwn(scripts,'predeploy:verify-production')||Object.hasOwn(scripts,'postdeploy:verify-production'))return false;
  }
  const owner=canonicalPackageOwner(target);
  let originalPredecessor;
  function nativeClosure() {
    assertRecoveryClosed();
    if (process.platform==='win32') {
      if (typeof serialOwner!=='function' || serialOwner()!==true) throw Error('Original exclusive Windows runner required');
      return {kind:'original-exclusive-serial-runner-v1',platform:'win32',sourceCommit:state.sha,failedAt:state.failedAt,failureCommandClosed:true};
    }
    if (typeof assertOrdinaryClosedPredecessor!=='function') throw Error('Original package lane predecessor required');
    const previous=assertOrdinaryClosedPredecessor(state.sha,target.id,state.failedAt);
    const admittedSource=previous?.target_source_commit??previous?.source_commit;
    if (!previous || previous.owner!==owner || previous.target_id!==target.id || previous.status!=='closed' || admittedSource!==state.sha || previous.successor_source!==nextSource ||
        previous.exit_signal!==null || !instant(previous.created_at) || !instant(previous.finished_at) ||
        Date.parse(previous.created_at)>Date.parse(state.failedAt) || Date.parse(state.failedAt)>Date.parse(previous.finished_at)) throw Error('Exact failed build command closure required');
    originalPredecessor=previous;
    return {kind:'package-dispatch-closed-v1',id:previous.id,owner,targetId:target.id,sourceCommit:admittedSource,packageSourceCommit:previous.source_commit,
      sourceEvidence:previous.target_source_evidence,sourceObservedAt:previous.target_source_observed_at,createdAt:previous.created_at,finishedAt:previous.finished_at,
      worker:{pid:previous.worker_pid,birth:previous.worker_birth}};
  }
  function sourceUnchanged() {
    if (!samePath(git(target.directory,['rev-parse','--show-toplevel']),target.directory) || git(target.directory,['rev-parse','HEAD'])!==state.sha ||
        git(target.directory,['status','--porcelain','--untracked-files=normal'])) throw Error('Closed failed build source changed');
    files.unchanged(stateFile,original);
  }
  const predecessor=nativeClosure();
  const preparationProof=()=>historicalHost?require('./package-cd-host-prepackage-failure.cjs').admitHostPrePackageFailure({config,target,state,predecessor:originalPredecessor}):null;
  const prePackageFailure=preparationProof();
  if(historicalHost&&!prePackageFailure)return false;
  sourceUnchanged();
  const fingerprint=files.hash(Buffer.from(JSON.stringify([target.id,state.sha,state.stage,state.failedAt,original.sha256,signature])));
  const root=path.join(config.stateDirectory,'recovery',verification?'closed-verifications':'closed-builds',target.id,fingerprint);
  for (const directory of [path.dirname(path.dirname(path.dirname(root))),path.dirname(path.dirname(root)),path.dirname(root),root]) {
    if(verification && directory===path.join(config.stateDirectory,'recovery')){
      // Existing recovery consumers share this owned parent. Its children and
      // receipts remain private inside the already-private state directory.
      try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
      files.directory(directory);
    }else await files.privateDirectory(directory);
    files.syncDirectory(path.dirname(directory));
  }
  // Different newer candidates retain separate admissions of the SAME exact
  // archived failure. Stable predecessor fields permit byte-identical restarts.
  const receipt=Buffer.from(JSON.stringify({kind:verification?'aglit-closed-verification-successor-v1':prePackageFailure?'aglit-closed-host-prepackage-successor-v1':'aglit-closed-build-successor-v1',targetId:target.id,package:target.package,sourceCommit:state.sha,
    failedAt:state.failedAt,signature,stateFile,stateSha256:original.sha256,nextSource,integration:'requires-normal-exact-fetch-and-fast-forward',predecessor,...(prePackageFailure?{prePackageFailure}:{})})+'\n');
  if (receipt.length>65536) throw Error('Bounded closed build archive required');
  const stateArchive=path.join(root,'failed-state.json'),admissionArchive=path.join(root,nextSource+'.json');
  const assertUnchanged=()=>{
    if (JSON.stringify(nativeClosure())!==JSON.stringify(predecessor)) throw Error('Closed build predecessor changed');
    if(prePackageFailure&&JSON.stringify(preparationProof())!==JSON.stringify(prePackageFailure))throw Error('Historical Host pre-package proof changed');
    sourceUnchanged();
  };
  assertUnchanged();
  const archivedState=exclusiveOrSame(stateArchive,original.bytes);
  const archivedAdmission=exclusiveOrSame(admissionArchive,receipt);
  assertUnchanged();
  files.unchanged(stateArchive,archivedState);files.unchanged(admissionArchive,archivedAdmission);
  return verification?{nextSource,stateFile,stateSha256:original.sha256,signature}:true;
}
const preserveClosedFailure=input=>preserveClosedOccurrence(input);
const preserveClosedVerificationFailure=input=>preserveClosedOccurrence(input,true);
module.exports={preserveClosedFailure,preserveClosedVerificationFailure};
