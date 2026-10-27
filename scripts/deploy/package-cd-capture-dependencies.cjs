'use strict';
// Optional maintenance of CLOSED capture dependencies. This is not a source,
// Git-lock, release-artifact, shared-store or generic normal-output collector.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID,createHash}=require('node:crypto'),{spawn,spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const digest=b=>createHash('sha256').update(b).digest('hex');
const need=(v,m)=>{if(!v)throw Error(m);},equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const fresh=require('../../packages/pipeline-app/scripts/package-cd-build-current.cjs');
const dispatch=require('../../packages/pipeline-app/scripts/package-cd-dispatcher.cjs');
const capacity=require('../../packages/pipeline-app/scripts/package-cd-capacity-status.cjs');
const refs=require('./package-output-references.cjs');
function ownedDirectory(p){const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&!(s.mode&0o077)&&fs.realpathSync(p)===p,'Private canonical capture maintenance directory required');}
function read(file){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd,{bigint:true});need(s.isFile()&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&!(s.mode&0o022n)&&s.size>0n&&s.size<=4n*1024n**2n&&fs.realpathSync(file)===file,'Owned bounded capture selector required');const value=fs.readFileSync(fd);const stamp=v=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(v[k]));need(equal(stamp(s),stamp(fs.fstatSync(fd,{bigint:true})))&&equal(stamp(s),stamp(fs.lstatSync(file,{bigint:true}))),'Capture selector changed');return {value,sha256:digest(value),native:stamp(s)};}finally{fs.closeSync(fd);}}
function write(file,value){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}const directory=fs.openSync(path.dirname(file),fs.constants.O_RDONLY);try{fs.fsyncSync(directory);}finally{fs.closeSync(directory);}}
function nativeOwner(){const r=spawnSync('/usr/bin/python3',[path.join(__dirname,'package-output-native-occurrence.py'),String(process.pid)],{encoding:'utf8',timeout:5000,maxBuffer:4096,stdio:['ignore','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original native collector occurrence unavailable');return JSON.parse(r.stdout);}
function current(config,target,options){let journal;try{journal=fresh.createBuildJournal(config.stateDirectory,true);need(journal&&typeof journal.closedDependencyCaptures==='function','Original capture dependency journal required');return journal.closedDependencyCaptures(target.id,options);}finally{journal?.close();}}
function assertHeld(binding){for(const b of binding){const s=fs.fstatSync(b.fd,{bigint:true}),n=fs.lstatSync(b.file,{bigint:true});need(b.keys.every(k=>s[k]===b.identity[k]&&n[k]===b.identity[k])&&fs.realpathSync(b.file)===b.file,'Original capture lane identity changed');}}
function heldPackageLane(stateDirectory,owner){
 const file=path.join(stateDirectory,'package-dispatch',owner+'-lease.sqlite'),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let closed=false;
 try{const identity=fs.fstatSync(fd,{bigint:true}),keys=['dev','ino','mode','uid','gid','nlink','birthtimeNs'];need(identity.isFile()&&identity.uid===BigInt(process.getuid())&&identity.nlink===1n&&!(identity.mode&0o077n),'Original private package lane required');const binding=[{fd,file,identity,keys}];assertHeld(binding);return {check(){need(!closed,'Original package lane guard closed');assertHeld(binding);},close(){if(!closed){closed=true;fs.closeSync(fd);}}};}catch(error){fs.closeSync(fd);throw error;}
}
function dispatchContract(){
 const relative='../../packages/pipeline-app/scripts/package-cd-dispatch-reservation.cjs',filename=require.resolve(relative),before=read(filename),module=require(relative);
 need(module.supportsDispatchReservation('darwin')===true&&module.supportsDispatchReservation('win32')===false&&module.supportsDispatchReservation('linux')===false,'Reviewed native package-lane dispatch contract required');
 // A metadata coordinator intentionally keeps runner-lock.sqlite open while
 // normal workers run under their separate canonical package SQLite lanes.
 // Never block cleanup on that coordinator or wait on its read transaction.
 return {check(){need(read(filename).sha256===before.sha256,'Native dispatch contract changed');},close(){}};
}
function cursorRead(file,configurationSha256){
 if(!fs.existsSync(file))return {kind:'aglit-capture-dependency-cursor-v1',version:1,configurationSha256,nextTarget:null,before:{}};
 const value=JSON.parse(read(file).value);need(equal(Object.keys(value).sort(),['kind','version','configurationSha256','nextTarget','before'].sort())&&value.kind==='aglit-capture-dependency-cursor-v1'&&value.version===1&&/^[a-f0-9]{64}$/.test(value.configurationSha256)&&value.before&&typeof value.before==='object'&&!Array.isArray(value.before)&&Object.keys(value.before).length<=32&&(value.nextTarget===null||/^[a-z0-9][a-z0-9-]{0,63}$/.test(value.nextTarget))&&Object.entries(value.before).every(([k,v])=>/^[a-z0-9][a-z0-9-]{0,63}$/.test(k)&&(v===null||Number.isSafeInteger(v)&&v>0)),'Original capture cursor required');
 return value.configurationSha256===configurationSha256?value:{kind:value.kind,version:1,configurationSha256,nextTarget:null,before:{}};
}
function plannedTargetsUnselected(snapshot,source,targets){
 need(snapshot.complete&&snapshot.matches.length===0&&Array.isArray(snapshot.references)&&Array.isArray(snapshot.controls)&&Array.isArray(targets)&&targets.length>0&&targets.length<=128,'Complete original capture planned-input projection required');
 const aliases=new Map();for(const c of snapshot.controls)if(typeof c.nativeReferenceResolution==='string'){const prior=aliases.get(c.path);need(prior===undefined||prior===c.nativeReferenceResolution,'Capture reference alias changed inside snapshot');aliases.set(c.path,c.nativeReferenceResolution);}
 const seen=new Set();for(const target of targets){const relative=path.relative(source,target.path);need(equal(Object.keys(target).sort(),['path','dev','ino','mtimeNs','ctimeNs'].sort())&&(relative==='node_modules'||/^packages\/[a-z0-9-]+\/node_modules$/.test(relative))&&!seen.has(target.path)&&fs.realpathSync(target.path)===target.path,'Exact canonical planned dependency target required');seen.add(target.path);
  for(const r of snapshot.references){const resolved=aliases.get(r.exactPath);need(typeof resolved==='string','Original capture reference alias evidence required');need(!refs.overlaps(r.exactPath,target.path)&&!refs.overlaps(resolved,target.path),'A planned capture dependency root is a selected input');}
 }
 return targets.length;
}
async function nativeSelection({authorityFile,apply,beforeCommit,remainingMs=180000}){
 need(Number.isSafeInteger(remainingMs)&&remainingMs>0&&remainingMs<=180000,'Bounded remaining capture pass time required');
 const nativeDeadline=Date.now()+remainingMs;
 const child=spawn('/usr/bin/python3',[path.join(__dirname,'package-cd-capture-dependencies.py'),apply?'--apply':'--plan',authorityFile],{stdio:['pipe','pipe','pipe'],env:{...process.env,AGLIT_PIPELINE_RUNNER_CONFIG:path.join(fs.realpathSync(os.userInfo().homedir),'.aglit-ai/pipeline/config.json'),PYTHONDONTWRITEBYTECODE:'1'}});
 let stdout='',stderr='',pending=Promise.resolve(),failure,final,closed=false;const readyTimings=[];
 const maximum=4*1024**2,deadline=setTimeout(()=>{failure??=Error('Capture native retirement deadline; preserve custody');child.stdin.end();child.kill('SIGTERM');},remainingMs);
 child.stderr.on('data',b=>{stderr+=b;if(stderr.length>65536){failure??=Error('Capture native diagnostic bound');child.stdin.end();}});
 child.stdout.on('data',b=>{
  stdout+=b;if(stdout.length>maximum){failure??=Error('Capture native record bound');child.stdin.end();return;}
  let split;while((split=stdout.indexOf('\n'))>=0){const line=stdout.slice(0,split);stdout=stdout.slice(split+1);pending=pending.then(async()=>{
   if(failure)return;const row=JSON.parse(line);
   if(row.state==='ready'){
    need(apply&&Number.isInteger(row.index)&&row.index>=0&&row.index<128&&typeof row.path==='string'&&/^[a-f0-9]{64}$/.test(row.planSha256||'')&&/^[a-f0-9-]{36}$/.test(row.token||''),'Exact original capture ready frame required');
    // A root that has not been claimed can be deferred without stranding
    // earlier completed roots. Leave enough time for a full strict pair and
    // stop before committing a root when the remaining budget is short.
    need(readyTimings.length<128,'Capture ready timing bound');const timing={index:row.index,readyAt:Date.now(),checkStartedAt:null,checkCompletedAt:null,commandSentAt:null,stopped:false};readyTimings.push(timing);
    let stop=Date.now()+90000>=nativeDeadline;
    if(!stop){timing.checkStartedAt=Date.now();try{stop=await beforeCommit(row)===false;}catch(error){failure??=error;stop=true;}finally{timing.checkCompletedAt=Date.now();}}
    need(!closed&&Date.now()<nativeDeadline,'Original capture child closed or pass deadline elapsed');timing.stopped=stop;timing.commandSentAt=Date.now();child.stdin.write(JSON.stringify({index:row.index,planSha256:row.planSha256,token:row.token,...(stop?{stop:true}:{})})+'\n');
   }else{need(!final,'One capture terminal result required');final=row;}
  }).catch(error=>{failure??=error;child.stdin.end();});}
 });
 const outcome=await new Promise(resolve=>{child.once('error',error=>{failure??=error;});child.once('close',(code,signal)=>{closed=true;resolve({code,signal});});});
 clearTimeout(deadline);await pending;need(!failure&&!outcome.signal&&outcome.code===0&&!stderr&&stdout===''&&final&&['planned','retired','partially-retired','deferred'].includes(final.state),'Capture dependencies preserved: '+String(failure?.message||stderr||final?.reason||'native closure unavailable').slice(0,240));return {...final,readyTimings,nativeChildClosedAt:Date.now()};
}
async function collect({pipelineConfig,assertMaintenance,apply=true,targetId,requestId,maximum=4}){
 need(process.platform==='darwin'&&typeof assertMaintenance==='function'&&Number.isInteger(maximum)&&maximum>=1&&maximum<=4,'Original bounded Mac maintenance required');
 const scoped=requestId!==undefined;
 need(targetId===undefined||typeof targetId==='string'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(targetId),'Exact capture target required');
 need(!scoped||targetId!==undefined&&typeof requestId==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId),'Exact capture request and target required');
 const passDeadline=Date.now()+180000;
 const home=fs.realpathSync(os.userInfo().homedir),configurationPath=path.join(home,'.aglit-ai/package-cd/config.json'),selector=read(configurationPath),config=JSON.parse(selector.value);
 need(config.stateDirectory===path.join(home,'.aglit-ai/package-cd/state')&&config.branch==='master'&&config.report?.key==='package-cd:agle'&&Array.isArray(config.targets),'Canonical captured source selector required');
 let selected=config.targets.filter(t=>fresh.supported(config,t)&&(!targetId||t.id===targetId));
 need(targetId===undefined||selected.length===1,'Original selected capture target required');
 const ledger=path.join(config.stateDirectory,'capture-dependency-retention');if(!fs.existsSync(ledger))fs.mkdirSync(ledger,{mode:0o700});ownedDirectory(ledger);const cursorFile=path.join(ledger,'cursor.json'),cursor=scoped?{before:{},nextTarget:null}:cursorRead(cursorFile,selector.sha256);
 if(cursor.nextTarget){const index=selected.findIndex(t=>t.id===cursor.nextTarget);if(index>=0)selected=[...selected.slice(index),...selected.slice(0,index)];}
 const cursorFiles=require('./package-receipt-files.cjs');let cursorOriginal=scoped?null:cursorFiles.read(cursorFile);const persistCursor=()=>{cursorFiles.replace(cursorFile,JSON.stringify(cursor)+'\n',cursorOriginal);cursorOriginal=cursorFiles.read(cursorFile);};
 const store=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(pipelineConfig),'shared/package-store'),policy=require('./pipeline-package-store.cjs');
 assertMaintenance();const closeStore=await policy.acquireStore({store,jobId:'idle-package-cd-capture-dependency-retention',wait:false});const results=[];let attempted=0;
 try{for(const target of selected){
  if(attempted>=maximum||Date.now()+5000>=passDeadline)break;
  const owner=dispatch.canonicalPackageOwner(target);let lane,fence,laneIdentity;
  try{
   assertMaintenance();lane=dispatch.acquirePackageLane(config.stateDirectory,owner);if(lane.busy){results.push({target:target.id,state:'preserved',reason:'package-owner-busy'});continue;}
   laneIdentity=heldPackageLane(config.stateDirectory,owner);fence=dispatchContract();const originalBefore=scoped?undefined:cursor.before[target.id]??undefined;
   const inspect=()=>{assertMaintenance();laneIdentity.check();fence.check();need(read(configurationPath).sha256===selector.sha256&&capacity.readCapacityOwnership(config.stateDirectory,[owner]).size===0,'Capture current package ownership changed');return current(config,target,scoped?{requestId}:{beforeSequence:originalBefore});};
   const original=inspect();if(!original)continue;if(!scoped)cursor.nextTarget=selected[(selected.indexOf(target)+1)%selected.length]?.id??null;
   for(const candidate of original.chain){
    if(attempted>=maximum||Date.now()+5000>=passDeadline)break;
    if(!scoped)cursor.before[target.id]=candidate.sequence;
    if(candidate.unstarted||candidate.requestId===original.currentRequestId||candidate.requestId===original.donorRequestId||requestId&&candidate.requestId!==requestId)continue;
    const source=candidate.directory;if(!fs.existsSync(path.join(source,'node_modules')))continue;
    attempted++;
    // Refusal before native intent creates no admission directory. A later
    // genuine cycle can reconsider it after reader adoption/input release.
    const preflight=refs.snapshotCaptureDependencies({configurationPath,targetId:target.id,requestId:candidate.requestId,dependencyRelativePath:'node_modules'});
    if(!preflight.complete||preflight.matches.length){
     const reason='Generic selected/native asset reader has no reviewed source-input envelope; normal output-use admission alone is insufficient';
     const unknownControls=preflight.unknownReaders.filter(r=>r.family==='controller-source-reader-contract'&&r.reason===reason&&typeof r.controlPath==='string'&&path.isAbsolute(r.controlPath)&&r.controlPath.length<=4096&&!/[\x00-\x1f\x7f]/.test(r.controlPath)).slice(0,8).map(r=>({family:r.family,path:r.controlPath,reason}));
     results.push({target:target.id,requestId:candidate.requestId,state:'preserved',reason:preflight.complete?'selected-input':'reference-coverage',unknownFamilies:[...new Set(preflight.unknownReaders.map(r=>r.family))].slice(0,8),...(unknownControls.length?{unknownControls}:{})});continue;
    }
    // Existing custody is not replaced or silently adopted. Explicit recovered
    // native records must close it before another pass can touch this graph.
    const name=target.id+'-'+candidate.requestId,names=fs.readdirSync(ledger);need(names.length<=65536,'Bounded capture audit inventory required');let pending=false;
    for(const leaf of names.filter(n=>n===name||n.startsWith(name+'.attempt-'))){const previous=path.join(ledger,leaf);ownedDirectory(previous);const journal=path.join(previous,'journal.jsonl');if(!fs.existsSync(journal))continue;const raw=read(journal).value;const records=raw.toString().trim().split('\n').map(line=>JSON.parse(line));if(records.some(r=>r.kind==='claim-intent')&&!fs.existsSync(path.join(previous,'complete.json')))pending=true;}
    if(pending){results.push({target:target.id,requestId:candidate.requestId,state:'preserved',reason:'original-capture-claim-reconciliation-required'});continue;}
    const capsule=path.join(ledger,name+'.attempt-'+randomUUID());
    fs.mkdirSync(capsule,{mode:0o700});const authorityFile=path.join(capsule,'authority.json');
    const pipelineConfigurationPath=path.join(home,'.aglit-ai/pipeline/config.json'),pipelineConfiguration=read(pipelineConfigurationPath);need(equal(JSON.parse(pipelineConfiguration.value),pipelineConfig),'Original Pipeline configuration changed');
    const authority={pipelineConfigurationPath,pipelineConfigurationSha256:pipelineConfiguration.sha256,device:require('./package-output-allocation.cjs').device(config.stateDirectory),kind:'aglit-package-cd-capture-dependency-authority-v1',version:1,configurationPath,configurationSha256:selector.sha256,stateDirectory:config.stateDirectory,pipelineStateDirectory:pipelineConfig.stateDirectory,targetId:target.id,requestId:candidate.requestId,sourceRoot:source,repository:target.directory,sourceCommit:candidate.sourceCommit,generationSourceCommit:candidate.generationSourceCommit,eventSha256:candidate.eventSha256,sequence:candidate.sequence,closedAt:Date.parse(candidate.event.failedOccurrence.failedAt),apply,currentRequestId:original.currentRequestId,collector:nativeOwner()};
    // repository is the original durable common repository, not the selected
    // target checkout. Never make another Git checkout or move source refs.
    const g=spawnSync('/usr/bin/git',['--no-optional-locks','-c','core.fsmonitor=false','-C',source,'rev-parse','--path-format=absolute','--git-common-dir'],{encoding:'utf8',timeout:5000,maxBuffer:4096,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}});need(!g.error&&!g.signal&&g.status===0&&!g.stderr&&path.basename(g.stdout.trim())==='.git','Original durable capture Git required');authority.repository=path.dirname(g.stdout.trim());write(authorityFile,authority);
    const originalDigest=digest(JSON.stringify(original));let row;
    try{row=await nativeSelection({authorityFile,apply,remainingMs:Math.min(180000,Math.max(1,passDeadline-Date.now())),beforeCommit:async ready=>{
     need(digest(JSON.stringify(inspect()))===originalDigest,'Original capture current/donor/successor chain changed');
     const relative=path.relative(source,ready.path);need(relative==='node_modules'||/^packages\/[a-z0-9-]+\/node_modules$/.test(relative),'Capture native target escaped generated dependencies');
     const snapshot=refs.snapshotCaptureDependencies({configurationPath,targetId:target.id,requestId:candidate.requestId,dependencyRelativePath:relative});
     need(snapshot.complete&&snapshot.matches.length===0,'Capture dependency references incomplete or selected');const freshSnapshot=refs.assertCaptureDependenciesUnchanged(snapshot);
     if(ready.index===0){const plan=read(path.join(capsule,'plan.json'));need(plan.sha256===ready.planSha256,'Original native capture plan changed');const selected=JSON.parse(plan.value);need(selected.authority?.sha256===read(authorityFile).sha256,'Native capture plan authority differs');plannedTargetsUnselected(freshSnapshot,source,selected.selection?.targets);}
     inspect();return Date.now()+30000<passDeadline;
    }});}catch(error){row={state:'preserved',reason:String(error.message).slice(0,240)};}
    results.push({target:target.id,requestId:candidate.requestId,...row});
   }
   if(!scoped&&original.chain.length&&cursor.before[target.id]===original.chain.at(-1).sequence&&!original.hasMore)cursor.before[target.id]=null;
  }catch(error){results.push({target:target.id,state:'preserved',reason:String(error.message).slice(0,240)});}
  finally{fence?.close();laneIdentity?.close();if(lane&&!lane.busy)lane.close();if(!scoped)persistCursor();}
 }}finally{closeStore();}
 return {kind:'aglit-package-cd-capture-dependency-retention-v1',version:1,rows:results,sourceRemovalAuthorized:false,gitLocksPreserved:true};
}

function maintenanceGuard(){
 const home=fs.realpathSync(os.userInfo().homedir),file=path.join(home,'.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json'),owner=Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);need(Number.isSafeInteger(owner)&&owner>1,'Original capture maintenance owner required');let original;
 const source=String.raw`import json,sys,runpy,os
n=runpy.run_path(sys.argv[1],run_name='capture_maintenance_observer');pid=os.getppid();owner=int(sys.argv[2]);rows=[]
for _ in range(12):
 argv,current=n['original_argv'](pid);rows.append({'owner':current,'argv':argv})
 if pid==owner:break
 pid=current['ppid']
else:raise RuntimeError('Original capture maintenance ancestry unavailable')
print(json.dumps(rows))`;
 return ()=>{const value=JSON.parse(read(file).value);need(equal(Object.keys(value).sort(),['pid','label','family','hostname','cwd','startedAt','heartbeatAt'].sort())&&value.pid===owner&&value.family==='build'&&value.hostname===os.hostname(),'Original capture global lease changed');const immutable=Object.fromEntries(Object.entries(value).filter(([k])=>k!=='heartbeatAt'));
  const r=spawnSync('/usr/bin/python3',['-c',source,path.join(__dirname,'package-output-native-custody.py'),String(owner)],{encoding:'utf8',timeout:7000,maxBuffer:65536,stdio:['ignore','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original capture maintenance ancestry unavailable');const rows=JSON.parse(r.stdout),occurrence=rows.at(-1)?.owner;need(occurrence?.pid===owner&&occurrence.uid===process.getuid()&&rows.some(row=>{const a=row.argv,split=a.indexOf('--');return a[1]===path.join(__dirname,'with-heavy-deploy-lease.js')&&split>1&&a.slice(2,split).some((v,i,opts)=>v==='--disk-mode'&&opts[i+1]==='maintenance');}),'Original native maintenance wrapper required');const binding={immutable,occurrence};if(!original)original=binding;need(equal(binding,original),'Original capture maintenance occurrence changed');
 };
}
function parseInvocation(args,configurationPath){
 const prefix=['--inside',configurationPath];
 if(equal(args,prefix))return {};
 need(args.length===6&&equal(args.slice(0,2),prefix)&&args[2]==='--target'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(args[3])&&args[4]==='--request'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(args[5]),'Canonical exact capture-dependency invocation required');
 return {targetId:args[3],requestId:args[5]};
}
async function main(){
 const home=fs.realpathSync(os.userInfo().homedir),configurationPath=path.join(home,'.aglit-ai/package-cd/config.json');need(process.platform==='darwin','Canonical capture-dependency janitor invocation required');const selection=parseInvocation(process.argv.slice(2),configurationPath);
 const pipelinePath=path.join(home,'.aglit-ai/pipeline/config.json'),before=read(pipelinePath),pipelineConfig=JSON.parse(before.value),guard=maintenanceGuard(),assertMaintenance=()=>{guard();need(read(pipelinePath).sha256===before.sha256,'Original capture Pipeline configuration changed');};
 try{const result=await collect({pipelineConfig,assertMaintenance,...selection});console.log(JSON.stringify(result));}catch(error){console.log(JSON.stringify({kind:'aglit-package-cd-capture-dependency-retention-v1',version:1,rows:[{state:'preserved',reason:String(error.message).slice(0,240)}],sourceRemovalAuthorized:false,gitLocksPreserved:true}));}
}
if(require.main===module)main().catch(error=>{console.log(JSON.stringify({kind:'aglit-package-cd-capture-dependency-retention-v1',version:1,rows:[{state:'preserved',reason:String(error.message).slice(0,240)}],sourceRemovalAuthorized:false,gitLocksPreserved:true}));});

module.exports={parseInvocation,collect,nativeSelection,dispatchContract,heldPackageLane,cursorRead,maintenanceGuard};
