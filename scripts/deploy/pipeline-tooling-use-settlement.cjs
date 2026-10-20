'use strict';
// Exact closed failed BUILD uses only. Preserve original pin bytes and all source,
// job, lifecycle and publication records; retirement is a separate collector.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const policy=require('./pipeline-package-store.cjs');
const {pipelineRoot}=require('./pipeline-build-lane.cjs');
const {buildWorkspace}=require('./pipeline-build-workspace.cjs');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const requireCondition=(ok,reason)=>{if(!ok)throw Error(reason);};
function directory(file){const s=fs.lstatSync(file);requireCondition(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&!(s.mode&0o022)&&fs.realpathSync(file)===file,'Original owned canonical tooling directory required');return {path:file,dev:s.dev,ino:s.ino};}
function bytes(file){const s=fs.lstatSync(file);requireCondition(s.isFile()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&s.nlink===1&&!(s.mode&0o077)&&s.size<=65536&&fs.realpathSync(file)===file,'Original private bounded tooling evidence required');return fs.readFileSync(file);}
function durable(file,value,exclusive=true){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|(exclusive?fs.constants.O_EXCL:fs.constants.O_TRUNC)|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}const dir=fs.openSync(path.dirname(file),fs.constants.O_RDONLY);try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}}
function run(executable,args){const r=spawnSync(executable,args,{encoding:'utf8',timeout:10000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']});requireCondition(!r.error&&r.status===0,'Tooling native evidence unavailable');return r.stdout.trim();}
function dead(pid){requireCondition(Number.isSafeInteger(pid)&&pid>0,'Original tooling PID required');try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')return;}throw Error('Original tooling owner remains active or unknown');}
function observation(file){
 const raw=bytes(file),v=JSON.parse(raw);
 requireCondition(Object.keys(v).sort().join(',')==='action,authority,evidence,failedUpdatedAt,jobId,observedAt,sha,status'&&v.action==='build'&&v.status==='failed'&&['authenticated-pipeline-ui','authenticated-pipeline-runner'].includes(v.authority)&&uuid.test(v.jobId)&&/^[a-f0-9]{40}$/.test(v.sha)&&typeof v.observedAt==='number'&&Date.now()/1000-v.observedAt>=0&&Date.now()/1000-v.observedAt<=900&&Number.isSafeInteger(v.failedUpdatedAt)&&v.failedUpdatedAt>0&&v.failedUpdatedAt<=v.observedAt*1000&&typeof v.evidence==='string'&&v.evidence.length>0&&v.evidence.length<=1024,'Fresh authenticated original failed build observation required');
 return {value:v,digest:hash(raw)};
}
function noReferences(parent){
 const expression=parent.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const p=spawnSync('/usr/bin/pgrep',['-f',expression],{encoding:'utf8',timeout:5000,maxBuffer:32768});
 requireCondition(!p.error&&p.status===1&&!p.stdout.trim()&&!p.stderr.trim(),'Native tooling process reference is active or unknown');
 const l=spawnSync('/usr/sbin/lsof',['-nP','+D',parent],{encoding:'utf8',timeout:60000,maxBuffer:262144});
 requireCondition(!l.error&&l.status===1&&!l.stdout.trim()&&!l.stderr.trim(),'Scoped tooling open-file inventory is busy or unavailable');
}
function inspect(config,owner){
 const root=path.join(pipelineRoot(config),'release-tooling');directory(root);
 // Audit parents outlive the source checkout. Bound those records separately
 // so preserved evidence cannot exhaust the materialized-source admission.
 const entries=fs.readdirSync(root,{withFileTypes:true});
 requireCondition(entries.length<=4096,'Bounded tooling audit catalog exceeded');
 const names=[];
 for(const entry of entries){
  requireCondition(entry.isDirectory()&&!entry.isSymbolicLink(),'Unknown tooling catalog entry; original contents preserved');
  try{fs.lstatSync(path.join(root,entry.name,'source'));}
  catch(error){if(error.code==='ENOENT')continue;throw error;}
  names.push(entry.name);
 }
 requireCondition(names.length<=128,'Bounded materialized tooling inventory exceeded');
 const candidates=[];
 for(const name of names.filter(n=>/^runner-[a-f0-9]{40}$/.test(n))){
  const parent=path.join(root,name),source=path.join(parent,'source'),file=path.join(parent,'lifecycle.json'),uses=path.join(parent,'runtime-uses');
  if(!fs.existsSync(file)||!fs.existsSync(source))continue;
  // Unknown records cannot be adopted or ranked as trustworthy snapshots.
  try{directory(parent);directory(source);directory(uses);const life=JSON.parse(bytes(file));if(life.version!==1||life.source!==source||life.sha!==name.slice(7)||!Number.isSafeInteger(life.createdAt))continue;candidates.push({parent,source,file,uses,life});}catch{}
 }
 candidates.sort((a,b)=>b.life.createdAt-a.life.createdAt);
 const matches=[];
 for(const [index,s] of candidates.entries()){
  const names=fs.readdirSync(s.uses);requireCondition(names.length<=128,'Bounded tooling uses exceeded');
  for(const name of names){
   if(!/^[1-9][0-9]*-[a-f0-9-]{36}\.json$/.test(name))continue;
   const pin=path.join(s.uses,name),raw=bytes(pin),p=JSON.parse(raw);
   if(p.jobId!==owner.jobId)continue;
   requireCondition(index>=2,'Current and previous tooling snapshots are protected');
   requireCondition(![config.repo,config.runnerDependencyRoot,config.modelProxyCompilerRoot,config.operatorConfigRoot,path.resolve(__dirname,'../..')].filter(Boolean).some(x=>x===s.source||x.startsWith(s.parent+path.sep)),'Configured tooling snapshot is protected');
   requireCondition(Object.keys(p).sort().join(',')==='jobId,pid,source,startedAt,version'&&p.version===1&&p.source===s.source&&name.startsWith(p.pid+'-')&&Number.isSafeInteger(p.startedAt)&&p.startedAt>=s.life.createdAt&&Number.isSafeInteger(s.life.completedAt)&&s.life.completedAt>=p.startedAt,'Completed original tooling lifecycle required');
   dead(p.pid);
   const marker=path.join(s.parent,'source-owner.json'),markerBytes=bytes(marker);
   requireCondition(require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,s.source,JSON.parse(markerBytes))&&run('git',['-C',s.source,'rev-parse','HEAD'])===s.life.sha,'Original tooling source identity required');
   run('git',['-C',config.repo,'merge-base','--is-ancestor',s.life.sha,'origin/master']);
   const workspace=buildWorkspace(config,owner.jobId);directory(workspace.root);
   requireCondition(!fs.existsSync(path.join(workspace.root,'resource-lifecycle.json')),'Resource publication uses are protected');
   const native=bytes(workspace.manifest),job=JSON.parse(native);
   // These are all canonical BUILD modes. A closed failed desktop build has
   // the same runtime-use custody as a host build; resource publication stays
   // protected above, and fresh authenticated failed-owner authority is required.
   requireCondition(job.version===2&&job.jobId===owner.jobId&&job.source===owner.sha&&job.ownerPid===p.pid&&job.state==='failed'&&job.finished===true&&Array.isArray(job.children)&&job.children.length===0&&['host-controller','native','managed-shell','managed-runtime'].includes(job.buildMode)&&job.outputs===workspace.outputs&&Number.isSafeInteger(job.createdAt)&&job.createdAt>=p.startedAt&&job.createdAt<=owner.failedUpdatedAt,'Original closed failed build receipt required');
   matches.push({parent:directory(s.parent),source:s.source,sha:s.life.sha,pin,pinSha256:hash(raw),lifecycleSha256:hash(bytes(s.file)),sourceOwnerSha256:hash(markerBytes),manifest:workspace.manifest,manifestSha256:hash(native),pid:p.pid});
  }
 }
 requireCondition(matches.length===1,'Exactly one positively owned closed tooling use required');
 noReferences(matches[0].parent.path);return matches[0];
}
async function settleClosedToolingUse({config,apply,observationFile,assertRecoveryLease}){
 requireCondition(process.platform==='darwin','Native macOS tooling settlement required');
 const pipeline=pipelineRoot(config),close=await policy.acquireStore({store:path.join(pipeline,'shared/package-store'),jobId:'idle-closed-tooling-use-settlement',wait:false});
 let unlock;
 try{
  const idle=()=>{assertRecoveryLease();policy.assertIdleLanes(pipeline);};idle();
  const proof=observation(observationFile),owner=proof.value,original=inspect(config,owner);
  const evidence=path.join(config.stateDirectory,'tooling-use-settlement');if(!fs.existsSync(evidence))fs.mkdirSync(evidence,{mode:0o700});directory(evidence);requireCondition(!(fs.lstatSync(evidence).mode&0o077),'Private tooling settlement audit required');
  const plan={version:1,kind:'closed-failed-tooling-use-v1',jobId:owner.jobId,source:owner.sha,failedUpdatedAt:owner.failedUpdatedAt,original};
  const planFile=path.join(evidence,owner.jobId+'-plan.json'),intent=path.join(evidence,owner.jobId+'-intent.json');requireCondition(!fs.existsSync(intent),'Prior tooling settlement intent is protected');
  if(!apply){const temporary=planFile+'.'+process.pid+'.tmp';durable(temporary,plan);fs.renameSync(temporary,planFile);console.log(JSON.stringify({toolingUseSettlement:{action:'would-settle',planFile,plan}}));return;}
  requireCondition(JSON.stringify(JSON.parse(bytes(planFile)))===JSON.stringify(plan),'Original reviewed tooling settlement plan changed');
  const lock=path.join(original.parent.path,'.lifecycle-lock');fs.mkdirSync(lock,{mode:0o700});unlock=()=>fs.rmdirSync(lock);
  idle();requireCondition(observation(observationFile).digest===proof.digest&&JSON.stringify(inspect(config,owner))===JSON.stringify(original),'Original tooling evidence changed');
  const archive=path.join(original.parent.path,'settled-failed-runtime-uses');if(!fs.existsSync(archive))fs.mkdirSync(archive,{mode:0o700});directory(archive);
  const target=path.join(archive,path.basename(original.pin));requireCondition(!fs.existsSync(target),'Existing settled pin is protected');
  durable(intent,{version:1,state:'settling',plan,observationSha256:proof.digest,target});
  idle();requireCondition(observation(observationFile).digest===proof.digest&&hash(bytes(original.pin))===original.pinSha256,'Fresh tooling settlement proof changed');dead(original.pid);
  fs.renameSync(original.pin,target);requireCondition(hash(bytes(target))===original.pinSha256,'Original moved tooling pin differs');
  for(const directory of [path.dirname(original.pin),archive]){const fd=fs.openSync(directory,fs.constants.O_RDONLY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
  durable(intent,{version:1,state:'completed',plan,observationSha256:proof.digest,target},false);
  console.log(JSON.stringify({toolingUseSettlement:{action:'settled',jobId:owner.jobId,intent,originalPinBytesRetained:true,sourceAndLifecycleUnchanged:true}}));
 }finally{try{if(unlock)unlock();}finally{close();}}
}
module.exports={settleClosedToolingUse};
