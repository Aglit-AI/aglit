#!/usr/bin/env node
'use strict';
// Explicit idle planning only. No payload cloning or graph removal is admitted.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,spawnSync,execFileSync}=require('node:child_process');
const controls=require('./package-cd-capture-dependencies.cjs');
const dispatch=require('../../packages/pipeline-app/scripts/package-cd-dispatcher.cjs');
const capacity=require('../../packages/pipeline-app/scripts/package-cd-capacity-status.cjs');
const importer=require('./pipeline-pnpm-import.cjs');
const need=(v,m)=>{if(!v)throw Error(m);};
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function held(file){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd,{bigint:true});need(s.isFile()&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&!(s.mode&0o022n)&&s.size>0n&&s.size<4n*1024n**2n,'Owned bounded control required');
  const bytes=fs.readFileSync(fd),stamp=v=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(v[k])).join(':');
  const original=stamp(s);need(stamp(fs.fstatSync(fd,{bigint:true}))===original&&stamp(fs.lstatSync(file,{bigint:true}))===original&&fs.realpathSync(file)===file,'Control changed');
  return {bytes,check(){need(stamp(fs.lstatSync(file,{bigint:true}))===original&&fs.readFileSync(file).equals(bytes),'Original control changed');}};
 }finally{fs.closeSync(fd);}
}
function directory(p){const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(p)===p&&s.uid===process.getuid()&&!(s.mode&0o022),'Original owned canonical directory required');return s;}
const git=(source,...args)=>execFileSync('/usr/bin/git',['--no-optional-locks','-c','core.fsmonitor=false','-C',source,...args],{encoding:'utf8',timeout:10000,maxBuffer:65536,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}}).trim();
async function main(){
 const args=process.argv.slice(2);
 need(args.length===2&&args[0]==='--target'&&/^[a-z0-9-]+$/.test(args[1]),'Use --target <one configured cold target>; plans largest 64 files only. Apply/recovery is not admitted');
 need(process.platform==='darwin'&&process.arch==='arm64'&&os.homedir()==='/Users/admin'&&process.getuid()===501,'Original Agle native owner required');
 const maintenance=controls.maintenanceGuard(),configPath='/Users/admin/.aglit-ai/package-cd/config.json',pipelinePath='/Users/admin/.aglit-ai/pipeline/config.json';
 const selected=held(configPath),pipelineControl=held(pipelinePath),config=JSON.parse(selected.bytes),pipeline=JSON.parse(pipelineControl.bytes);
 need(config.report?.key==='package-cd:agle'&&config.stateDirectory==='/Users/admin/.aglit-ai/package-cd/state','Original Agle selector required');
 const names=['mobile-ios','desktop-mac','web-app','public-api','model-proxy','mobile-android'];
 need(names.includes(args[1]),'Target not in original user CAS role');
 const targets=config.targets.filter(t=>t.id===args[1]);need(targets.length===1,'Exact configured target required');
 const target=targets[0],source=target.directory;need(source==='/Users/admin/Projects/aglit-cd/'+target.id,'Original configured source required');directory(source);
 const revision=git(source,'rev-parse','HEAD');need(/^[a-f0-9]{40}$/.test(revision),'Original source commit required');
 const owner=dispatch.canonicalPackageOwner(target),lane=dispatch.acquirePackageLane(config.stateDirectory,owner);need(!lane.busy,'Package owner busy; graph preserved');
 let laneHeld,fence,closeStore,casLock,casOwner,casBytes,lockCreated=false,childClosed=true;
 const cas='/Users/admin/Library/pnpm/store',casLockPath=cas+'/.aglit-native-sharing-lock',modules=path.join(source,'node_modules');
 const jobId='idle-iap-user-cas-'+crypto.randomUUID();
 const store=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(pipeline),'shared/package-store');
 const unchanged=()=>{maintenance();selected.check();pipelineControl.check();laneHeld?.check();fence?.check();need(capacity.readCapacityOwnership(config.stateDirectory,[owner]).size===0,'Package capacity owner changed');need(git(source,'rev-parse','HEAD')===revision&&!git(source,'status','--porcelain','--untracked-files=no'),'Frozen source changed');};
 try{
  laneHeld=controls.heldPackageLane(config.stateDirectory,owner);fence=controls.dispatchContract();unchanged();
  closeStore=await require('./pipeline-package-store.cjs').acquireStore({store,jobId,wait:false,authorize:async()=>unchanged()});
  require('./pipeline-package-store.cjs').assertIdleLanes(require('./pipeline-build-lane.cjs').pipelineRoot(pipeline));
  directory(cas);directory(cas+'/v11');directory(cas+'/v11/files');directory(modules);
  need(!importer.nativeSharingPending(modules),'Original graph has pending native sharing; preserve it');
  need(!fs.existsSync(casLockPath),'Prior user CAS owner evidence protected; explicit original-owner recovery is required');
  fs.mkdirSync(casLockPath,{mode:0o700});lockCreated=true;casLock=directory(casLockPath);
  casBytes=Buffer.from(JSON.stringify({kind:'aglit-user-cas-sharing-owner-v1',version:1,pid:process.pid,jobId,source,revision,store,cas,mode:'plan',nonce:crypto.randomUUID(),startedAt:Date.now()})+'\n');
  fs.writeFileSync(casLockPath+'/owner.json',casBytes,{flag:'wx',mode:0o600});casOwner=held(casLockPath+'/owner.json');
  const before=fs.statfsSync(modules),freeBefore=before.bavail*before.bsize;
  const run=async(executable,argv,options)=>{
   await new Promise((resolve,reject)=>{let timedOut=false,startError;const child=spawn(executable,argv,{cwd:options.cwd,env:process.env,stdio:['ignore','inherit','inherit'],detached:true});childClosed=false;
    const timer=setTimeout(()=>{timedOut=true;try{process.kill(-child.pid,'SIGTERM');}catch{}},options.timeout);
    const force=setTimeout(()=>{if(!childClosed)try{process.kill(-child.pid,'SIGKILL');}catch{}},options.timeout+10000);
    child.once('error',error=>{startError=error;});
    child.once('close',(code,signal)=>{childClosed=true;clearTimeout(timer);clearTimeout(force);code===0&&!signal&&!timedOut&&!startError?resolve():reject(Error('Native sharing did not complete; preserve original pending evidence'));});
   });
  };
  await importer.shareUserCasGraph({source,modules,store,revision,jobId,run,authorize:async()=>{unchanged();casOwner.check();},userCas:{root:cas,ownerSha256:hash(casBytes),mode:'plan'}});
  unchanged();casOwner.check();const after=fs.statfsSync(modules),freeAfter=after.bavail*after.bsize;
  console.log(JSON.stringify({kind:'aglit-user-cas-sharing-maintenance-v1',target:target.id,source,revision,mode:'plan',freeBefore,freeAfter,netFreeBytes:freeAfter-freeBefore,graphDeleted:false,sourceChanged:false}));
 }finally{
  const pending=()=>{try{return fs.existsSync(path.join(modules,'.aglit-native-sharing/pending.json'));}catch{return true;}};
  if(lockCreated&&casOwner&&childClosed&&!pending()){casOwner.check();const current=directory(casLockPath);need(current.dev===casLock.dev&&current.ino===casLock.ino,'User CAS lock changed');fs.unlinkSync(casLockPath+'/owner.json');fs.rmdirSync(casLockPath);}
  else if(lockCreated)console.error('Original user CAS lock/pending evidence preserved for explicit recovery.');
  closeStore?.();fence?.close();laneHeld?.close();lane.close();
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
