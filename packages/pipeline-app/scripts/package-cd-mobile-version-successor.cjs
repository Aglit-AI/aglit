'use strict';
// A published newer marketing train can make an uploaded TestFlight candidate
// permanently ineligible. Preserve that closed occurrence; build new source.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const {packageVersion}=require('../../../scripts/deploy/package-release-version.cjs');
const {plannedMobileVersion}=require('../../../scripts/deploy/mobile-release-version.cjs');
const {compareVersion,readReleaseWindow}=require('../../../scripts/deploy/ios-release-window.cjs');
const {createAppleReadClient}=require('../../../scripts/deploy/pipeline-mobile-stores.cjs');
const {readMobileCandidate}=require('./package-cd-mobile-candidate.cjs');
const storage=require('./package-cd-storage.cjs');
const commit=/^[a-f0-9]{40}$/;
const git=(directory,args)=>execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','maintenance.auto=false','-c','gc.auto=0',...args],{
 cwd:directory,encoding:'utf8',timeout:15000,maxBuffer:65536,stdio:['ignore','pipe','pipe'],
 env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'},
}).trim();
function applicable(target,state,nextSource){
 return process.platform==='darwin'&&target.package==='packages/mobile-app'&&target.buildScript==='build:ios'&&
  JSON.stringify(target.stages)===JSON.stringify(['testflight','production'])&&state?.id===target.id&&state.package===target.package&&
  state.phase==='waiting'&&state.stage==='production'&&JSON.stringify(state.completedStages)===JSON.stringify(['testflight'])&&
  commit.test(state.sha||'')&&commit.test(nextSource||'')&&state.sha!==nextSource&&state.failedAt==null&&state.error==null&&
  state.recovery===undefined&&state.mobileProductionObservation===undefined&&state.legacyPublicationSettlement===undefined&&state.legacyStageMigrationRequired!==true;
}
/** Provisional read-only eligibility only. The worker repeats this provider
 * observation and proves exact native closure before archiving or admission. */
function newerMobileVersion(target,state,nextSource,candidate,window){
 if(!applicable(target,state,nextSource)||candidate?.sourceCommit!==state.sha||window?.eligible!==false||
   window.reason!=='app-store-version-ahead'||typeof window.baseline?.version!=='string')return undefined;
 git(target.directory,['merge-base','--is-ancestor',state.sha,nextSource]);
 const version=plannedMobileVersion(packageVersion(target.directory,'mobile-app',nextSource,true),window.baseline.version);
 return compareVersion(version,window.baseline.version)>0?version:undefined;
}
function signature(config,target){
 const build=target.buildScript??'build',scope=target.rootScriptScope??'all';
 return JSON.stringify([target.package,path.resolve(target.directory),config.branch,target.stages,target.inputs||[],...(build==='build'?[]:[build]),...(scope==='all'?[]:[{rootScriptScope:scope}])]);
}
function exclusiveOrSame(file,bytes){
 const existing=files.read(file);
 if(existing){if(!existing.bytes.equals(bytes))throw Error('Obsolete mobile archive differs');return existing;}
 let fd;
 try{fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);}
 catch(error){if(error.code!=='EEXIST')throw error;const raced=files.read(file);if(!raced?.bytes.equals(bytes))throw Error('Obsolete mobile archive changed');return raced;}
 try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 files.syncDirectory(path.dirname(file));const saved=files.read(file);if(!saved?.bytes.equals(bytes))throw Error('Obsolete mobile archive readback changed');return saved;
}
/** Called under the actual held package lane after build-gate/capacity admission.
 * No retained state/artifact is rewritten. Ordinary guarded fetch/fast-forward,
 * build, TestFlight and production admission still run for the new source. */
async function preserveObsoleteMobileCandidate({config,target,stateFile,nextSource,assertOrdinaryClosedPredecessor,assertRecoveryClosed}){
 if(config.branch!=='master'||config.report?.key!=='package-cd:agle'||target.platform&&target.platform!=='darwin')return false;
 if(!path.isAbsolute(config.stateDirectory||'')||!path.isAbsolute(target.directory||'')||stateFile!==path.join(config.stateDirectory,target.id+'.json'))throw Error('Original ordinary mobile state required');
 files.directory(config.stateDirectory,true);files.directory(target.directory);
 const original=files.read(stateFile);if(!original)return false;
 const state=JSON.parse(original.bytes);if(!applicable(target,state,nextSource))return false;
 const expectedSignature=signature(config,target);
 if(state.signature!==expectedSignature||typeof assertOrdinaryClosedPredecessor!=='function'||typeof assertRecoveryClosed!=='function')throw Error('Original closed mobile custody required');
 assertRecoveryClosed();
 const candidate=await readMobileCandidate(target,state.sha,state);if(!candidate)return false;
 const configuration=storage.configuration(target.directory,config.stateDirectory),operator=configuration.operatorConfigRoot??configuration.repo;
 const window=await readReleaseWindow(createAppleReadClient(operator),{version:candidate.version,build:candidate.build});
 const version=newerMobileVersion(target,state,nextSource,candidate,window);if(!version)return false;
 const receiptFile=path.join(target.directory,'.deploy-state/mobile-app-ios-package.json'),receipt=files.read(receiptFile);
 if(!receipt)throw Error('Exact uploaded mobile receipt unavailable');
 const built=JSON.parse(receipt.bytes),output=path.join(os.homedir(),'.aglit-ai/release-artifacts/ios');
 if(typeof built.directory!=='string'||! /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(path.relative(output,built.directory))||built.source!==state.sha||built.version!==candidate.version)throw Error('Exact uploaded mobile artifact binding required');
 const checkpointFile=path.join(built.directory,'.aglit-ios-package-upload.json'),checkpoint=files.read(checkpointFile);
 if(!checkpoint)throw Error('Exact uploaded mobile checkpoint unavailable');
 const upload=JSON.parse(checkpoint.bytes);
 if(upload.state!=='uploaded'||upload.binding?.source!==state.sha||upload.binding.version!==candidate.version||upload.binding.build!==candidate.build||upload.binding.sha256!==built.sha256)throw Error('Exact uploaded mobile checkpoint binding required');
 const uploadedAt=new Date(fs.lstatSync(checkpointFile).mtimeMs).toISOString();
 if(Date.parse(uploadedAt)<Date.parse(state.startedAt))throw Error('Uploaded mobile occurrence timestamp differs');
 const checkedAt=Date.now();
 const closure=()=>{
  assertRecoveryClosed();
  const prior=assertOrdinaryClosedPredecessor(state.sha,target.id,uploadedAt);
  if(prior?.owner!=='mobile-app'||prior.target_id!==target.id||prior.status!=='closed'||(prior.target_source_commit??prior.source_commit)!==state.sha||
    prior.successor_source!==nextSource||prior.exit_signal!==null||!Number.isFinite(Date.parse(prior.created_at))||!Number.isFinite(Date.parse(prior.finished_at))||
    Date.parse(prior.created_at)>Date.parse(uploadedAt)||Date.parse(uploadedAt)>Date.parse(prior.finished_at))throw Error('Exact uploaded mobile native closure required');
  return {id:prior.id,owner:prior.owner,targetId:target.id,sourceCommit:state.sha,packageSourceCommit:prior.source_commit,
   sourceEvidence:prior.target_source_evidence,sourceObservedAt:prior.target_source_observed_at,createdAt:prior.created_at,finishedAt:prior.finished_at,
   worker:{pid:prior.worker_pid,birth:prior.worker_birth}};
 };
 const predecessor=closure();
 const unchanged=()=>{
  if(Date.now()-checkedAt>30000||JSON.stringify(closure())!==JSON.stringify(predecessor)||git(target.directory,['rev-parse','HEAD'])!==state.sha||
    git(target.directory,['rev-parse','--show-toplevel'])!==target.directory||git(target.directory,['status','--porcelain','--untracked-files=normal']))throw Error('Obsolete mobile admission changed');
  files.unchanged(stateFile,original);files.unchanged(receiptFile,receipt);files.unchanged(checkpointFile,checkpoint);
 };
 unchanged();
 const fingerprint=files.hash(Buffer.from(JSON.stringify([target.id,state.sha,original.sha256,receipt.sha256,checkpoint.sha256,expectedSignature])));
 const archive=path.join(config.stateDirectory,'recovery','obsolete-mobile-candidates',target.id,fingerprint);
 const recoveryRoot=path.join(config.stateDirectory,'recovery');
 try{fs.mkdirSync(recoveryRoot,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
 files.directory(recoveryRoot);files.syncDirectory(config.stateDirectory);
 for(const directory of [path.dirname(path.dirname(archive)),path.dirname(archive),archive]){await files.privateDirectory(directory);files.syncDirectory(path.dirname(directory));}
 const evidence=Buffer.from(JSON.stringify({kind:'aglit-obsolete-ios-candidate-successor-v1',targetId:target.id,stateFile,stateSha256:original.sha256,
  candidate,uploadedAt,nextSource,version,signature:expectedSignature,baseline:window.baseline,reason:'app-store-version-ahead',predecessor,
  integration:'requires-normal-exact-fetch-and-fast-forward'})+'\n');
 if(evidence.length>65536)throw Error('Bounded obsolete mobile evidence required');
 unchanged();
 const saved=[['state.json',original.bytes],['package-receipt.json',receipt.bytes],['upload-checkpoint.json',checkpoint.bytes],[nextSource+'.json',evidence]].map(([name,bytes])=>{const file=path.join(archive,name);return [file,exclusiveOrSame(file,bytes)];});
 unchanged();for(const [file,record]of saved)files.unchanged(file,record);
 return {nextSource,stateFile,stateSha256:original.sha256,signature:expectedSignature};
}
module.exports={newerMobileVersion,preserveObsoleteMobileCandidate};
