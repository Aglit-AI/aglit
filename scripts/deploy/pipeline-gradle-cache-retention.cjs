'use strict';
// Explicit operator recovery of regenerable Gradle outputs. Never credentials,
// distributions, source, published artifacts, download modules, or VM inputs.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const policy=require('./pipeline-package-store.cjs');
const {pipelineRoot}=require('./pipeline-build-lane.cjs');
function requireCondition(ok,reason){if(!ok)throw Error(reason);}
function directory(file){
 const s=fs.lstatSync(file,{bigint:true});
 requireCondition(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(file)===file&&s.uid===BigInt(process.getuid())&&!(s.mode&0o022n),'Original owned cache directory required');
 return {path:file,dev:String(s.dev),ino:String(s.ino),mtimeNs:String(s.mtimeNs),ctimeNs:String(s.ctimeNs)};
}
function cacheTarget(file){
 try{return directory(file);}catch(error){if(error.code==='ENOENT')return {path:file,absent:true};throw error;}
}
function privateJson(file){
 const s=fs.lstatSync(file);
 requireCondition(s.isFile()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&s.nlink===1&&!(s.mode&0o077)&&s.size<=65536,'Original private cache plan required');
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function durable(file,value,exclusive){
 const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|(exclusive?fs.constants.O_EXCL:fs.constants.O_TRUNC)|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 const parent=fs.openSync(path.dirname(file),fs.constants.O_RDONLY);try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
}
function noGradleWriters(){
 for(const args of [['-x','java'],['-f','org\\.gradle\\.(launcher|wrapper)|GradleDaemon|GradleWrapperMain']]){
  const r=spawnSync('/usr/bin/pgrep',args,{encoding:'utf8',timeout:5000,maxBuffer:32768});
  requireCondition(!r.error&&r.status===1&&!r.stdout.trim()&&!r.stderr.trim(),'Native Java or Gradle owner is active or unknown');
 }
}
function noOpenCacheFiles(root){
 const r=spawnSync('/usr/sbin/lsof',['-nP','+D',root],{encoding:'utf8',timeout:60000,maxBuffer:262144});
 requireCondition(!r.error&&r.status===1&&!r.stdout.trim()&&!r.stderr.trim(),'Exact Gradle cache open-file inventory is busy or unavailable');
}
function freeBytes(root){const s=fs.statfsSync(root);return s.bavail*s.bsize;}
// This opt-in names only the original registered Android package cache. It
// cannot turn an arbitrary GRADLE_USER_HOME into deletion authority.
function packageCdAndroidCache(home=os.homedir(),env=process.env){
 const files=require('./package-receipt-files.cjs');
 const file=path.join(home,'.aglit-ai/package-cd/config.json'),held=files.read(file);
 requireCondition(held&&held.bytes.length<=65536,'Original private PackageCD configuration required');
 const config=JSON.parse(held.bytes),targets=config.targets?.filter(target=>target.id==='mobile-android');
 const source=path.join(home,'Projects/aglit-cd/mobile-android'),stateDirectory=path.join(home,'.aglit-ai/package-cd/state');
 requireCondition(config.report?.key==='package-cd:agle'&&config.stateDirectory===stateDirectory&&targets?.length===1&&targets[0].package==='packages/mobile-app'&&targets[0].directory===source,'Original Android package registration required');
 directory(source);directory(stateDirectory);
 const gradle=path.join(source,'.gradle-local');
 requireCondition(env.GRADLE_USER_HOME===gradle,'Original registered Android Gradle home required');
 directory(gradle);
 return {root:path.join(gradle,'caches'),stateDirectory,configurationSha256:held.sha256,verify(){files.unchanged(file,held);}};
}
// A completed cycle protects its exact reviewed occurrence, not every later
// cache created at the same path. Retain every prior plan/intent; unresolved or
// unknown history blocks a new cycle. A fresh native plan selects its own digest.
function generationEvidence(base,current,{create=true}={}){
 const ensure=folder=>{if(!fs.existsSync(folder)){requireCondition(create,'Original reviewed Gradle cache generation changed');fs.mkdirSync(folder,{mode:0o700});}};
 const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
 const native=row=>Object.keys(row||{}).sort().join(',')==='ctimeNs,dev,ino,mtimeNs,path'&&['dev','ino','mtimeNs','ctimeNs'].every(key=>/^[0-9]+$/.test(row[key]));
 requireCondition(current.targets.some(target=>target.absent!==true),'No newly generated Gradle cache exists');
 const known=(plan)=>{
  const keys=Object.keys(plan||{}).sort().join(',');
  requireCondition(keys==='cacheTag,kind,packageCdConfigurationSha256,root,targets,version'&&plan.version===1&&plan.kind===current.kind&&native(plan.root)&&plan.root.path===current.root.path&&Object.keys(plan.cacheTag||{}).sort().join(',')==='ctimeNs,dev,ino,mtimeNs,path,sha256,size'&&plan.cacheTag.path===current.cacheTag.path&&['dev','ino','size','mtimeNs','ctimeNs'].every(key=>/^[0-9]+$/.test(plan.cacheTag[key]))&&/^[a-f0-9]{64}$/.test(plan.cacheTag.sha256||'')&&
   /^[a-f0-9]{64}$/.test(plan.packageCdConfigurationSha256||'')&&Array.isArray(plan.targets)&&plan.targets.length===2&&plan.targets.every((target,index)=>target?.path===current.targets[index].path&&(native(target)||Object.keys(target).sort().join(',')==='absent,path'&&target.absent===true)),'Unknown prior Gradle cache plan is protected');
 };
 const retained=(folder,key)=>{
  const planFile=path.join(folder,'plan.json'),intentFile=path.join(folder,'intent.json');
  requireCondition(fs.existsSync(planFile),'Unknown prior Gradle cache evidence is protected');
  const plan=privateJson(planFile);known(plan);
  if(key)requireCondition(digest(plan)===key,'Prior Gradle cache generation differs');
  if(fs.existsSync(intentFile)){
   const intent=privateJson(intentFile);
   requireCondition(Object.keys(intent).sort().join(',')==='plan,state,version'&&intent.version===1&&intent.state==='completed'&&JSON.stringify(intent.plan)===JSON.stringify(plan),'Unresolved prior Gradle cache intent is protected');
   requireCondition(!current.targets.some((target,index)=>!target.absent&&!plan.targets[index].absent&&['path','dev','ino','mtimeNs','ctimeNs'].every(key=>target[key]===plan.targets[index][key])),'Completed Gradle cache occurrence cannot be replayed');
  }
 };
 ensure(base);
 directory(base);requireCondition(!(fs.lstatSync(base).mode&0o077),'Private cache evidence required');
 if(fs.existsSync(path.join(base,'plan.json'))||fs.existsSync(path.join(base,'intent.json')))retained(base);
 const history=path.join(base,'generations');
 ensure(history);
 directory(history);requireCondition(!(fs.lstatSync(history).mode&0o077),'Private cache generations required');
 const names=fs.readdirSync(history);requireCondition(names.length<=128,'Bounded prior cache generations required');
 for(const name of names){
  requireCondition(/^[a-f0-9]{64}$/.test(name),'Unknown cache generation is protected');
  const folder=path.join(history,name);directory(folder);requireCondition(!(fs.lstatSync(folder).mode&0o077),'Private prior cache generation required');
  retained(folder,name);
 }
 const selected=path.join(history,digest(current));
 if(!fs.existsSync(selected))requireCondition(names.length<128,'Bounded prior cache generations required');
 ensure(selected);
 directory(selected);requireCondition(!(fs.lstatSync(selected).mode&0o077),'Private selected cache generation required');
 return selected;
}
async function retireGradleCache({config,apply,assertRecoveryLease,packageCdAndroid=false}){
 requireCondition(typeof packageCdAndroid==='boolean','Explicit Gradle cache scope required');
 requireCondition(process.platform==='darwin'&&os.homedir()==='/Users/admin','Original Agle macOS cache scope required');
 const android=packageCdAndroid?packageCdAndroidCache():undefined;
 const root=android?.root??path.join(os.homedir(),'.gradle','caches'),pipeline=pipelineRoot(config);
 // These two observed standard generated cache types are the entire allowlist.
 const targets=['8.14.3','build-cache-1'].map(name=>path.join(root,name));
 let evidence=path.join(config.stateDirectory,packageCdAndroid?'package-cd-android-gradle-cache-retention':'gradle-cache-retention');
 for(const selected of [config.repo,config.stateDirectory,config.runnerDependencyRoot,config.compilerDependencyRoot,config.modelProxyCompilerRoot,config.operatorConfigRoot,config.artifactDirectory].filter(Boolean)){
  const actual=fs.realpathSync(selected);
  requireCondition(!targets.some(target=>actual===target||actual.startsWith(target+path.sep)),'Configured source, runtime or artifact root is protected');
 }
 const close=await policy.acquireStore({store:path.join(pipeline,'shared','package-store'),jobId:'idle-gradle-cache-retention',wait:false});
 let lane;
 try{
 if(android){
  lane=require('../../packages/pipeline-app/scripts/package-cd-dispatcher.cjs').acquirePackageLane(android.stateDirectory,'mobile-app');
  requireCondition(!lane.busy,'Original mobile package lane is active');
 }
 let receipt={version:1,observedAt:Date.now(),action:'keep',freeBytesBefore:freeBytes(root)};
 let evidenceReady=false;
 try{
  const idle=()=>{
   assertRecoveryLease();android?.verify();policy.assertIdleLanes(pipeline);
   if(android){
    const journal=path.join(android.stateDirectory,'package-dispatch/journal.sqlite'),before=fs.lstatSync(journal);
    const owners=require('../../packages/pipeline-app/scripts/package-cd-capacity-status.cjs').readCapacityOwnership(android.stateDirectory,['mobile-app']);
    const after=fs.lstatSync(journal);
    requireCondition(owners.size===0&&before.dev===after.dev&&before.ino===after.ino,'Original mobile package owner is active or unknown');
   }
   noGradleWriters();
  };
  idle();directory(path.dirname(root));const custody=directory(root);
  const tag=path.join(root,'CACHEDIR.TAG'),tagStat=fs.lstatSync(tag,{bigint:true});
  requireCondition(tagStat.isFile()&&!tagStat.isSymbolicLink()&&fs.realpathSync(tag)===tag&&tagStat.uid===BigInt(process.getuid())&&tagStat.nlink===1n&&tagStat.size<=4096n,'Original Gradle cache tag required');
  const tagBytes=fs.readFileSync(tag);
  requireCondition(tagBytes.toString('utf8').startsWith('Signature: 8a477f597d28d172789f06886806bc55'),'Original Gradle cache signature required');
  const cacheTag={path:tag,dev:String(tagStat.dev),ino:String(tagStat.ino),size:String(tagStat.size),mtimeNs:String(tagStat.mtimeNs),ctimeNs:String(tagStat.ctimeNs),sha256:crypto.createHash('sha256').update(tagBytes).digest('hex')};
  // Native inventory is scoped to this cache, not the computer's open files.
  noOpenCacheFiles(root);idle();
  const plan={version:1,kind:'aglit-regenerable-gradle-cache-v1',root:custody,cacheTag,targets:targets.map(cacheTarget),...(android?{packageCdConfigurationSha256:android.configurationSha256}:{})};
  if(android)evidence=generationEvidence(evidence,plan,{create:!apply});
  if(!fs.existsSync(evidence))fs.mkdirSync(evidence,{mode:0o700});
  directory(evidence);requireCondition(!(fs.lstatSync(evidence).mode&0o077),'Private cache evidence required');
  evidenceReady=true;
  const planFile=path.join(evidence,'plan.json'),intent=path.join(evidence,'intent.json');
  requireCondition(!fs.existsSync(intent),'Existing Gradle retirement intent is protected');
  if(!apply){
   const temporary=path.join(evidence,'plan-'+process.pid+'-'+Date.now()+'.json');durable(temporary,plan,true);fs.renameSync(temporary,planFile);
   receipt={...receipt,action:'would-retire-generated-gradle-cache',plan};
  }else{
   requireCondition(JSON.stringify(privateJson(planFile))===JSON.stringify(plan),'Original reviewed Gradle cache plan changed');
   idle();
   requireCondition(JSON.stringify(directory(root))===JSON.stringify(custody),'Gradle cache parent changed');
   durable(intent,{version:1,state:'retiring',plan},true);
   receipt.intentPath=intent;
   for(const target of plan.targets){
    idle();requireCondition(JSON.stringify(cacheTarget(target.path))===JSON.stringify(target),'Original Gradle cache target changed');
    if(target.absent)continue;
    // Native recursive removal unlinks internal symlinks and never follows them.
    fs.rmSync(target.path,{recursive:true,force:false});
   }
   durable(intent,{version:1,state:'completed',plan},false);
   receipt={...receipt,action:'retired-generated-gradle-cache',plan};
  }
 }catch(error){receipt={...receipt,action:receipt.intentPath?'interrupted-gradle-cache-retirement':'keep',reason:error.message};}
 finally{
  receipt.freeBytesAfter=freeBytes(root);receipt.netFreeBytes=receipt.freeBytesAfter-receipt.freeBytesBefore;
  if(evidenceReady)durable(path.join(evidence,'receipt-'+Date.now()+'.json'),receipt,true);
 }
 console.log(JSON.stringify({gradleCacheRetention:receipt}));
 requireCondition(['would-retire-generated-gradle-cache','retired-generated-gradle-cache'].includes(receipt.action),'Gradle cache recovery deferred: '+(receipt.reason||receipt.action));
 return receipt;
 }finally{lane?.close?.();close();}
}
module.exports={retireGradleCache,packageCdAndroidCache,generationEvidence};
