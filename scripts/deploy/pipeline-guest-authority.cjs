'use strict';
// Shared original-guest authority. expectedGuestIdentity is guest runtime provenance,
// never host package provenance. IDs route only; authenticated canonical task/chat prove scope.
async function openGuestAuthority(input){
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),net=require('node:net');
 const check=input.expectedGuestIdentity,scope=input.context,reason=input.reason;
 if(!check||check.deviceId!==input.deviceId||check.physicalHost!==input.physicalHost||check.deviceFingerprint!==input.fingerprint)throw Error('Feature plan identity mismatch');
 const root=process.platform==='win32'?path.join(process.env.APPDATA,'Aglit AI'):path.join(os.homedir(),'Library/Application Support/Aglit AI');
 const fingerprint=crypto.createHash('sha256').update(crypto.createPublicKey(fs.readFileSync(path.join(root,'app-rsa-key.pem'))).export({type:'spki',format:'der'})).digest('hex');
 if(fingerprint!==input.fingerprint)throw Error('Device identity mismatch');
 const configFile=path.join(root,'ipc/sdk-ipc.json');
 const ipcDir=path.join(root,'ipc'),ipcStat=fs.lstatSync(ipcDir);
 if(!ipcStat.isDirectory()||ipcStat.isSymbolicLink()||fs.realpathSync(ipcDir)!==ipcDir||process.platform!=='win32'&&(ipcStat.uid!==process.getuid()||(ipcStat.mode&0o077)!==0))throw Error('Original private SDK authority unavailable');

 function readPrivate(file,maximum,privateMode=true){
  const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size<1||st.size>maximum||fs.realpathSync(file)!==path.resolve(file)||process.platform!=='win32'&&(st.uid!==process.getuid()||privateMode&&(st.mode&0o077)!==0))throw Error('Private feature evidence unavailable');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));try{
   const opened=fs.fstatSync(fd);if(!opened.isFile()||opened.ino!==st.ino||opened.dev!==st.dev||opened.size!==st.size)throw Error('Feature evidence changed');
   const bytes=Buffer.alloc(maximum+1);let length=0,count;
   while(length<bytes.length&&(count=fs.readSync(fd,bytes,length,bytes.length-length,null))>0)length+=count;
   const after=fs.fstatSync(fd),current=fs.lstatSync(file);
   if(length>maximum||after.ino!==st.ino||after.dev!==st.dev||after.size!==st.size||after.mtimeMs!==st.mtimeMs||after.ctimeMs!==st.ctimeMs||current.ino!==st.ino||current.dev!==st.dev)throw Error('Feature evidence changed');return bytes.subarray(0,length);
  }finally{fs.closeSync(fd);}
 }
 if(process.platform==='win32'){
  const script="$ErrorActionPreference='Stop';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;foreach($p in @($env:AGLIT_FEATURE_IPC,$env:AGLIT_FEATURE_CONFIG)){$acl=Get-Acl -LiteralPath $p;if(([Security.Principal.NTAccount]$acl.Owner).Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid){exit 1};foreach($r in $acl.Access){if($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){exit 1}}};[Console]::Out.Write('private')";
  const proof=require('node:child_process').execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_FEATURE_IPC:ipcDir,AGLIT_FEATURE_CONFIG:configFile},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true});
  if(proof!=='private')throw Error('Original private SDK authority unavailable');
 }
 const configBytes=readPrivate(configFile,16384),sdk=JSON.parse(configBytes);
 let endpointStamp;const stamp=st=>[st.dev,st.ino,st.uid,st.mode,st.ctimeMs,st.mtimeMs].join(':');
 if(!['unix','pipe'].includes(sdk.transport)||typeof sdk.token!=='string'||!sdk.token||typeof sdk.endpoint!=='string')throw Error('Original SDK transport unavailable');
 if(sdk.transport==='unix'){
  const st=fs.lstatSync(sdk.endpoint);endpointStamp=stamp(st);if(process.platform==='win32'||!st.isSocket()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)!==0||path.dirname(sdk.endpoint)!==path.join(root,'ipc'))throw Error('Original SDK endpoint unavailable');
 }else if(process.platform!=='win32'||!sdk.endpoint.startsWith("\\\\.\\pipe\\aglit-ai-sdk-")||!/^[a-f0-9]{12}(?:[a-f0-9]{4})?$/.test(sdk.endpoint.slice("\\\\.\\pipe\\aglit-ai-sdk-".length)))throw Error('Original SDK endpoint unavailable');
 // One request per authenticated configured connection. No socket/XPC/HTTP fallback
 // and no retry after a request has been sent. The persisted execution ID survives.
 async function ipc(request,timeout=15000,captureRejection=false){
  return new Promise((resolve,reject)=>{
   const socket=net.createConnection(sdk.endpoint),id=crypto.randomUUID();let buffer='',sent=false,done=false;
   const finish=(error,result)=>{if(done)return;done=true;clearTimeout(timer);socket.destroy();error?reject(Error(error)):resolve(result);};
   const deadline=Date.now()+timeout,timer=setTimeout(()=>finish('Feature SDK request outcome unconfirmed'),timeout);
   socket.setEncoding('utf8');socket.once('connect',()=>{if(done)return;try{assertEndpointFresh();assertSocketOwner();if(Date.now()>=deadline)return finish('Feature SDK request outcome unconfirmed');socket.write(JSON.stringify({type:'handshake',token:sdk.token})+'\n');}catch{return finish('Original active SDK owner differs');}});
   socket.on('error',()=>finish('Original SDK endpoint unavailable'));socket.on('close',()=>finish('Feature SDK request outcome unconfirmed'));
   socket.on('data',chunk=>{if(done)return;buffer+=chunk;if(Buffer.byteLength(buffer)>2*1024**2)return finish('Bounded SDK response required');let at;while((at=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);let frame;try{frame=JSON.parse(line);}catch{return finish('Invalid SDK response');}
    if(frame.type==='handshake'){if(frame.ok!==true)return finish('Original SDK authentication denied');try{assertEndpointFresh();assertSocketOwner();}catch{return finish('Original active SDK owner differs');}const validationRejection=frame.version===1&&frame.capabilities?.validationRejection===true;if(!request)return finish(null,{ready:true,validationRejection});if(done||Date.now()>=deadline)return finish('Feature SDK request outcome unconfirmed');if(sent)return finish('Invalid duplicate SDK handshake');if(captureRejection&&!validationRejection)return finish(null,{capabilityBlocked:true});sent=true;socket.write(JSON.stringify({id,request})+'\n');}
    else if(frame.id===id){if(frame.ok!==true){if(captureRejection&&frame.validationRejection)return finish(null,{validationRejection:frame.validationRejection});return finish('Feature SDK request rejected');}finish(null,frame.result);}
   }});
  });
 }
  const origin=new URL(sdk.httpBaseUrl);if(origin.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(origin.hostname))throw Error('Original supervisor must remain loopback');
 async function inventory(){const response=await fetch(new URL('/__aglit/deploy/inventory',origin),{headers:{'x-aglit-sdk-authorization':sdk.token},signal:AbortSignal.timeout(15000)});if(!response.ok)throw Error('Original supervisor unavailable');return response.json();}
 const live=await inventory(),generation=live.generations?.find(g=>g.id===live.activeGenerationId&&g.live);
 if(live.deviceId!==check.deviceId||live.activeGenerationId!==check.generationId||generation?.gitCommit!==check.sourceCommit)throw Error('Original serving generation changed');
 const endpointName='sdk-'+check.generationId.replace(/[^A-Za-z0-9._-]+/g,'-').slice(0,96);
 let expectedEndpoint;
 if(sdk.transport==='unix'){
  // Match local-sdk-endpoint.ts: sun_path includes the private IPC directory.
  const limit=process.platform==='darwin'?103:107;
  expectedEndpoint=path.join(ipcDir,endpointName+'.sock');
  if(Buffer.byteLength(expectedEndpoint)>limit)expectedEndpoint=path.join(ipcDir,'sdk-'+crypto.createHash('sha256').update(expectedEndpoint).digest('hex').slice(0,24)+'.sock');
  if(Buffer.byteLength(expectedEndpoint)>limit)throw Error('Original SDK endpoint unavailable');
 }else expectedEndpoint="\\\\.\\pipe\\aglit-ai-sdk-"+crypto.createHash('sha256').update(ipcDir+'-'+endpointName).digest('hex').slice(0,12);
 if(sdk.endpoint!==expectedEndpoint||!Number.isSafeInteger(generation.pid)||generation.pid<1)throw Error('Original active SDK owner differs');
 function assertSocketOwner(){
  const cp=require('node:child_process');
  if(sdk.transport==='unix'){
   const proof=cp.execFileSync('/usr/sbin/lsof',['-n','-P','-a','-p',String(generation.pid),'-U','-Fn'],{encoding:'utf8',timeout:5000,maxBuffer:65536});
   if(!proof.split('\n').includes('n'+sdk.endpoint))throw Error('Original active SDK owner differs');
  }else{
   const script=`$ErrorActionPreference="Stop";Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;public static class AglitFeaturePipePeer{[DllImport("kernel32.dll",SetLastError=true)] public static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint pid);}';$p=[IO.Pipes.NamedPipeClientStream]::new(".",$env:AGLIT_FEATURE_PIPE,[IO.Pipes.PipeDirection]::InOut);try{$p.Connect(3000);[uint32]$serverPid=0;if(![AglitFeaturePipePeer]::GetNamedPipeServerProcessId($p.SafePipeHandle,[ref]$serverPid)){exit 1};[Console]::Out.Write($serverPid)}finally{$p.Dispose()}`;
   const proof=cp.execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_FEATURE_PIPE:sdk.endpoint.slice("\\\\.\\pipe\\".length)},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true});
   if(proof!==String(generation.pid))throw Error('Original active SDK owner differs');
  }
 }
 function assertEndpointFresh(){
  if(!readPrivate(configFile,16384).equals(configBytes)||sdk.transport==='unix'&&stamp(fs.lstatSync(sdk.endpoint))!==endpointStamp)throw Error('Original active SDK owner differs');
 }
 assertEndpointFresh();assertSocketOwner();
 const handshake=await ipc(null,8000);

 const observation={checkedAt:Date.now(),deviceId:check.deviceId,physicalHost:check.physicalHost,sourceCommit:generation.gitCommit,generationId:generation.id,deviceFingerprint:fingerprint,packageSha256:input.packageSha256,sdkState:handshake.ready?'ready':'blocked',sdkReason:handshake.ready?'none':'auth-denied',scopeState:'missing',employeeId:null,taskId:null,sessionId:null,records:[]};
 async function finalizeObservation(){
  assertEndpointFresh();assertSocketOwner();
  const current=await inventory(),active=current.generations?.find(g=>g.id===current.activeGenerationId&&g.live);
  if(current.deviceId!==check.deviceId||current.activeGenerationId!==check.generationId||active?.gitCommit!==check.sourceCommit||active?.pid!==generation.pid)throw Error('Original serving generation changed');
  assertEndpointFresh();assertSocketOwner();observation.checkedAt=Date.now();return observation;
 }
 const validId=value=>typeof value==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(value);
 if(scope&&(typeof scope!=='object'||Array.isArray(scope)||Object.keys(scope).some(k=>!['employeeId','taskId','sessionId','searchRoot','searchFile','searchPattern','taskName','proxyPort','proxyModel','delegationEmployeeId'].includes(k))))throw Error('Closed protected canonical feature context required');
 // Capability comes only from this authenticated loaded server, never source
 // provenance. Preserve any already-admitted canonical scope and attempted IDs;
 // missing support cannot authorize a probe, reset an attempt or release custody.
 if(input.requireValidationRejection&&!handshake.validationRejection){
  observation.sdkState='blocked';observation.sdkReason='validation-rejection-unavailable';
  if(check.scope&&['employeeId','taskId','sessionId'].every(k=>validId(check.scope[k])))for(const key of ['employeeId','taskId','sessionId'])observation[key]=check.scope[key];
  return {ready:false,generation,observation:await finalizeObservation()};
 }
 if(!scope||!['employeeId','taskId','sessionId'].every(k=>validId(scope[k])))return {ready:false,generation,observation:await finalizeObservation()};
 function payload(name,args,executionId){return {jsonrpc:'2.0',id:executionId,method:'tools/call',params:{name,arguments:{...args,x_aglit_ai_tool_reason:reason,x_aglit_ai_risk_score:0}},context:{employeeId:scope.employeeId,sessionId:scope.sessionId},_meta:{source:'operator_diagnostic',sessionId:scope.sessionId,conversationSessionId:scope.sessionId,useDesktopApprovals:true,requestedToolExecutionId:executionId}};}
 const call=async(name,args,id,timeout=15000)=>ipc({method:'POST',path:'/agents/'+encodeURIComponent(scope.employeeId)+'/tools/execute',body:payload(name,args,id)},timeout);
 const unpack=response=>{const r=response?.result??response;let value=r?._meta?.result??r?.structuredContent;if(!value){try{value=JSON.parse(r?.content?.find(c=>c.type==='text')?.text);}catch{}}return value;};
 const taskResponse=await call('p1_task',{action:'get',taskId:scope.taskId},crypto.randomUUID());const taskResult=unpack(taskResponse),task=taskResult?.task;
 // Configuration supplies routing only. The existing runtime task and its original
 // chat must prove that exact binding before any terminal/search invocation.
 if(taskResult?.success!==true||taskResult.taskId!==undefined&&taskResult.taskId!==scope.taskId||task?.id!==scope.taskId||task.chatTarget?.deviceId!==check.deviceId||task.chatTarget?.employeeId!==scope.employeeId||task.chatTarget?.sessionId!==scope.sessionId)return {ready:false,generation,observation:await finalizeObservation()};
 // Employees already own this canonical chat API but need not have the manager's
 // p1_chat tool. Keep the configured authenticated SDK connection and its normal
 // enrolled agent/device/session authorization; do not add a tool grant/fallback.
 const query=new URLSearchParams({employeeId:scope.employeeId,deviceId:check.deviceId,
  includeMessages:'false',includeToolExecutions:'false',includeFullToolData:'false',
  messageLimit:'1',toolExecutionLimit:'1'});
 const chat=await ipc({method:'GET',path:'/chats/'+encodeURIComponent(scope.sessionId)+'?'+query.toString()});
 const conversation=chat?.conversation;
 const chatTasks=[conversation?.taskId,conversation?.sessionContext?.taskId].filter(value=>value!==undefined&&value!==null);
 if(chat?.success!==true||conversation?.id!==scope.sessionId||conversation.employeeId!==scope.employeeId||
    conversation.sessionContext?.deviceId!==check.deviceId||!chatTasks.length||
    chatTasks.some(taskId=>taskId!==scope.taskId))return {ready:false,generation,observation:await finalizeObservation()};
 observation.employeeId=scope.employeeId;observation.taskId=scope.taskId;observation.sessionId=scope.sessionId;
 if(['paused','cancelled','canceled'].includes(task.status)||task.pauseUntil||task.pausedUntil){observation.scopeState='paused';return {ready:false,generation,observation:await finalizeObservation()};}
 observation.scopeState='ready';
 return {ready:true,task,observation,finalizeObservation,readPrivate,root,ipcDir,fs,path,crypto,sdk,configBytes,configFile,endpointStamp,generation,assertEndpointFresh,assertSocketOwner,inventory,call,unpack,payload,ipc,scope};
}
module.exports={openGuestAuthority};
