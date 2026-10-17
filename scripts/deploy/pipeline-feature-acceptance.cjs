'use strict';
// Serialized into the original registered guest. Never starts a VM/service, retries
// a mutation, changes SDK discovery, chooses another transport, or decides approval.
async function collectFeatureAcceptance(input){
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),net=require('node:net');
 const check=input.check,scope=input.context,reason='Verify the existing Pipeline feature workflow';
 const steps=['terminal-open','terminal-view','search-paths','search-content','search-unknown','terminal-close'];
 if(!check||check.deviceId!==input.deviceId||check.physicalHost!==input.physicalHost||check.deviceFingerprint!==input.fingerprint||!steps.every(s=>typeof check.steps?.[s]?.executionId==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(check.steps[s].executionId)))throw Error('Feature plan identity mismatch');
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
  const proof=require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_FEATURE_IPC:ipcDir,AGLIT_FEATURE_CONFIG:configFile},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true});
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
 const expectedEndpoint=sdk.transport==='unix'?path.join(ipcDir,endpointName+'.sock'):"\\\\.\\pipe\\aglit-ai-sdk-"+crypto.createHash('sha256').update(ipcDir+'-'+endpointName).digest('hex').slice(0,12);
 if(sdk.endpoint!==expectedEndpoint||!Number.isSafeInteger(generation.pid)||generation.pid<1)throw Error('Original active SDK owner differs');
 function assertSocketOwner(){
  const cp=require('node:child_process');
  if(sdk.transport==='unix'){
   const proof=cp.execFileSync('/usr/sbin/lsof',['-n','-P','-a','-p',String(generation.pid),'-U','-Fn'],{encoding:'utf8',timeout:5000,maxBuffer:65536});
   if(!proof.split('\n').includes('n'+sdk.endpoint))throw Error('Original active SDK owner differs');
  }else{
   const script=`$ErrorActionPreference="Stop";Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;public static class AglitFeaturePipePeer{[DllImport("kernel32.dll",SetLastError=true)] public static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint pid);}';$p=[IO.Pipes.NamedPipeClientStream]::new(".",$env:AGLIT_FEATURE_PIPE,[IO.Pipes.PipeDirection]::InOut);try{$p.Connect(3000);[uint32]$serverPid=0;if(![AglitFeaturePipePeer]::GetNamedPipeServerProcessId($p.SafePipeHandle,[ref]$serverPid)){exit 1};[Console]::Out.Write($serverPid)}finally{$p.Dispose()}`;
   const proof=cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_FEATURE_PIPE:sdk.endpoint.slice("\\\\.\\pipe\\".length)},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true});
   if(proof!==String(generation.pid))throw Error('Original active SDK owner differs');
  }
 }
 function assertEndpointFresh(){
  if(!readPrivate(configFile,16384).equals(configBytes)||sdk.transport==='unix'&&stamp(fs.lstatSync(sdk.endpoint))!==endpointStamp)throw Error('Original active SDK owner differs');
 }
 assertEndpointFresh();assertSocketOwner();
 const handshake=await ipc(null,8000);

 const observation={checkedAt:Date.now(),deviceId:check.deviceId,physicalHost:check.physicalHost,sourceCommit:generation.gitCommit,generationId:generation.id,deviceFingerprint:fingerprint,packageSha256:input.packageSha256,sdkState:handshake.ready?'ready':'blocked',sdkReason:handshake.ready?'none':'auth-denied',scopeState:'missing',agentId:null,taskId:null,sessionId:null,records:[]};
 async function finalizeObservation(){
  assertEndpointFresh();assertSocketOwner();
  const current=await inventory(),active=current.generations?.find(g=>g.id===current.activeGenerationId&&g.live);
  if(current.deviceId!==check.deviceId||current.activeGenerationId!==check.generationId||active?.gitCommit!==check.sourceCommit||active?.pid!==generation.pid)throw Error('Original serving generation changed');
  assertEndpointFresh();assertSocketOwner();observation.checkedAt=Date.now();return observation;
 }
 const validId=value=>typeof value==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(value);
 if(scope&&(typeof scope!=='object'||Array.isArray(scope)||Object.keys(scope).some(k=>!['agentId','taskId','sessionId','searchRoot','searchFile','searchPattern','taskName'].includes(k))))throw Error('Closed protected canonical feature context required');
 // Capability comes only from this authenticated loaded server, never source
 // provenance. Preserve any already-admitted canonical scope and attempted IDs;
 // missing support cannot authorize a probe, reset an attempt or release custody.
 if(!handshake.validationRejection){
  observation.sdkState='blocked';observation.sdkReason='validation-rejection-unavailable';
  if(check.scope&&['agentId','taskId','sessionId'].every(k=>validId(check.scope[k])))for(const key of ['agentId','taskId','sessionId'])observation[key]=check.scope[key];
  return finalizeObservation();
 }
 if(!scope||!['agentId','taskId','sessionId'].every(k=>validId(scope[k])))return finalizeObservation();
 function payload(name,args,executionId){return {jsonrpc:'2.0',id:executionId,method:'tools/call',params:{name,arguments:{...args,x_aglit_ai_tool_reason:reason,x_aglit_ai_risk_score:0}},context:{agentId:scope.agentId,sessionId:scope.sessionId},_meta:{source:'operator_diagnostic',sessionId:scope.sessionId,conversationSessionId:scope.sessionId,useDesktopApprovals:true,requestedToolExecutionId:executionId}};}
 const call=async(name,args,id,timeout=15000)=>ipc({method:'POST',path:'/agents/'+encodeURIComponent(scope.agentId)+'/tools/execute',body:payload(name,args,id)},timeout);
 const unpack=response=>{const r=response?.result??response;let value=r?._meta?.result??r?.structuredContent;if(!value){try{value=JSON.parse(r?.content?.find(c=>c.type==='text')?.text);}catch{}}return value;};
 const taskResponse=await call('p1_task',{action:'get',taskId:scope.taskId},crypto.randomUUID());const taskResult=unpack(taskResponse),task=taskResult?.task;
 // Configuration supplies routing only. The existing runtime task and its original
 // chat must prove that exact binding before any terminal/search invocation.
 if(taskResult?.success!==true||taskResult.taskId!==undefined&&taskResult.taskId!==scope.taskId||task?.id!==scope.taskId||task.chatTarget?.deviceId!==check.deviceId||task.chatTarget?.agentId!==scope.agentId||task.chatTarget?.sessionId!==scope.sessionId)return finalizeObservation();
 const chatResponse=await call('p1_chat',{action:'get',task_id:scope.taskId,include_messages:false,include_tool_executions:false,message_limit:1,tool_execution_limit:1},crypto.randomUUID());
 const chat=unpack(chatResponse);if(chat?.success!==true||chat.conversation?.id!==scope.sessionId)return finalizeObservation();
 observation.agentId=scope.agentId;observation.taskId=scope.taskId;observation.sessionId=scope.sessionId;
 if(['paused','cancelled','canceled'].includes(task.status)||task.pauseUntil||task.pausedUntil){observation.scopeState='paused';return finalizeObservation();}
 observation.scopeState='ready';
 // Validate the bounded fixture before opening any diagnostic resource.
 if(typeof scope.searchRoot!=='string'||!path.isAbsolute(scope.searchRoot)||typeof scope.searchFile!=='string'||path.basename(scope.searchFile)!==scope.searchFile||typeof scope.searchPattern!=='string'||!scope.searchPattern||scope.searchPattern.length>200){observation.scopeState='missing';return finalizeObservation();}
 const fixture=path.join(scope.searchRoot,scope.searchFile);
 try{const stat=fs.lstatSync(fixture);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024||fs.realpathSync(fixture)!==fixture){observation.scopeState='missing';return finalizeObservation();}}catch{observation.scopeState='missing';return finalizeObservation();}
 // A validation failure precedes tool admission. Keep its actual authenticated
 // response in a private, exclusive receipt, outside tool-use. Missing receipts
 // after an intent remain uncertain; inspection never resends the request.
 const digest=value=>crypto.createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
 const closed=(value,required,optional=[])=>value&&typeof value==='object'&&!Array.isArray(value)&&required.every(k=>Object.hasOwn(value,k))&&Object.keys(value).every(k=>required.includes(k)||optional.includes(k));
 const negativeRequest=()=>({method:'POST',path:'/agents/'+encodeURIComponent(scope.agentId)+'/tools/execute',body:payload('p1_file',{action:'search_paths',path:fixture,file_pattern:scope.searchFile,max_results:1,windowId:'aglit-feature-'+check.deploymentId+'-'+check.deviceId,unknown_contract_probe:true},check.steps['search-unknown'].executionId)});
 const proofBinding=()=>({kind:'aglit-feature-preflight-rejection-v1',deploymentId:check.deploymentId,releaseId:check.releaseId,releaseReceiptDigest:check.releaseReceiptDigest,deviceId:check.deviceId,sourceCommit:check.sourceCommit,generationId:check.generationId,generationPid:generation.pid,executionId:check.steps['search-unknown'].executionId,agentId:scope.agentId,taskId:scope.taskId,sessionId:scope.sessionId,planCreatedAt:check.createdAt,attemptedAt:check.steps['search-unknown'].attemptedAt,requestDigest:digest(negativeRequest())});
 function validRejection(response){
  if(!closed(response,['statusCode','body'])||!Number.isInteger(response.statusCode)||response.statusCode<400||response.statusCode>499)return false;
  const body=response.body,e=body?.error,d=e?.data,lookup=d?.schemaLookup,a=lookup?.arguments;
  return closed(body,['jsonrpc','id','error'])&&body.jsonrpc==='2.0'&&body.id===check.steps['search-unknown'].executionId&&closed(e,['code','message','data'])&&e.code===-32602&&typeof e.message==='string'&&e.message.length<=4096&&
   closed(d,['action','issues','unknownFields','schemaLookup'],['requiredFields','allowedFields'])&&d.action==='search_paths'&&Array.isArray(d.unknownFields)&&d.unknownFields.length===1&&d.unknownFields[0]==='unknown_contract_probe'&&Array.isArray(d.issues)&&d.issues.length===1&&closed(d.issues[0],['path','code','message'])&&d.issues[0].path==='unknown_contract_probe'&&d.issues[0].code==='unknown_field'&&d.issues[0].message==='is not allowed'&&
   ['requiredFields','allowedFields'].every(k=>d[k]===undefined||Array.isArray(d[k])&&d[k].length<=200&&d[k].every(v=>typeof v==='string'&&v.length<=4096))&&closed(lookup,['tool','arguments'])&&lookup.tool==='p1_system'&&closed(a,['action','tool_name','x_aglit_ai_tool_reason','x_aglit_ai_risk_score'],['tool_action'])&&a.action==='view_action_input_schema'&&a.tool_name==='p1_file'&&a.tool_action==='search_paths'&&a.x_aglit_ai_tool_reason==='Checking tool inputs'&&a.x_aglit_ai_risk_score===0;
 }
 const receiptPath=path.join(ipcDir,'feature-rejection-'+check.steps['search-unknown'].executionId+'.json'),intentPath=receiptPath+'.intent';
 function assertReceiptPrivacy(file){
  if(process.platform!=='win32')return;
  const script="$ErrorActionPreference='Stop';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$acl=Get-Acl -LiteralPath $env:AGLIT_FEATURE_RECEIPT;if(([Security.Principal.NTAccount]$acl.Owner).Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid){exit 1};foreach($r in $acl.Access){if($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){exit 1}};[Console]::Out.Write('private')";
  if(require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_FEATURE_RECEIPT:file},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true})!=='private')throw Error('Private feature evidence unavailable');
 }
 function writeExclusive(file,value){
  const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}assertReceiptPrivacy(file);
 }
 function rejectionProof(){
  if(!fs.existsSync(receiptPath))return null;
  assertEndpointFresh();assertSocketOwner();assertReceiptPrivacy(receiptPath);assertReceiptPrivacy(intentPath);
  const receipt=JSON.parse(readPrivate(receiptPath,131072)),intent=JSON.parse(readPrivate(intentPath,16384)),binding=proofBinding(),proof=receipt?.proof;
  if(!closed(receipt,['proof','request','configDigest','endpointStamp'])||!closed(proof,[...Object.keys(binding),'receivedAt','response'])||!closed(intent,Object.keys(binding))||Object.keys(binding).some(k=>proof[k]!==binding[k]||intent[k]!==binding[k])||JSON.stringify(receipt.request)!==JSON.stringify(negativeRequest())||digest(receipt.request)!==proof.requestDigest||receipt.configDigest!==digest(configBytes.toString())||receipt.endpointStamp!==(endpointStamp??null)||!Number.isSafeInteger(proof.receivedAt)||proof.receivedAt<binding.attemptedAt||proof.receivedAt>Date.now()+5000||!validRejection(proof.response))throw Error('Original preflight rejection proof differs');
  return proof;
 }
 function record(step){
  const executionId=check.steps[step].executionId,toolName=step.startsWith('terminal')?'p1_terminal':'p1_file';
  const action={'terminal-open':'open','terminal-view':'view','terminal-close':'close','search-paths':'search_paths','search-content':'search_content','search-unknown':'search_paths'}[step];
  const absent={executionId,toolName,action,agentId:scope.agentId,sessionId:scope.sessionId,state:'absent',approvalPending:false,output:'',exitCode:null,resultSuccess:false,matchCount:0,unknownRejected:false,toolReason:reason,rejectionProof:null};
  const candidates=[];
  for(const session of [path.join(root,'sessions',scope.sessionId),path.join(root,'agents',scope.agentId,'sessions',scope.sessionId)]){
   const dir=path.join(session,'tool-use');if(!fs.existsSync(dir))continue;if(fs.lstatSync(session).isSymbolicLink()||fs.lstatSync(dir).isSymbolicLink())throw Error('Canonical audit directory required');
   const names=fs.readdirSync(dir);if(names.length>20000)throw Error('Audit directory bound exceeded');
   for(const name of names.filter(n=>n.endsWith('_'+executionId+'.json')))candidates.push(path.join(dir,name));
  }
  const proof=step==='search-unknown'?rejectionProof():null;
  if(proof){if(candidates.length)throw Error('Preflight rejection also has an execution record');return {...absent,state:'rejected',unknownRejected:true,rejectionProof:proof};}
  if(!candidates.length)return absent;if(candidates.length!==1)throw Error('Original execution record is ambiguous');
  const raw=JSON.parse(readPrivate(candidates[0],2*1024**2,false)),meta=raw.metadata,args=raw.request?.arguments,response=raw.response;
  // The writer binds the execution through the unique filename in this canonical
  // session directory. Regular start/completion records persist agentId, request
  // and isExecuting; id/sessionId are optional approval metadata, not required fields.
  if(meta?.agentId!==scope.agentId||
     meta.id!==undefined&&meta.id!==executionId||
     meta.sessionId!==undefined&&meta.sessionId!==scope.sessionId||
     raw.request?.toolName!==toolName||args?.action!==action||args.x_aglit_ai_tool_reason!==reason)throw Error('Original audited execution identity differs');
  const result=unpack(response)??response?._meta,text=(response?.content??[]).filter(c=>c.type==='text').map(c=>c.text).join('\n')+' '+(typeof response?.error==='string'?response.error:'');
  const approvalPending=value=>['pending','pending_approval','PENDING_APPROVAL'].includes(value);
  const pending=approvalPending(meta.approvalStatus)||approvalPending(response?.status)||raw.content==='PENDING_APPROVAL';
  const state=pending||meta.isExecuting!==false||!response?'pending':raw.isError===true||response?.isError===true?'failed':'completed';
  const output=(typeof result?.output==='string'?result.output:typeof result?.stdout==='string'?result.stdout:'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
  const expectedWindow='aglit-feature-'+check.deploymentId+'-'+check.deviceId;
  const processIdle=step==='terminal-view'&&result?.processStatus==='idle'&&result?.isProcessRunning===false;
  const capturedStatus=output.match(/^COMMAND_EXIT_STATUS=([0-9]+)$/m);
  const exitCode=Number.isSafeInteger(result?.exitCode)?result.exitCode:processIdle&&capturedStatus?Number(capturedStatus[1]):null;
  const resultSuccess=state==='completed'&&(step==='terminal-open'?result?.commandSubmitted===true&&result?.windowId===expectedWindow:step==='terminal-view'?processIdle&&result?.windowId===expectedWindow:step==='terminal-close'?response?._meta?.sessionClosed===true&&response?._meta?.windowId===expectedWindow:response?._meta?.executionMode==='codex-native'&&response?._meta?.exitCode===0);
  const matchCount=Number.isSafeInteger(result?.continuation?.returned)?result.continuation.returned:Array.isArray(result?.matches)?result.matches.length:Array.isArray(result?.paths)?result.paths.length:Array.isArray(result?.results)?result.results.length:0;
  return {...absent,state,approvalPending:pending,output:output.slice(-4096),exitCode,resultSuccess,matchCount:Math.min(200,matchCount),unknownRejected:false,toolReason:args.x_aglit_ai_tool_reason};
 }
 observation.records=steps.map(record);
 if(input.step){
  if(!steps.includes(input.step)||check.steps[input.step].phase!=='attempted'||record(input.step).state!=='absent')throw Error('Inspect original feature execution; do not replay');
  const index=steps.indexOf(input.step);if(observation.records.slice(0,index).some(r=>!['completed','failed','rejected'].includes(r.state)||r.approvalPending))throw Error('Earlier original feature execution is unresolved');
  if(input.step==='terminal-close'&&record('terminal-open').state!=='completed')throw Error('Owned diagnostic terminal was not opened');
  const windowId='aglit-feature-'+check.deploymentId+'-'+check.deviceId,marker='AGLIT_PIPELINE_AUDIT_'+check.deploymentId+'_'+check.deviceId;
  let args;
  if(input.step==='terminal-open'){
   const command=process.platform==='win32'?"Write-Output '"+marker+"'; $aglitStatus=$?; if($aglitStatus){Write-Output 'COMMAND_EXIT_STATUS=0'}else{Write-Output 'COMMAND_EXIT_STATUS=1'}":"printf '%s\\n' '"+marker+"'; aglit_status=$?; printf 'COMMAND_EXIT_STATUS=%s\\n' \"$aglit_status\"";
   args={action:'open',windowId,name:'Pipeline feature verification',command};
  }else if(input.step.startsWith('terminal'))args={action:input.step==='terminal-view'?'view':'close',windowId};
  else{
   if(typeof scope.searchRoot!=='string'||!path.isAbsolute(scope.searchRoot)||typeof scope.searchFile!=='string'||path.basename(scope.searchFile)!==scope.searchFile||typeof scope.searchPattern!=='string'||!scope.searchPattern||scope.searchPattern.length>200)throw Error('Explicit bounded original source fixture required');
   const fixture=path.join(scope.searchRoot,scope.searchFile),stat=fs.lstatSync(fixture);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024||fs.realpathSync(fixture)!==fixture)throw Error('Canonical bounded search fixture required');
   args=input.step==='search-content'?{action:'search_content',path:fixture,pattern:scope.searchPattern,glob:scope.searchFile,max_results:1,windowId}:{action:'search_paths',path:fixture,file_pattern:scope.searchFile,max_results:1,windowId,...(input.step==='search-unknown'?{unknown_contract_probe:true}:{})};
  }
  // Recheck the original owner immediately before the one admitted dispatch.
  assertSocketOwner();
  const fresh=await inventory();if(fresh.activeGenerationId!==check.generationId||fresh.deviceId!==check.deviceId||JSON.stringify(JSON.parse(readPrivate(configFile,16384)))!==JSON.stringify(sdk))throw Error('Original SDK owner changed before dispatch');
  if(input.step==='search-unknown'){
   const binding=proofBinding();if(!Number.isSafeInteger(binding.attemptedAt)||binding.attemptedAt<check.createdAt)throw Error('Persisted attempted feature plan required');
   // O_EXCL prevents a second dispatch even if the original response/receipt is lost.
   writeExclusive(intentPath,binding);
   let response;try{response=await ipc(negativeRequest(),65000,true);}catch{/* No receipt means uncertain, never a fabricated rejection. */}
   if(response?.capabilityBlocked){observation.sdkState='blocked';observation.sdkReason='validation-rejection-unavailable';observation.scopeState='missing';}
   if(response?.validationRejection&&validRejection(response.validationRejection)){
    assertEndpointFresh();assertSocketOwner();
    writeExclusive(receiptPath,{proof:{...binding,receivedAt:Date.now(),response:response.validationRejection},request:negativeRequest(),configDigest:digest(configBytes.toString()),endpointStamp:endpointStamp??null});
   }
  }else try{await call(input.step.startsWith('terminal')?'p1_terminal':'p1_file',args,check.steps[input.step].executionId,65000);}catch{/* Outcome is read from that exact persisted execution; never replay. */}
  observation.records=steps.map(record);observation.checkedAt=Date.now();
 }
 return finalizeObservation();
}
function classifyFeatureFailure(message){
 const reasons={'Original SDK authentication denied':'sdk-auth-denied','Original SDK endpoint unavailable':'sdk-endpoint-unavailable','Original active SDK owner differs':'sdk-endpoint-unavailable','Original SDK transport unavailable':'sdk-configuration-invalid','Original private SDK authority unavailable':'sdk-configuration-invalid','Feature SDK request outcome unconfirmed':'sdk-timeout','Invalid SDK response':'sdk-protocol-invalid','Invalid duplicate SDK handshake':'sdk-protocol-invalid','Bounded SDK response required':'sdk-protocol-invalid','Original serving generation changed':'source-mismatch','Device identity mismatch':'identity-mismatch','Explicit bounded original source fixture required':'scope-unavailable','Canonical bounded search fixture required':'scope-unavailable'};
 return Object.hasOwn(reasons,message)?reasons[message]:'ownership-uncertain';
}
module.exports={collectFeatureAcceptance,classifyFeatureFailure};
