'use strict';
// Original product-controller evidence, never an employee p1_chat execution.
// One private intent per admitted request; an interrupted mutation is not retried.
async function probeProductChat(input,authority,stepName,dispatch=false){
 const {check,context:scope}=input,{fs,path,crypto,ipcDir,readPrivate,generation,assertEndpointFresh,assertSocketOwner,ipc}=authority;
 const step=check.steps[stepName],reason='Verify the existing Pipeline feature workflow';
 const base={executionId:step.executionId,toolName:'aglit_chat_http',action:stepName==='recent-chats'?'list':'send_message',employeeId:scope.employeeId,sessionId:scope.sessionId,state:'absent',approvalPending:false,output:'',exitCode:null,resultSuccess:false,matchCount:0,unknownRejected:false,toolReason:reason,rejectionProof:null};
 const digest=value=>crypto.createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const listPath='/chats?'+new URLSearchParams({employeeId:scope.employeeId,deviceId:check.deviceId,limit:'20',includeHidden:'false'});
 const request=stepName==='recent-chats'?{method:'GET',path:listPath}:{method:'POST',path:'/chats/'+encodeURIComponent(scope.sessionId)+'/pending-message',body:{employeeId:scope.employeeId,message:'hello',clientMessageId:step.executionId,completionMode:'finalized'}};
 const binding={kind:'aglit-feature-chat-http-intent-v1',deploymentId:check.deploymentId,releaseId:check.releaseId,releaseReceiptDigest:check.releaseReceiptDigest,deviceId:check.deviceId,sourceCommit:check.sourceCommit,generationId:check.generationId,generationPid:generation.pid,executionId:step.executionId,employeeId:scope.employeeId,taskId:scope.taskId,sessionId:scope.sessionId,planCreatedAt:check.createdAt,attemptedAt:step.attemptedAt,requestSha256:digest(request)};
 const receiptFile=path.join(ipcDir,'feature-chat-http-'+step.executionId+'.json'),intentFile=receiptFile+'.intent';
 const privacy=file=>{
  if(process.platform!=='win32')return;
  const command="$ErrorActionPreference='Stop';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$acl=Get-Acl -LiteralPath $env:AGLIT_CHAT_RECEIPT;if(([Security.Principal.NTAccount]$acl.Owner).Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid){exit 1};foreach($r in $acl.Access){if($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){exit 1}};[Console]::Out.Write('private')";
  if(require('node:child_process').execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{env:{...process.env,AGLIT_CHAT_RECEIPT:file},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true})!=='private')throw Error('Original private chat receipt required');
 };
 const exclusive=(file,value)=>{const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}privacy(file);readPrivate(file,262144);};
 if(dispatch){
  if(step.phase!=='attempted'||!Number.isSafeInteger(step.attemptedAt)||step.attemptedAt<check.createdAt)throw Error('Original chat dispatch intent required');
  assertEndpointFresh();assertSocketOwner();
  // Capability is observed from this authenticated loaded controller, not source.
  const capability=await ipc({method:'GET',path:listPath});
  if(capability?.success!==true||capability.messageAcceptanceVersion!==1)throw Error('Original chat controller receipt unavailable');
  exclusive(intentFile,binding);
  const response=await ipc(request,65000);
  assertEndpointFresh();assertSocketOwner();
  if(!response||typeof response!=='object'||Buffer.byteLength(JSON.stringify(response))>245760)throw Error('Bounded original chat response required');
  exclusive(receiptFile,{binding,request,response,configDigest:digest(authority.configBytes.toString()),endpointStamp:authority.endpointStamp??null,receivedAt:Date.now()});
 }
 if(!fs.existsSync(receiptFile)){
  if(fs.existsSync(intentFile)){privacy(intentFile);if(!same(JSON.parse(readPrivate(intentFile,16384)),binding))throw Error('Original chat intent differs');return {...base,state:'pending'};}
  if(step.phase==='prepared'){
   let capability;try{capability=await ipc({method:'GET',path:listPath});}catch{}
   if(capability?.success!==true||capability.messageAcceptanceVersion!==1)if(!authority.observation.blockedSteps.includes(stepName))authority.observation.blockedSteps.push(stepName);
  }
  return base;
 }
 privacy(receiptFile);privacy(intentFile);assertEndpointFresh();assertSocketOwner();
 const receipt=JSON.parse(readPrivate(receiptFile,262144)),intent=JSON.parse(readPrivate(intentFile,16384));
 if(!same(intent,binding)||!same(receipt.binding,binding)||!same(receipt.request,request)||receipt.configDigest!==digest(authority.configBytes.toString())||receipt.endpointStamp!==(authority.endpointStamp??null)||!Number.isSafeInteger(receipt.receivedAt)||receipt.receivedAt<step.attemptedAt||receipt.receivedAt>Date.now()+5000)throw Error('Original authenticated chat receipt differs');
 const response=receipt.response;
 const wrap=proof=>JSON.stringify({kind:'aglit-feature-chat-http-proof-v1',generationPid:generation.pid,requestId:step.executionId,method:request.method,path:request.path,requestSha256:binding.requestSha256,responseSha256:digest(response),receivedAt:receipt.receivedAt,proof});
 let resultSuccess=false,matchCount=0,proof;
 if(stepName==='recent-chats'){
  const summaries=response?.summaries;
  resultSuccess=response?.success===true&&response.messageAcceptanceVersion===1&&Array.isArray(summaries)&&summaries.length<=20&&summaries.some(item=>item.id===scope.sessionId&&item.employeeId===scope.employeeId);
  matchCount=Array.isArray(summaries)?summaries.length:0;
  proof={kind:'aglit-recent-chat-proof-v1',employeeId:scope.employeeId,sessionId:scope.sessionId,found:resultSuccess,summaryCount:matchCount};
 }else{
  const m=response?.receipt;
  if(response?.success!==true||response.sessionId!==scope.sessionId||m?.requestId!==step.executionId||m.employeeId!==scope.employeeId||m.sessionId!==scope.sessionId||m.action!=='send_message'||m.completionMode!==request.body.completionMode)throw Error('Original product chat acceptance differs');
  const reply=typeof m.finalMessage==='string'?m.finalMessage:'';
  resultSuccess=m.awaitFinalMessage===true&&m.awaitFinalMessageTimedOut===false&&m.awaitFinalMessageBlockedByUnresolvedTodos!==true&&['respond_to_user','assistant_message'].includes(m.finalMessageSource)&&reply.trim().length>0;
  proof={kind:'aglit-hello-proof-v1',employeeId:scope.employeeId,sessionId:scope.sessionId,provider:typeof m.provider==='string'?m.provider:'',finalMessageSource:typeof m.finalMessageSource==='string'?m.finalMessageSource:'',replySha256:digest(reply),replyLength:reply.length,finalized:resultSuccess};
 }
 const output=wrap(proof);
 if(output.length>4096)return {...base,state:'failed',output:'Bounded original product chat proof required'};
 return {...base,state:'completed',matchCount:Math.min(200,matchCount),resultSuccess,output};
}
module.exports={probeProductChat};
