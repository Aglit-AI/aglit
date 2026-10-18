#!/usr/bin/env node
'use strict';
// One explicit original-proxy installation. This never creates a repair job,
// publishes a Worker, changes credentials, or updates either command listener.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const {read,hash,openStore}=require('./pipeline-native-recovery-store.cjs');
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
function nativeIdle(store=existingStore){
 let ancestorIds=[];
 if(checkpoint){if(!store)throw Error('Original native checkpoint unavailable');ancestorIds=require('./pipeline-native-recovery-continuation.cjs').verifyCheckpoint({checkpoint,config,configPath,root,store,source,sourceOnlyInstallation:true}).ancestorIds;}
 if(store?.list().some(job=>!['verified','failed'].includes(job.state)&&!ancestorIds.includes(job.id)&&!require('./pipeline-native-recovery-continuation.cjs').resolvedPredecessor(store,job)&&!require('./pipeline-native-recovery-continuation.cjs').closedPublishedListenerClaim(store,job,config,source)&&!require('./pipeline-native-recovery-continuation.cjs').closedFailedPublisher(store,job,config,source))||checkpoint&&store.list().some(job=>job.publicationContinuation?.predecessorJobId===checkpoint.predecessorJobId))throw Error('Original native repair owns work; preserve its exact record');
}
nativeIdle();
const credentials=['commandCredentialPath','buildCredentialPath','ingressCredentialPath'].map(k=>hash(read(config[k],32768))),configDigest=hash(read(configPath));
function owner(){const text=native('/bin/launchctl',['print','gui/'+process.getuid()+'/'+label]),pid=Number(text.match(/^\s*pid = (\d+)\s*$/m)?.[1]);
 if(!Number.isSafeInteger(pid)||pid<1||pid===process.pid||Number(native('/bin/ps',['-p',String(pid),'-o','uid=']))!==process.getuid()||!native('/bin/ps',['-p',String(pid),'-o','command=']).includes(plist.ProgramArguments[1]))throw Error('Original native proxy owner unavailable');
 if(native('/bin/ps',['-axo','ppid=']).split(/\s+/).includes(String(pid)))throw Error('Original native proxy still owns a child; source upgrade deferred');
 return{pid,birthDigest:hash(native('/bin/ps',['-p',String(pid),'-o','lstart=']))};
}
function custody(){if(hash(read(selector,65536,false))!==hash(before)||hash(read(configPath))!==configDigest||credentials.some((d,i)=>d!==hash(read(config[['commandCredentialPath','buildCredentialPath','ingressCredentialPath'][i]],32768))))throw Error('Original installation custody changed');}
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
 native('/bin/launchctl',['bootstrap','gui/'+process.getuid(),selector]);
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
