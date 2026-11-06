'use strict';
// One persisted inference intent, through the already-running original signer.
// This helper does not read signing keys, restart services, or retry an inference.
async function probeProxyEvidence(input,authority,dispatch=false){
 const {check,context:scope}=input,{fs,path,crypto,ipcDir,readPrivate,generation,assertEndpointFresh,assertSocketOwner}=authority;
 const step=check.steps['proxy-response'],reason='Verify the existing Pipeline feature workflow';
 const base={executionId:step.executionId,toolName:'aglit_signed_model_proxy',action:'responses',employeeId:scope.employeeId,sessionId:scope.sessionId,state:'absent',approvalPending:false,output:'',exitCode:null,resultSuccess:false,matchCount:0,unknownRejected:false,toolReason:reason,rejectionProof:null};
 const digest=value=>crypto.createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
 const marker='AGLIT_PIPELINE_PROXY_'+check.deploymentId+'_'+check.deviceId;
 if(typeof scope.proxyModel!=='string'||!/^[-A-Za-z0-9._:/]{1,128}$/.test(scope.proxyModel)||!Number.isSafeInteger(scope.proxyPort)||scope.proxyPort<1||scope.proxyPort>65535){if(!authority.observation.blockedSteps.includes('proxy-response'))authority.observation.blockedSteps.push('proxy-response');return base;}
 const local='http://127.0.0.1:'+scope.proxyPort,request={model:scope.proxyModel,stream:true,store:false,input:[{role:'user',content:[{type:'input_text',text:'Reply with exactly '+marker}]}]};
 const binding={kind:'aglit-feature-proxy-intent-v1',deploymentId:check.deploymentId,releaseId:check.releaseId,releaseReceiptDigest:check.releaseReceiptDigest,deviceId:check.deviceId,sourceCommit:check.sourceCommit,generationId:check.generationId,generationPid:generation.pid,executionId:step.executionId,employeeId:scope.employeeId,taskId:scope.taskId,sessionId:scope.sessionId,attemptedAt:step.attemptedAt,model:scope.proxyModel,port:scope.proxyPort,requestSha256:digest(request)};
 const receiptFile=path.join(ipcDir,'feature-proxy-'+step.executionId+'.json'),intentFile=receiptFile+'.intent';
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const receiptPrivacy=file=>{
  if(process.platform!=='win32')return;
  const command="$ErrorActionPreference='Stop';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$acl=Get-Acl -LiteralPath $env:AGLIT_FEATURE_PROXY_RECEIPT;if(([Security.Principal.NTAccount]$acl.Owner).Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid){exit 1};foreach($r in $acl.Access){if($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){exit 1}};[Console]::Out.Write('private')";
  if(require('node:child_process').execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true,env:{...process.env,AGLIT_FEATURE_PROXY_RECEIPT:file}})!=='private')throw Error('Original private proxy receipt required');
 };
 const exclusive=(file,value)=>{const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}receiptPrivacy(file);readPrivate(file,524288);};
 async function bounded(response,maxBytes){
  if(response.headers.get('content-length')&&Number(response.headers.get('content-length'))>maxBytes)throw Error('Bounded original proxy response required');
  if(!response.body)return '';const reader=response.body.getReader(),chunks=[];let size=0;try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>maxBytes)throw Error('Bounded original proxy response required');chunks.push(Buffer.from(part.value));}}finally{await reader.cancel().catch(()=>{});}return Buffer.concat(chunks).toString('utf8');
 }
 async function signer(){
  const response=await fetch(local+'/health',{redirect:'error',signal:AbortSignal.timeout(10000)});if(response.status!==200)throw Error('Original managed model signer unavailable');
  const health=JSON.parse(await bounded(response,16384)),signerFile=path.join(require('node:os').homedir(),'.aglit-ai','bin',process.platform==='win32'?'aglit-codex-signed-proxy.js':'aglit-codex-signed-proxy');
  const installedHash=digest(readPrivate(signerFile,5*1024*1024,false));
  const child=require('node:child_process');let signerPid;
  if(process.platform==='win32'){
   const command="$ErrorActionPreference='Stop';$ids=@(Get-NetTCPConnection -LocalPort $env:AGLIT_FEATURE_PROXY_PORT -State Listen | Select-Object -ExpandProperty OwningProcess -Unique);if($ids.Count -ne 1){exit 1};$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$ids[0]);[ordered]@{pid=[int]$ids[0];executable=$p.ExecutablePath;command=$p.CommandLine}|ConvertTo-Json -Compress";
   const owner=JSON.parse(child.execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',timeout:10000,maxBuffer:16384,windowsHide:true,env:{...process.env,AGLIT_FEATURE_PROXY_PORT:String(scope.proxyPort)}}));
   if(typeof owner.executable!=='string'||path.basename(owner.executable).toLowerCase()!=='node.exe'||typeof owner.command!=='string')throw Error('Original installed model signer process differs');
   const programs=['"'+owner.executable+'"','node','node.exe',...(/\s/.test(owner.executable)?[]:[owner.executable])],scripts=['"'+signerFile+'"',...(/\s/.test(signerFile)?[]:[signerFile])];
   if(!programs.some(program=>scripts.some(script=>(program+' '+script).toLowerCase()===owner.command.trim().toLowerCase())))throw Error('Exact installed model signer argv required');signerPid=owner.pid;
  }else{
   const owners=child.execFileSync('/usr/sbin/lsof',['-nP','-a','-iTCP:'+scope.proxyPort,'-sTCP:LISTEN','-Fp'],{encoding:'utf8',timeout:5000,maxBuffer:8192}).split('\n').filter(line=>/^p[1-9][0-9]*$/.test(line)).map(line=>Number(line.slice(1)));
   if(new Set(owners).size!==1)throw Error('One original model signer owner required');signerPid=owners[0];
   const executable=child.execFileSync('/bin/ps',['-p',String(signerPid),'-o','comm='],{encoding:'utf8',timeout:5000,maxBuffer:8192}).trim(),command=child.execFileSync('/bin/ps',['-p',String(signerPid),'-o','command='],{encoding:'utf8',timeout:5000,maxBuffer:16384});
   if(path.basename(executable)!=='node'||/[\s\x22\x27\\]/.test(executable)||/[\s\x22\x27\\]/.test(signerFile)||![executable+' '+signerFile,'node '+signerFile].includes(command.trim()))throw Error('Exact installed model signer argv required');
  }
  if(!Number.isSafeInteger(signerPid)||signerPid<1)throw Error('Original installed model signer process unavailable');
  if(health.ok!==true||health.authMode!=='managed-device'||health.deviceId!==check.deviceId||health.authenticatedPreflightVersion!==1||health.publicApiTarget!==true||health.targetBaseUrl!=='https://console.aglit.ai'||health.loadedSourceSha256!==installedHash)throw Error('Original installed public model signer identity differs');
  return {sourceSha256:installedHash,targetBaseUrl:health.targetBaseUrl,signerPid};
 }
 const parseBody=body=>{
  let completed=null,output='';for(const line of body.split(/\r?\n/)){if(!line.startsWith('data:'))continue;const text=line.slice(5).trim();if(!text||text==='[DONE]')continue;let event;try{event=JSON.parse(text);}catch{throw Error('Actual model response stream required');}
   if(event.type==='response.output_text.delta'&&typeof event.delta==='string')output+=event.delta;
   if(event.type==='response.failed'||event.type==='response.incomplete'||event.type==='error')throw Error('Actual model response failed');
   if(event.type==='response.completed'){if(completed)throw Error('One terminal model response required');completed=event.response;}
  }
  if(!completed||completed.status!=='completed'||typeof completed.id!=='string'||!completed.id||completed.id.length>256)throw Error('Terminal public model response required');
  const final=(completed.output??[]).flatMap(item=>Array.isArray(item.content)?item.content:[]).filter(item=>item.type==='output_text'&&typeof item.text==='string').map(item=>item.text).join('\n');
  const reply=(final||output).trim();if(reply!==marker)throw Error('Original model response marker differs');return {responseId:completed.id,replySha256:digest(reply)};
 };
 if(dispatch){
  if(step.phase!=='attempted'||!Number.isSafeInteger(step.attemptedAt)||step.attemptedAt<check.createdAt)throw Error('Original proxy dispatch intent required');
  assertEndpointFresh();assertSocketOwner();const before=await signer();exclusive(intentFile,binding);
  const preflight=await fetch(local+'/backend-api/codex/preflight',{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000)});
  const ready=preflight.status===204&&preflight.headers.get('x-aglit-model-gateway-preflight')==='ready';await bounded(preflight,4096);
  if(!ready)throw Error('Authenticated public model preflight unavailable');
  const response=await fetch(local+'/v1/responses',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(request),redirect:'error',signal:AbortSignal.timeout(90000)}),body=await bounded(response,262144);
  if(response.status!==200)throw Error('Actual public model inference unavailable');parseBody(body);
  assertEndpointFresh();assertSocketOwner();const after=await signer();if(!same(before,after))throw Error('Original model signer changed during inference');
  exclusive(receiptFile,{binding,signer:after,preflight:{status:preflight.status,ready},response:{status:response.status,body},receivedAt:Date.now()});
 }
 if(!fs.existsSync(receiptFile)){
  if(!dispatch&&step.phase==='prepared')try{await signer();}catch{if(!authority.observation.blockedSteps.includes('proxy-response'))authority.observation.blockedSteps.push('proxy-response');}
  return base;
 }
 receiptPrivacy(receiptFile);receiptPrivacy(intentFile);
 assertEndpointFresh();assertSocketOwner();const receipt=JSON.parse(readPrivate(receiptFile,524288)),intent=JSON.parse(readPrivate(intentFile,16384));
 if(!same(intent,binding)||!same(receipt.binding,binding)||!Number.isSafeInteger(receipt.receivedAt)||receipt.receivedAt<step.attemptedAt||receipt.receivedAt>Date.now()+5000||receipt.preflight?.status!==204||receipt.preflight.ready!==true||receipt.response?.status!==200||typeof receipt.response.body!=='string'||Buffer.byteLength(receipt.response.body)>262144)throw Error('Original public proxy receipt differs');
 const currentSigner=await signer();if(!same(receipt.signer,currentSigner))throw Error('Installed model signer changed after inference');
 const result=parseBody(receipt.response.body);
 return {...base,state:'completed',resultSuccess:true,output:JSON.stringify({kind:'aglit-feature-proxy-proof-v1',generationPid:generation.pid,model:scope.proxyModel,signerPid:currentSigner.signerPid,signerSourceSha256:currentSigner.sourceSha256,targetBaseUrl:currentSigner.targetBaseUrl,deviceId:check.deviceId,requestSha256:binding.requestSha256,responseSha256:digest(receipt.response.body),responseId:result.responseId,replySha256:result.replySha256,marker,preflightStatus:204,preflightReady:true,responseStatus:200,completedAt:receipt.receivedAt})};
}
module.exports={probeProxyEvidence};
