'use strict';
// A deny-only adapter for one historical Host pre-package failure grammar.
// It never changes retained state or admits a command. The caller must hold the
// real package lane and revalidate the exact closed predecessor around archival.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const SOURCE='199fa26daeb2ae521f2cfd0fa8552f5c7d275c65';
const PHYSICAL='189CC2C9-A6A2-5CFA-9C9F-BE253C611F74';
const HASHES=Object.freeze({
 'packages/pipeline-app/scripts/package-cd.cjs':'dcbd9c31104d6cf39f1aa19a53e3c409608012ad69c7d9ffa0eba5a05805c25a',
 'packages/pipeline-app/scripts/package-cd-host-mac.cjs':'d6072ef87b292cd683b99772a4d7937b0cecc053b1addee89a1eee2f36c5c3e5',
 'packages/pipeline-app/scripts/package-cd-storage.cjs':'f1b9e14a5a42729fc3f4f2545e88929473c711715868378b9e1a60f3a4c2b781',
 'packages/host-app/scripts/package-commands.cjs':'91d5c492e109849143280249819e65cf0e3a27c159bbcee4fa4070682ebeffaa',
 'scripts/deploy/package-build-receipt.cjs':'3195744e32dc94619c5bb0ff89b3b6755cfc596ce9f76584a31937e106330a7e',
 'scripts/deploy/pipeline-host-dependencies.cjs':'4000c31553ea4bdcf1b3c3c086b96aeb0180d2e69abaed4475769d7adec119a8',
 'packages/host-app/package.json':'6ed400a380cfd71a222646483c9f494c1b158c418bbdb5913eed35d6bcd527d1',
 'package.json':'7bef1a8edbad8c7e1bb42d0dd28acb5d4845bfab3d0018f5b93da28400f0f785',
});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const instant=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const commit=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value);
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const stamp=s=>['dev','ino','size','mode','uid','nlink','mtimeNs','ctimeNs'].map(k=>String(s[k])).join(':');
const need=value=>{if(!value)throw Error('Historical Host pre-package proof unavailable');};
function directory(file,privateOnly=false){
 need(typeof file==='string'&&path.isAbsolute(file)&&path.resolve(file)===file&&fs.realpathSync(file)===file);
 const s=fs.lstatSync(file,{bigint:true});
 need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===BigInt(process.getuid())&&!(s.mode&BigInt(privateOnly?0o077:0o022)));
 return s;
}
function held(file,maximum,privateOnly=true){
 need(fs.realpathSync(file)===file);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const before=fs.fstatSync(fd,{bigint:true});
  need(before.isFile()&&before.nlink===1n&&before.uid===BigInt(process.getuid())&&!(before.mode&BigInt(privateOnly?0o077:0o022))&&before.size>0n&&before.size<=BigInt(maximum));
  const bytes=Buffer.alloc(Number(before.size)+1);let at=0;
  while(at<bytes.length){const n=fs.readSync(fd,bytes,at,bytes.length-at,at);if(!n)break;at+=n;}
  need(BigInt(at)===before.size&&stamp(before)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(before)===stamp(fs.lstatSync(file,{bigint:true})));
  return bytes.subarray(0,at);
 }finally{fs.closeSync(fd);}
}
function absent(file){try{fs.lstatSync(file);return false;}catch(error){if(error.code==='ENOENT')return true;throw error;}}
function noPackageOperation(sourceRoot){
 const root=path.join(os.homedir(),'.aglit-ai','pipelines','release-artifacts','.package-operations-host-app');
 if(absent(root))return;
 const before=directory(root,true),stream=fs.opendirSync(root);let count=0;
 try{
  for(let entry;(entry=stream.readSync())!==null;){
   need(++count<=64&&entry.isDirectory()&&uuid(entry.name));
   const capsule=path.join(root,entry.name);directory(capsule,true);
   const value=JSON.parse(held(path.join(capsule,'operation.json'),65536));
   need(value.kind==='aglit-native-package-build-operation-v1'&&value.version===1&&value.packageName==='host-app'&&value.platform==='mac'&&value.id===entry.name&&
    commit(value.source)&&typeof value.sourceRoot==='string'&&path.isAbsolute(value.sourceRoot)&&path.resolve(value.sourceRoot)===value.sourceRoot&&value.sourceRoot!==sourceRoot);
  }
 }finally{stream.closeSync();}
 need(stamp(before)===stamp(directory(root,true)));
}
function freeze(value){if(value&&typeof value==='object'){for(const item of Object.values(value))freeze(item);Object.freeze(value);}return value;}
function admitHostPrePackageFailure({config,target,state,predecessor}){
 let sourceFd;
 try{
  need(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid?.()===501&&config.branch==='master'&&config.report?.key==='package-cd:agle');
  need(target.id==='host-mac'&&target.package==='packages/host-app'&&target.platform==='darwin'&&(target.buildScript??'build')==='build'&&
   same(target.stages,['canary','verify-canary','default','verify-production']));
  need(state.id===target.id&&state.package===target.package&&state.sha===SOURCE&&state.phase==='build-failed'&&state.stage==='build'&&
   state.failureCommandClosed===false&&same(state.completedStages,[])&&instant(state.startedAt)&&instant(state.failedAt)&&Date.parse(state.startedAt)<=Date.parse(state.failedAt)&&
   state.error==='Mac Host qualified build inputs are unavailable or changed'&&/^[a-f0-9]{64}$/.test(state.nativeBuildInputSha256||''));
  need(predecessor.owner==='host-app'&&predecessor.status==='closed'&&predecessor.target_id===target.id&&predecessor.target_source_commit===SOURCE&&
   predecessor.source_commit===SOURCE&&predecessor.exit_code===1&&predecessor.exit_signal===null&&uuid(predecessor.id)&&commit(predecessor.successor_source)&&predecessor.successor_source!==SOURCE&&
   instant(predecessor.created_at)&&instant(predecessor.finished_at)&&Date.parse(predecessor.created_at)<=Date.parse(state.startedAt)&&Date.parse(state.failedAt)<=Date.parse(predecessor.finished_at)&&
   Number.isSafeInteger(predecessor.worker_pid)&&predecessor.worker_pid>0&&typeof predecessor.worker_birth==='string'&&predecessor.worker_birth.length>0);
  const sourceRoot=target.directory,original=directory(sourceRoot),stateRoot=directory(config.stateDirectory,true);
  sourceFd=fs.openSync(sourceRoot,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_DIRECTORY);
  need(stamp(original)===stamp(fs.fstatSync(sourceFd,{bigint:true})));
  const stateFile=path.join(config.stateDirectory,target.id+'.json'),stateBytes=held(stateFile,1048576);
  need(same(JSON.parse(stateBytes),state));
  directory(path.dirname(target.nativeBuildInput),true);
  const selector=held(target.nativeBuildInput,65536);need(sha(selector)===state.nativeBuildInputSha256);
  const env={...process.env,LC_ALL:'C',GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'};
  const command=(program,args,maximum=1048576)=>execFileSync(program,args,{cwd:sourceRoot,env,timeout:10000,killSignal:'SIGKILL',maxBuffer:maximum,stdio:['ignore','pipe','ignore']});
  const git=args=>command('/usr/bin/git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false','-c','diff.autoRefreshIndex=false',...args]);
  need(git(['rev-parse','HEAD']).toString('utf8').trim()===SOURCE&&git(['status','--porcelain','--untracked-files=normal']).length===0);
  for(const [name,expected]of Object.entries(HASHES)){
   const frozen=git(['show',SOURCE+':'+name]);need(sha(frozen)===expected);
   // Historical dispatcher files can be outside the target's sparse profile.
   // Any materialized source must independently equal the frozen recipe.
   const file=path.join(sourceRoot,name);if(!absent(file))need(held(file,1048576,false).equals(frozen));
  }
  need(JSON.parse(git(['show',SOURCE+':package.json'])).packageManager==='pnpm@12.6.0');
  const hardware=command('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice']);
  const match=/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]+)"/.exec(hardware.toString('utf8'));need(match&&match[1].toUpperCase()===PHYSICAL);
  const processState=spawnSync('/bin/ps',['-p',String(predecessor.worker_pid),'-o','lstart='],{env,encoding:'utf8',timeout:5000,killSignal:'SIGKILL',maxBuffer:4096,stdio:['ignore','pipe','pipe']});
  const observedBirth=processState.stdout?.trim();
  need(!processState.error&&!processState.signal&&!processState.stderr&&[0,1].includes(processState.status)&&
   (processState.status===1?observedBirth==='':typeof observedBirth==='string'&&/^[A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(observedBirth)&&observedBirth!==predecessor.worker_birth));
  const absence=['.deploy-state/host-app-package.json','packages/host-app/.build','node_modules/.pipeline-host-projects','release'];
  for(const name of absence)need(absent(path.join(sourceRoot,name)));
  noPackageOperation(sourceRoot);
  need(stamp(original)===stamp(directory(sourceRoot))&&stamp(original)===stamp(fs.fstatSync(sourceFd,{bigint:true}))&&
   stateRoot.dev===directory(config.stateDirectory,true).dev&&stateRoot.ino===directory(config.stateDirectory,true).ino&&
   held(stateFile,1048576).equals(stateBytes)&&held(target.nativeBuildInput,65536).equals(selector));
  return freeze({kind:'aglit-package-cd-host-prepackage-failure-v1',sourceCommit:SOURCE,sourceRoot,sourceFilesSha256:sha(Buffer.from(JSON.stringify(HASHES))),
   stateSha256:sha(stateBytes),nativeBuildInputSha256:sha(selector),failedAt:state.failedAt,physicalHostUuid:PHYSICAL,uid:501,
   predecessor:{id:predecessor.id,workerPid:predecessor.worker_pid,workerBirth:predecessor.worker_birth,finishedAt:predecessor.finished_at,originalWorkerAbsent:true},
   absent:absence,matchingPackageOperationAbsent:true});
 }catch{return null;}finally{if(sourceFd!==undefined)fs.closeSync(sourceFd);}
}
module.exports={admitHostPrePackageFailure};
