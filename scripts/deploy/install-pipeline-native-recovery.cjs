#!/usr/bin/env node
'use strict';
// One explicit original-proxy installation. This never creates a repair job,
// publishes a Worker, changes credentials, or updates either command listener.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const {read,hash,openStore,directory}=require('./pipeline-native-recovery-store.cjs');
const native=(exe,args,input)=>execFileSync(exe,args,{input,encoding:'utf8',timeout:5000,maxBuffer:1000000}).trim();
const root=path.resolve(__dirname,'../..'),configPath=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
const config=JSON.parse(read(configPath)),source=require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root,config,configPath});
const label='ai.aglit.pipeline.proxy',selector=path.join(os.homedir(),'Library/LaunchAgents',label+'.plist'),before=read(selector,65536,false),plist=JSON.parse(native('/usr/bin/plutil',['-convert','json','-o','-','-'],before));
if(plist.Label!==label||plist.ProgramArguments?.length!==2||fs.realpathSync(plist.ProgramArguments[0])!==fs.realpathSync(process.execPath)||!plist.ProgramArguments[1].endsWith('/pipeline-private-proxy.cjs')||plist.EnvironmentVariables?.AGLIT_PIPELINE_RUNNER_CONFIG!==configPath)throw Error('Original proxy selector required');
const previousRoot=plist.EnvironmentVariables?.AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE;
let previousSource=null;
if(previousRoot!==undefined){
 if(typeof previousRoot!=='string'||!path.isAbsolute(previousRoot)||fs.realpathSync(previousRoot)!==previousRoot||plist.ProgramArguments[1]!==path.join(previousRoot,'scripts/deploy/pipeline-private-proxy.cjs'))throw Error('Original installed consumer source changed');
 previousSource=require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root:previousRoot,config,configPath});
}
const args=process.argv.slice(2);let checkpoint;
if(args[0]==='--checkpoint'){
 const file=args[1],digest=args[2];if(typeof file!=='string'||!path.isAbsolute(file)||typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))throw Error('Exact private continuation checkpoint required');
 const bytes=read(file);if(hash(bytes)!==digest)throw Error('Reviewed continuation checkpoint changed');checkpoint=JSON.parse(bytes);args.splice(0,3);
}
const existingStore=fs.existsSync(path.join(config.stateDirectory,'native-recovery'))?openStore(config):null;
function nativeIdle(store=existingStore,selectedSource=source){
 let ancestorIds=[];
 if(checkpoint){if(!store)throw Error('Original native checkpoint unavailable');ancestorIds=require('./pipeline-native-recovery-continuation.cjs').verifyCheckpoint({checkpoint,config,configPath,root,store,source,sourceOnlyInstallation:true}).ancestorIds;}
 if(store?.list().some(job=>!['verified','failed'].includes(job.state)&&!ancestorIds.includes(job.id)&&!require('./pipeline-native-recovery-continuation.cjs').resolvedPredecessor(store,job)&&!require('./pipeline-native-recovery-continuation.cjs').closedPublishedListenerClaim(store,job,config,selectedSource)&&!require('./pipeline-native-recovery-continuation.cjs').closedFailedPublisher(store,job,config,selectedSource))||checkpoint&&store.list().some(job=>job.publicationContinuation?.predecessorJobId===checkpoint.predecessorJobId))throw Error('Original native repair owns work; preserve its exact record');
}
nativeIdle();
const credentials=['commandCredentialPath','buildCredentialPath','ingressCredentialPath'].map(k=>hash(read(config[k],32768))),configDigest=hash(read(configPath));
function owner(){const text=native('/bin/launchctl',['print','gui/'+process.getuid()+'/'+label]),pid=Number(text.match(/^\s*pid = (\d+)\s*$/m)?.[1]);
 if(!Number.isSafeInteger(pid)||pid<1||pid===process.pid||Number(native('/bin/ps',['-p',String(pid),'-o','uid=']))!==process.getuid()||!native('/bin/ps',['-p',String(pid),'-o','command=']).includes(plist.ProgramArguments[1]))throw Error('Original native proxy owner unavailable');
 if(native('/bin/ps',['-axo','ppid=']).split(/\s+/).includes(String(pid)))throw Error('Original native proxy still owns a child; source upgrade deferred');
 return{pid,birthDigest:hash(native('/bin/ps',['-p',String(pid),'-o','lstart=']))};
}
function custody(){if(hash(read(selector,65536,false))!==hash(before)||hash(read(configPath))!==configDigest||credentials.some((d,i)=>d!==hash(read(config[['commandCredentialPath','buildCredentialPath','ingressCredentialPath'][i]],32768))))throw Error('Original installation custody changed');}
function observeInstall(){
 const [mode,target,file,digest]=args,hex64=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value),keys=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===names.split(',').sort().join(',');
 if(args.length!==4||mode!=='--observe-install'||checkpoint||!/^[a-f0-9]{40}$/.test(target)||!path.isAbsolute(file||'')||path.basename(file)!=='before.json'||!new RegExp('^aglit-native-recovery-source-'+target+'-[0-9]{8}$').test(path.basename(path.dirname(file)))||!hex64(digest))throw Error('Exact original installation observation checkpoint required');
 directory(path.dirname(file));const checkpointBytes=read(file),prior=JSON.parse(checkpointBytes);
 if(hash(checkpointBytes)!==digest||!keys(prior,'services,held,configSha256,credentialDigests')||!keys(prior.held,'inode,rowsSha256,rows,owner')||!Number.isSafeInteger(prior.held.inode)||!Number.isSafeInteger(prior.held.rows)||prior.held.rows<0||!hex64(prior.held.rowsSha256)||typeof prior.held.owner!=='string'||prior.held.owner.length>200||prior.configSha256!==configDigest||JSON.stringify(prior.credentialDigests)!==JSON.stringify(credentials))throw Error('Original installation checkpoint custody changed');
 const targetRoot=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'release-tooling','runner-'+target,'source');
 if(previousRoot!==targetRoot||require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root:targetRoot,config,configPath})!==target)throw Error('Exact installed target source required');
 native('git',['-C',root,'merge-base','--is-ancestor',target,source]);
 const intentFile=path.join(config.stateDirectory,'native-recovery-install-'+target+'.json'),intentBytes=read(intentFile),intent=JSON.parse(intentBytes),store=existingStore;
 const allowed='version,kind,source,previousSource,deviceId,physicalHost,label,oldPid,oldBirthDigest,selectorSha256,publication,listenerUpdate,credentialsChanged,preservedPublishedListenerClaims,preservedFailedPublishers,requestedAt,state';
 if(!keys(intent,allowed)||intent.version!==1||intent.kind!=='original-pipeline-native-consumer-install'||intent.source!==target||!/^[a-f0-9]{40}$/.test(intent.previousSource)||intent.previousSource===target||intent.deviceId!=='6274c588cc041450'||intent.physicalHost!=='allens-macbook-pro.tailnet.ts.net'||intent.label!==label||intent.state!=='attempted'||!Number.isSafeInteger(intent.requestedAt)||intent.requestedAt>Date.now()||intent.publication!==false||intent.listenerUpdate!==false||intent.credentialsChanged!==false||!store)throw Error('Exact attempted source-only installation required');
 const priorRoot=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'release-tooling','runner-'+intent.previousSource,'source'),current=before.toString('utf8');
 if(plist.ProgramArguments[1]!==path.join(targetRoot,'scripts/deploy/pipeline-private-proxy.cjs')||current.split(targetRoot).length!==3||hash(Buffer.from(current.split(targetRoot).join(priorRoot)))!==intent.selectorSha256)throw Error('Original selector transition changed');
 if(!Array.isArray(prior.services)||prior.services.length!==3||new Set(prior.services.map(s=>s.label)).size!==3)throw Error('Original installation service checkpoint required');
 function servicesUnchanged(){for(const service of prior.services){
  if(!keys(service,'label,pid,birthDigest,selectorSha256,programArguments,configMatches')||!['proxy','build','commands'].some(kind=>service.label==='ai.aglit.pipeline.'+kind)||!Number.isSafeInteger(service.pid)||service.pid<2||!hex64(service.birthDigest)||!hex64(service.selectorSha256)||service.configMatches!==true||!Array.isArray(service.programArguments)||service.programArguments.some(a=>typeof a!=='string'))throw Error('Original installation service checkpoint changed');
  if(service.label===label){if(service.pid!==intent.oldPid||service.birthDigest!==intent.oldBirthDigest||service.selectorSha256!==intent.selectorSha256||JSON.stringify(service.programArguments)!==JSON.stringify([plist.ProgramArguments[0],path.join(priorRoot,'scripts/deploy/pipeline-private-proxy.cjs')]))throw Error('Original proxy checkpoint changed');continue;}
  const selected=path.join(os.homedir(),'Library/LaunchAgents',service.label+'.plist'),text=native('/bin/launchctl',['print','gui/'+process.getuid()+'/'+service.label]);
  if(hash(read(selected,65536,false))!==service.selectorSha256||Number(text.match(/^\s*pid = (\d+)\s*$/m)?.[1])!==service.pid||Number(native('/bin/ps',['-p',String(service.pid),'-o','uid=']))!==process.getuid()||hash(native('/bin/ps',['-p',String(service.pid),'-o','lstart=']))!==service.birthDigest||native('/bin/ps',['-p',String(service.pid),'-o','command='])!==service.programArguments.join(' '))throw Error('Original listener occurrence changed');
 }}servicesUnchanged();
 function oldClosed(){let birth;try{birth=native('/bin/ps',['-p',String(intent.oldPid),'-o','lstart=']);}catch(error){if(error.status!==1||String(error.stdout||'').trim())throw error;return;}if(!birth||hash(birth)===intent.oldBirthDigest)throw Error('Original proxy closure unconfirmed');}
 const history=()=>JSON.stringify(store.list().map(job=>[job.id,hash(read(store.jobFile(job.id)))])),historyBefore=history(),installed=owner();
 if(installed.pid===intent.oldPid||native('/bin/ps',['-p',String(installed.pid),'-o','command='])!==plist.ProgramArguments.join(' ')||!native('/usr/sbin/lsof',['-nP','-a','-p',String(installed.pid),'-iTCP:18766','-sTCP:LISTEN','-Fn']).split('\n').includes('n127.0.0.1:18766'))throw Error('Installed proxy native readiness unavailable');
 for(const records of [intent.preservedPublishedListenerClaims,intent.preservedFailedPublishers]){if(!Array.isArray(records))throw Error('Original native history checkpoint required');for(const item of records)if(!keys(item,'id,recordSha256')||!hex64(item.recordSha256)||hash(read(store.jobFile(item.id)))!==item.recordSha256)throw Error('Preserved native history changed');}
 oldClosed();nativeIdle(store,target);custody();
 const fence=path.join(store.root,'claim.lock'),fd=fs.openSync(fence,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=fs.fstatSync(fd),archive=fence+'.observed-install-'+target;
 const same=s=>['dev','ino','uid','mode','nlink','size','mtimeMs','ctimeMs'].every(k=>s[k]===stamp[k]);
 try{
  if(!stamp.isFile()||stamp.nlink!==1||stamp.uid!==process.getuid()||(stamp.mode&0o777)!==0o600||stamp.size!==0||stamp.birthtimeMs>intent.requestedAt)throw Error('Exact retained empty installation fence required');
  const noOtherHolder=()=>{if(!same(fs.fstatSync(fd))||!same(fs.lstatSync(fence))||native('/usr/sbin/lsof',['-t','--',fence]).split(/\s+/).some(pid=>Number(pid)!==process.pid))throw Error('Retained installation fence still owned or changed');};
  noOtherHolder();oldClosed();nativeIdle(store,target);custody();servicesUnchanged();if(history()!==historyBefore||hash(read(intentFile))!==hash(intentBytes)||hash(read(file))!==digest||JSON.stringify(owner())!==JSON.stringify(installed))throw Error('Observed installation custody changed');noOtherHolder();
  const receipt={...intent,applied:true,observationOnly:true,observerSource:source,observedAt:Date.now(),state:'installed-source-only',newPid:installed.pid,newBirthDigest:installed.birthDigest,checkpointSha256:digest,configDigest,credentialDigests:credentials,nativeHistorySha256:hash(historyBefore),retainedFence:{dev:stamp.dev,inode:stamp.ino,archive},authority:'observed existing source selector and native owner only; no publication, listener, VM or access authority'};
  fs.writeFileSync(intentFile+'.receipt.json',JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});
  noOtherHolder();fs.linkSync(fence,archive);const linked=fs.lstatSync(archive),currentFence=fs.lstatSync(fence);if(linked.dev!==stamp.dev||linked.ino!==stamp.ino||currentFence.dev!==stamp.dev||currentFence.ino!==stamp.ino||currentFence.nlink!==2||currentFence.uid!==stamp.uid||currentFence.mode!==stamp.mode||currentFence.size!==0)throw Error('Retained fence archive changed');fs.unlinkSync(fence);console.log(JSON.stringify({...receipt,retainedFenceArchived:true}));
 }finally{fs.closeSync(fd);}
}
function observeRetainedInstall(){
 // This mode does not reconstruct a missing pre-install checkpoint. Its baseline
 // is the actual prior successful publication pinned by the retained intent.
 const [mode,target,intentDigest,expectedPid,expectedBirth,expectedSelector]=args;
 const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
 const keys=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===names.split(',').sort().join(',');
 if(args.length!==6||mode!=='--observe-retained-install'||checkpoint||!/^[a-f0-9]{40}$/.test(target)||!hex(intentDigest)||!/^\d+$/.test(expectedPid)||!hex(expectedBirth)||!hex(expectedSelector)||hash(before)!==expectedSelector)throw Error('Exact retained installation observation required');
 const targetRoot=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'release-tooling','runner-'+target,'source');
 if(previousRoot!==targetRoot||require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root:targetRoot,config,configPath})!==target)throw Error('Exact installed target source required');
 native('git',['-C',root,'merge-base','--is-ancestor',target,source]);
 const intentFile=path.join(config.stateDirectory,'native-recovery-install-'+target+'.json'),intentBytes=read(intentFile),intent=JSON.parse(intentBytes),store=existingStore;
 const allowed='version,kind,source,previousSource,deviceId,physicalHost,label,oldPid,oldBirthDigest,selectorSha256,publication,listenerUpdate,credentialsChanged,preservedPublishedListenerClaims,preservedFailedPublishers,requestedAt,state';
 if(hash(intentBytes)!==intentDigest||!keys(intent,allowed)||intent.version!==1||intent.kind!=='original-pipeline-native-consumer-install'||intent.source!==target||!/^[a-f0-9]{40}$/.test(intent.previousSource)||intent.previousSource===target||intent.deviceId!=='6274c588cc041450'||intent.physicalHost!=='allens-macbook-pro.tailnet.ts.net'||intent.label!==label||intent.state!=='attempted'||!Number.isSafeInteger(intent.oldPid)||intent.oldPid<2||!hex(intent.oldBirthDigest)||!hex(intent.selectorSha256)||!Number.isSafeInteger(intent.requestedAt)||intent.requestedAt<0||intent.requestedAt>Date.now()||intent.publication!==false||intent.listenerUpdate!==false||intent.credentialsChanged!==false||!store)throw Error('Exact attempted source-only installation required');
 const priorRoot=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'release-tooling','runner-'+intent.previousSource,'source'),current=before.toString('utf8');
 if(plist.ProgramArguments[1]!==path.join(targetRoot,'scripts/deploy/pipeline-private-proxy.cjs')||current.split(targetRoot).length!==3||hash(Buffer.from(current.split(targetRoot).join(priorRoot)))!==intent.selectorSha256)throw Error('Original selector transition changed');
 function preservedHistory(){
  for(const records of [intent.preservedPublishedListenerClaims,intent.preservedFailedPublishers]){
   if(!Array.isArray(records))throw Error('Original native history required');
   for(const item of records)if(!keys(item,'id,recordSha256')||!hex(item.recordSha256)||hash(read(store.jobFile(item.id)))!==item.recordSha256)throw Error('Preserved native history changed');
  }
 }
 preservedHistory();
 const baselines=intent.preservedPublishedListenerClaims.map(item=>({item,job:store.get(item.id)})).filter(({job})=>job.source===intent.previousSource);
 if(baselines.length!==1)throw Error('One actual prior published source baseline required');
 const {item:baselinePin,job:baseline}=baselines[0],execution=baseline.workerExecution;
 if(!['worker-published','listeners-claiming'].includes(baseline.state)||baseline.sourceRoot!==priorRoot||!execution||execution.exitCode!==0||execution.signal!==null||!Number.isSafeInteger(execution.closedAt)||execution.closedAt>baseline.updatedAt||baseline.updatedAt>=intent.requestedAt||baseline.configDigest!==configDigest||JSON.stringify(baseline.credentialDigests)!==JSON.stringify(credentials)||!require('./pipeline-native-recovery-continuation.cjs').closedPublishedListenerClaim(store,baseline,config,source))throw Error('Actual prior publication/configuration baseline changed');
 function oldClosed(){try{const birth=native('/bin/ps',['-p',String(intent.oldPid),'-o','lstart=']);if(!birth||hash(birth)===intent.oldBirthDigest)throw Error('Original proxy closure unconfirmed');}catch(error){if(error.status!==1||String(error.stdout||'').trim())throw error;}}
 // Native birth and unchanged file timestamps prove these current original
 // listeners predate the attempted installation; no before-snapshot is invented.
 function originalListeners(){return ['build','commands'].map(kind=>{
  const serviceLabel='ai.aglit.pipeline.'+kind,file=path.join(os.homedir(),'Library/LaunchAgents',serviceLabel+'.plist'),bytes=read(file,65536,false),selected=JSON.parse(native('/usr/bin/plutil',['-convert','json','-o','-','-'],bytes));
  const text=native('/bin/launchctl',['print','gui/'+process.getuid()+'/'+serviceLabel]),pid=Number(text.match(/^\s*pid = (\d+)\s*$/m)?.[1]),birth=native('/bin/ps',['-p',String(pid),'-o','lstart=']),startedAt=Date.parse(birth),stamp=fs.lstatSync(file);
  const lock=path.join(config.stateDirectory,kind==='build'?'build-runner.lock':'command-runner.lock'),lockStamp=fs.lstatSync(lock);
  if(!Number.isSafeInteger(pid)||pid<2||!Number.isFinite(startedAt)||startedAt>=intent.requestedAt||stamp.birthtimeMs>intent.requestedAt||stamp.mtimeMs>intent.requestedAt||stamp.ctimeMs>intent.requestedAt||lockStamp.birthtimeMs>intent.requestedAt||lockStamp.mtimeMs>intent.requestedAt||selected.EnvironmentVariables?.AGLIT_PIPELINE_RUNNER_CONFIG!==configPath||read(lock,32,false).toString().trim()!==String(pid))throw Error('Original listener predating installation required');
  return{label:serviceLabel,pid,birthDigest:hash(birth),selectorSha256:hash(bytes),programArguments:selected.ProgramArguments};
 });}
 const listeners=originalListeners(),history=()=>JSON.stringify(store.list().map(job=>[job.id,hash(read(store.jobFile(job.id)))])),historyBefore=history(),installed=owner();
 if(installed.pid!==Number(expectedPid)||installed.birthDigest!==expectedBirth||installed.pid===intent.oldPid||native('/bin/ps',['-p',String(installed.pid),'-o','command='])!==plist.ProgramArguments.join(' ')||!native('/usr/sbin/lsof',['-nP','-a','-p',String(installed.pid),'-iTCP:18766','-sTCP:LISTEN','-Fn']).split('\n').includes('n127.0.0.1:18766'))throw Error('Exact installed native occurrence required');
 const socket=path.join(config.stateDirectory,'native-recovery.sock'),socketStamp=fs.lstatSync(socket);
 if(fs.realpathSync(socket)!==socket||!socketStamp.isSocket()||socketStamp.uid!==process.getuid()||(socketStamp.mode&0o777)!==0o600||socketStamp.nlink!==1||!native('/usr/sbin/lsof',['-nP','-a','-p',String(installed.pid),'-U','-Fn']).split('\n').includes('n'+socket))throw Error('Exact installed operator socket required');
 oldClosed();nativeIdle(store,target);custody();
 const fence=path.join(store.root,'claim.lock'),fd=fs.openSync(fence,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=fs.fstatSync(fd),archive=fence+'.observed-install-'+target;
 const same=s=>['dev','ino','uid','mode','nlink','size','mtimeMs','ctimeMs'].every(k=>s[k]===stamp[k]);
 try{
  if(!stamp.isFile()||stamp.nlink!==1||stamp.uid!==process.getuid()||(stamp.mode&0o777)!==0o600||stamp.size!==0||stamp.birthtimeMs>intent.requestedAt)throw Error('Exact retained empty installation fence required');
  const noOtherHolder=()=>{if(!same(fs.fstatSync(fd))||!same(fs.lstatSync(fence))||native('/usr/sbin/lsof',['-t','--',fence]).split(/\s+/).some(pid=>Number(pid)!==process.pid))throw Error('Retained installation fence still owned or changed');};
  noOtherHolder();oldClosed();nativeIdle(store,target);custody();preservedHistory();
  require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root:targetRoot,config,configPath});
  if(history()!==historyBefore||hash(read(intentFile))!==intentDigest||JSON.stringify(owner())!==JSON.stringify(installed)||JSON.stringify(originalListeners())!==JSON.stringify(listeners)||['dev','ino','uid','mode','nlink','mtimeMs','ctimeMs'].some(k=>fs.lstatSync(socket)[k]!==socketStamp[k]))throw Error('Observed installation custody changed');
  noOtherHolder();
  const receipt={...intent,applied:true,observationOnly:true,observerSource:source,observedAt:Date.now(),state:'installed-source-only',newPid:installed.pid,newBirthDigest:installed.birthDigest,intentSha256:intentDigest,configDigest,credentialDigests:credentials,priorPublishedBaseline:{id:baseline.id,recordSha256:baselinePin.recordSha256},observedOriginalListeners:listeners,nativeHistorySha256:hash(historyBefore),retainedFence:{dev:stamp.dev,inode:stamp.ino,archive},authority:'observed existing source selector and native owner only; no publication, listener, VM or access authority'};
  fs.writeFileSync(intentFile+'.receipt.json',JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});
  noOtherHolder();fs.linkSync(fence,archive);const linked=fs.lstatSync(archive),currentFence=fs.lstatSync(fence);if(linked.dev!==stamp.dev||linked.ino!==stamp.ino||currentFence.dev!==stamp.dev||currentFence.ino!==stamp.ino||currentFence.nlink!==2||currentFence.uid!==stamp.uid||currentFence.mode!==stamp.mode||currentFence.size!==0)throw Error('Retained fence archive changed');fs.unlinkSync(fence);console.log(JSON.stringify({...receipt,retainedFenceArchived:true}));
 }finally{fs.closeSync(fd);}
}
if(args[0]==='--observe-install'){observeInstall();return;}
if(args[0]==='--observe-retained-install'){observeRetainedInstall();return;}
const old=owner(),plan={version:1,kind:'original-pipeline-native-consumer-install',source,previousSource,deviceId:'6274c588cc041450',physicalHost:'allens-macbook-pro.tailnet.ts.net',label,oldPid:old.pid,oldBirthDigest:old.birthDigest,selectorSha256:hash(before),publication:false,listenerUpdate:false,credentialsChanged:false,preservedPublishedListenerClaims:existingStore?existingStore.list().filter(job=>require('./pipeline-native-recovery-continuation.cjs').closedPublishedListenerClaim(existingStore,job,config,source)).map(job=>({id:job.id,recordSha256:hash(read(existingStore.jobFile(job.id)))})):[],preservedFailedPublishers:existingStore?existingStore.list().filter(job=>require('./pipeline-native-recovery-continuation.cjs').closedFailedPublisher(existingStore,job,config,source)).map(job=>({id:job.id,recordSha256:hash(read(existingStore.jobFile(job.id)))})):[],...(checkpoint?{continuationCheckpointDigest:hash(JSON.stringify(checkpoint))}:{})};
let heldFence,installationAttempted=false,installationConfirmed=false;
(async()=>{
 if(args.length===0){console.log(JSON.stringify({...plan,applied:false}));return;}
 if(args.length!==4||args[0]!=='--apply'||args[1]!==String(old.pid)||args[2]!==old.birthDigest||args[3]!==hash(before))throw Error('Reviewed exact original installation plan required');
 custody();if(JSON.stringify(owner())!==JSON.stringify(old))throw Error('Original native proxy owner changed');
 const store=existingStore||openStore(config),fence=path.join(store.root,'claim.lock');
 const fd=fs.openSync(fence,'wx',0o600);heldFence={fd,file:fence};nativeIdle(store);
 const intent=path.join(config.stateDirectory,'native-recovery-install-'+source+'.json');
 fs.writeFileSync(intent,JSON.stringify({...plan,requestedAt:Date.now(),state:'attempted'})+'\n',{flag:'wx',mode:0o600});
 installationAttempted=true;
 const next={...plist,ProgramArguments:[process.execPath,path.join(root,'scripts/deploy/pipeline-private-proxy.cjs')],EnvironmentVariables:{...plist.EnvironmentVariables,AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE:root}};
 const bytes=native('/usr/bin/plutil',['-convert','xml1','-o','-','-'],JSON.stringify(next))+'\n',temporary=selector+'.native-recovery-'+source+'.tmp';
 fs.writeFileSync(temporary,bytes,{flag:'wx',mode:0o600});custody();if(JSON.stringify(owner())!==JSON.stringify(old))throw Error('Original proxy changed before installation');fs.renameSync(temporary,selector);
 native('/bin/launchctl',['bootout','gui/'+process.getuid()+'/'+label]);
 const deadline=Date.now()+5000;let oldLive=true;
 while(oldLive&&Date.now()<deadline){try{oldLive=hash(native('/bin/ps',['-p',String(old.pid),'-o','lstart=']))===old.birthDigest;}catch{oldLive=false;}if(oldLive)await new Promise(resolve=>setTimeout(resolve,100));}
 if(oldLive)throw Error('Original proxy exit unconfirmed; inspect installation intent without replay');
 // A bounded client timeout is uncertain, not proof that launchd did not start
 // the proxy. Keep the existing native readiness gate; never replay bootstrap.
 try{native('/bin/launchctl',['bootstrap','gui/'+process.getuid(),selector]);}catch(error){if(error.code!=='ETIMEDOUT')throw error;}
 const expectedHash=hash(Buffer.from(bytes));let installed;
 const readyDeadline=Date.now()+8000;
 while(Date.now()<readyDeadline){try{const text=native('/bin/launchctl',['print','gui/'+process.getuid()+'/'+label]),pid=Number(text.match(/^\s*pid = (\d+)\s*$/m)?.[1]);if(pid>0&&pid!==old.pid&&native('/bin/ps',['-p',String(pid),'-o','command=']).includes(next.ProgramArguments[1])&&native('/usr/sbin/lsof',['-a','-p',String(pid),'-iTCP:18766','-sTCP:LISTEN','-Fn']).includes('18766')){installed={pid,birthDigest:hash(native('/bin/ps',['-p',String(pid),'-o','lstart=']))};break;}}catch{}await new Promise(resolve=>setTimeout(resolve,200));}
 if(!installed||hash(read(selector))!==expectedHash||hash(read(configPath))!==configDigest||credentials.some((d,i)=>d!==hash(read(config[['commandCredentialPath','buildCredentialPath','ingressCredentialPath'][i]],32768))))throw Error('Original proxy installation unconfirmed; no release attempted');
 const receipt={...plan,applied:true,newPid:installed.pid,newBirthDigest:installed.birthDigest,installedAt:Date.now(),state:'installed-source-only',authority:'local-source-selector-custody-only; no publication or listener authority'};
 fs.writeFileSync(intent+'.receipt.json',JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify(receipt));
 installationConfirmed=true;
})().catch(()=>{console.error('Original proxy installation blocked or uncertain; preserve exact intent and inspect without replay. No publication requested.');process.exitCode=1;}).finally(()=>{
 if(!heldFence)return;const stamp=fs.fstatSync(heldFence.fd);fs.closeSync(heldFence.fd);
 // A failed/uncertain successor installation retains the exact admission fence;
 // observation must settle it before any repair can be claimed. No old record,
 // intent, selector or unrelated lock is deleted to make an upgrade pass.
 if(installationConfirmed||!installationAttempted){const current=fs.lstatSync(heldFence.file);if(current.dev===stamp.dev&&current.ino===stamp.ino)fs.unlinkSync(heldFence.file);}
});
