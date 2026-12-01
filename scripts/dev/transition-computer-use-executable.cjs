#!/usr/bin/env node
'use strict';
// Explicit original-host operation. No saved drain receipt or caller attestation
// can substitute for the original live SDK and acknowledged normal shutdown.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {parseArgs}=require('node:util');
const selection=require('./computer-use-native-selection.cjs');
const {control}=require('../../packages/cli/src/control.cjs');
const {verifyContainer,refreshSignedContainerIcon}=require('./prepare-signed-computer-use-container.cjs');
const sourceRoot=path.resolve(__dirname,'../..');
function need(v,message){if(!v)throw Error(message||'Exact original offline executable transition required');}
function validateDrain(drain,now=Date.now()){
 need(drain?.success===true&&drain.activeProviderInvocations===0&&drain.activeWebRtcSessions===0&&drain.unknownProviderLinkages===0,'Original providers, approvals, tools, viewers or unknown owners still block transition');
 for(const key of ['activeProviderSessionIds','activeWebRtcSessionIds','activeTaskRuns','providerTaskLinkages'])need(Array.isArray(drain[key])&&drain[key].length===0,'Complete empty original drain required');
 const timestamp=Date.parse(drain.timestamp);need(Number.isFinite(timestamp)&&timestamp<=now+1000&&now-timestamp<=10000,'Fresh original live drain required');
}
function originalReceipt(root,expected){
 selection.privateDirectory(root);const held=selection.readSelection(root),r=held.receipt;
 need(held.sha256===expected&&Object.keys(r).sort().join(',')==='executable,kind,ports,profile,root,sha256,sourceRoot');
 need(r.kind==='aglit-computer-use-development-v1'&&r.root===root&&r.profile===path.join(root,'profile')&&path.basename(root)==='Aglit Computer Use'&&r.sourceRoot===sourceRoot&&fs.realpathSync(sourceRoot)===sourceRoot);
 selection.privateDirectory(r.profile);
 need(path.isAbsolute(r.executable)&&fs.realpathSync(r.executable)===r.executable&&selection.sha(fs.readFileSync(r.executable))===r.sha256);
 need(Array.isArray(r.ports)&&r.ports.length===5&&new Set(r.ports).size===5&&r.ports.every(p=>Number.isSafeInteger(p)&&p>=1024&&p<=65535));
 return {...held,stat:fs.lstatSync(path.join(root,'installation.json'))};
}
function enrollment(receipt){
 const origin='https://dev.aglit.ai',file=path.join(os.homedir(),'Library/Application Support/Aglit Computer Use/native-devices',selection.sha(Buffer.from(origin))+'.json');
 const bytes=selection.privateBytes(file),value=JSON.parse(bytes);
 need(Object.keys(value).sort().join(',')==='deviceId,kind,origin,profile'&&value.kind==='aglit-native-computer-v1'&&value.origin===origin&&value.profile===receipt.profile&&typeof value.deviceId==='string'&&value.deviceId.length>0,'Original enrolled Dev profile required');
 return {file,bytes,deviceId:value.deviceId};
}
function assertSupervisorAndObserverAbsent(root){
 const service='gui/'+process.getuid()+'/ai.aglit.development.runtime';
 const result=cp.spawnSync('/bin/launchctl',['print',service],{encoding:'utf8',timeout:5000});
 need(!result.error&&[3,113].includes(result.status)&&/Could not find service "ai\.aglit\.development\.runtime"/.test(result.stderr||''),'Original KeepAlive supervisor must be held inactive by its owner');
 let owner;
 try{owner=JSON.parse(selection.privateBytes(path.join(root,'source-watch.json')));}catch(error){if(error.code!=='ENOENT')throw error;}
 if(owner){need(owner.source===sourceRoot&&Number.isSafeInteger(owner.pid)&&owner.pid>1,'Original observer ownership is unknown');try{process.kill(owner.pid,0);throw Error('Original source observer remains active');}catch(error){if(error.code!=='ESRCH')throw error;}}
 const processes=cp.execFileSync('/bin/ps',['-ww','-axo','pid=,args='],{encoding:'utf8',timeout:5000,maxBuffer:4*1024**2});
 need(!processes.split('\n').some(line=>line.includes(path.join(sourceRoot,'scripts/dev/watch-computer-use.cjs'))&&line.includes(root)),'Original source observer remains active');
 return processes;
}
function assertOffline(root,receipt,pid){
 const processes=assertSupervisorAndObserverAbsent(root);selection.assertNoLaunch(root);
 try{process.kill(pid,0);throw Error('Original native process has not exited normally');}catch(error){if(error.code!=='ESRCH')throw error;}
 need(!processes.split('\n').some(row=>row.includes(path.join(root,'source-app'))),'Original or unknown source native process remains');
 need(!processes.split('\n').some(row=>row.includes(path.join(sourceRoot,'scripts/dev/run-computer-use.cjs'))&&row.includes(root)),'Original source launch admission remains active');
 for(const port of receipt.ports){const result=cp.spawnSync('/usr/sbin/lsof',['-nP','-a','-iTCP:'+port,'-sTCP:LISTEN','-t'],{encoding:'utf8',timeout:5000});need(!result.error&&result.status===1&&!result.stdout?.trim(),'Native listener ownership remains or is unknown');}
}
async function liveDrain(configPath,expectedConfig){
 need(selection.privateBytes(configPath).equals(expectedConfig),'Original SDK configuration changed');
 const config=JSON.parse(expectedConfig),url=new URL(config.httpBaseUrl);
 need(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.port,'Original loopback SDK required');
 const response=await fetch(new URL('/system/deploy/drain-status',url),{headers:{'x-aglit-sdk-authorization':config.token},signal:AbortSignal.timeout(5000),redirect:'error'});
 need(response.ok,'Original live drain unavailable');const text=await response.text();need(Buffer.byteLength(text)<=1024*1024,'Bounded live drain required');
 const value=JSON.parse(text);validateDrain(value);need(selection.privateBytes(configPath).equals(expectedConfig),'Original SDK configuration changed');return value;
}
// refreshInPlace re-signs the selected container itself (new Info.plist usage
// descriptions or icon) only after the original app has quit normally, then
// records the re-signed executable's hash. Every live/offline guard still applies.
async function transitionExecutable({root,expectedReceiptSHA256,candidateExecutable,expectedCandidateSHA256,refreshInPlace=false}){
 need(process.platform==='darwin'&&process.arch==='arm64'&&typeof root==='string'&&path.isAbsolute(root)&&/^[a-f0-9]{64}$/.test(expectedReceiptSHA256||'')&&(refreshInPlace||/^[a-f0-9]{64}$/.test(expectedCandidateSHA256||'')));
 const original=selection.withNativeSelection(root,()=>originalReceipt(root,expectedReceiptSHA256)),binding=enrollment(original.receipt);
 const candidate=verifyContainer();
 if(refreshInPlace){need(candidate.executable===original.receipt.executable&&candidate.sha256===original.receipt.sha256,'In-place refresh requires the selected signed container');candidateExecutable=candidate.executable;}
 else need(candidate.executable===candidateExecutable&&candidate.sha256===expectedCandidateSHA256,'Exact reviewed signed candidate required');
 assertSupervisorAndObserverAbsent(root);
 const configPath=path.join(original.receipt.profile,'ipc/sdk-ipc.json'),config=selection.privateBytes(configPath);
 const status=await control(configPath,'status'),update=await control(configPath,'update-status');
 need(status.running===true&&status.deviceId===binding.deviceId&&typeof status.email==='string'&&status.email&&Number.isSafeInteger(status.pid)&&status.pid>1&&update.supported===true&&update.pid===status.pid,'Original authenticated Dev native owner required');
 const entry=JSON.parse(selection.privateBytes(path.join(root,'source-app/package.json'))).main;
 need(update.sourceEntry===entry&&typeof entry==='string'&&path.isAbsolute(entry)&&fs.realpathSync(entry)===entry,'Original selected source generation required');
 const command=cp.execFileSync('/bin/ps',['-ww','-p',String(status.pid),'-o','args='],{encoding:'utf8',timeout:5000}).trim();
 need(command===[original.receipt.executable,path.join(root,'source-app'),'--computer-use'].join(' '),'Original source PID changed');
 await liveDrain(configPath,config);
 selection.withNativeSelection(root,()=>{originalReceipt(root,expectedReceiptSHA256);assertSupervisorAndObserverAbsent(root);});
 const prepared=await control(configPath,'update-prepare');
 need(prepared.pid===status.pid&&prepared.quitting===true&&prepared.activeProviderInvocations===0&&prepared.activeWebRtcSessions===0&&prepared.activeFolderSyncTransfers===0,'Supported acknowledged normal shutdown required; receipt preserved');
 const deadline=Date.now()+60000;
 for(;;){try{assertOffline(root,original.receipt,status.pid);break;}catch(error){if(Date.now()>=deadline)throw error;await new Promise(resolve=>setTimeout(resolve,250));}}
 if(refreshInPlace){await refreshSignedContainerIcon();expectedCandidateSHA256=verifyContainer().sha256;}
 const checked=verifyContainer();need(checked.executable===candidateExecutable&&checked.sha256===expectedCandidateSHA256,'Candidate changed before CAS');
 const candidateStat=fs.lstatSync(candidateExecutable);
 return selection.withNativeSelection(root,()=>{
  const current=refreshInPlace?{...selection.readSelection(root),stat:fs.lstatSync(path.join(root,'installation.json'))}:originalReceipt(root,expectedReceiptSHA256);
  need(current.sha256===expectedReceiptSHA256&&current.bytes.equals(original.bytes)&&current.stat.dev===original.stat.dev&&current.stat.ino===original.stat.ino,'Original receipt changed before CAS');
  assertOffline(root,original.receipt,status.pid);need(selection.privateBytes(binding.file).equals(binding.bytes),'Original enrollment changed');
  const now=fs.lstatSync(candidateExecutable);need(['dev','ino','size','mtimeMs','ctimeMs'].every(key=>now[key]===candidateStat[key])&&selection.sha(fs.readFileSync(candidateExecutable))===expectedCandidateSHA256,'Candidate changed before CAS');
  const file=path.join(root,'installation.json'),backup=file+'.executable-'+original.sha256+'.bak';
  if(fs.existsSync(backup))need(selection.privateBytes(backup).equals(original.bytes));else fs.writeFileSync(backup,original.bytes,{flag:'wx',mode:0o600});
  const bytes=Buffer.from(JSON.stringify({...original.receipt,executable:candidateExecutable,sha256:expectedCandidateSHA256})),temporary=file+'.native-transition-'+process.pid;
  const fd=fs.openSync(temporary,'wx',0o600);
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{need(selection.privateBytes(file).equals(original.bytes),'Original receipt changed before rename');fs.renameSync(temporary,file);const directory=fs.openSync(root,'r');try{fs.fsyncSync(directory);}finally{fs.closeSync(directory);}}
  finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
  need(selection.privateBytes(file).equals(bytes),'Transition readback differs');
  return {transitioned:true,root,profile:original.receipt.profile,deviceId:binding.deviceId,previousReceiptSHA256:original.sha256,receiptSHA256:selection.sha(bytes),executable:candidateExecutable,sha256:expectedCandidateSHA256,launched:false};
 });
}
module.exports={transitionExecutable,validateDrain,originalReceipt,assertSupervisorAndObserverAbsent,assertOffline};
if(require.main===module){const {values}=parseArgs({options:{root:{type:'string'},'expected-receipt-sha256':{type:'string'},'candidate-executable':{type:'string'},'expected-candidate-sha256':{type:'string'},'refresh-in-place':{type:'boolean'}}});transitionExecutable({root:values.root,expectedReceiptSHA256:values['expected-receipt-sha256'],candidateExecutable:values['candidate-executable'],expectedCandidateSHA256:values['expected-candidate-sha256'],refreshInPlace:values['refresh-in-place']===true}).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error.message);process.exitCode=1;});}
