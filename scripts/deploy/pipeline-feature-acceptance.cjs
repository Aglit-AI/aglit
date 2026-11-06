'use strict';
// Serialized into the original registered guest. Never starts a VM/service, retries
// a mutation, changes SDK discovery, chooses another transport, or decides approval.
async function collectFeatureAcceptance(input,openAuthority=require('./pipeline-guest-authority.cjs').openGuestAuthority,probeProxy=require('./pipeline-feature-proxy.cjs').probeProxyEvidence,probeDelegation=require('./pipeline-feature-delegation.cjs').probeDelegationEvidence,probeProduct=require('./pipeline-feature-product-chat.cjs').probeProductChat,probeExtension=require('./pipeline-feature-managed-extension.cjs').probeManagedExtension,inspectExtension=require('../../packages/chrome-extension/managed-unpacked.cjs').inspectManagedExtensionNative){
 const check=input.check,scope=input.context,reason='Verify the existing Pipeline feature workflow';
 const steps=['terminal-open','terminal-view','search-paths','search-content','search-unknown','terminal-close','aide-hello','recent-chats','aide-work','proxy-response','delegation-check'];
 if(!check||check.deviceId!==input.deviceId||check.physicalHost!==input.physicalHost||check.deviceFingerprint!==input.fingerprint||!steps.every(s=>typeof check.steps?.[s]?.executionId==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(check.steps[s].executionId)))throw Error('Feature plan identity mismatch');
 const authority=await openAuthority({expectedGuestIdentity:check,deviceId:input.deviceId,physicalHost:input.physicalHost,fingerprint:input.fingerprint,context:scope,reason,packageSha256:input.packageSha256,requireValidationRejection:true});
 if(!authority.ready)return authority.observation;
 const {observation,finalizeObservation:finalizeAuthority,readPrivate,root,ipcDir,fs,path,crypto,sdk,configBytes,configFile,endpointStamp,generation,assertEndpointFresh,assertSocketOwner,inventory,call,unpack,payload,ipc}=authority;
 const finalizeObservation=async()=>{observation.managedExtension=await probeExtension(input,authority,inspectExtension);return finalizeAuthority();};
 observation.blockedSteps=[];
 // Validate the bounded fixture before opening any diagnostic resource.
 if(typeof scope.searchRoot!=='string'||!path.isAbsolute(scope.searchRoot)||typeof scope.searchFile!=='string'||path.basename(scope.searchFile)!==scope.searchFile||typeof scope.searchPattern!=='string'||!scope.searchPattern||scope.searchPattern.length>200){observation.scopeState='missing';return finalizeObservation();}
 const fixture=path.join(scope.searchRoot,scope.searchFile);
 try{const stat=fs.lstatSync(fixture);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024||fs.realpathSync(fixture)!==fixture){observation.scopeState='missing';return finalizeObservation();}}catch{observation.scopeState='missing';return finalizeObservation();}
 // A validation failure precedes tool admission. Keep its actual authenticated
 // response in a private, exclusive receipt, outside tool-use. Missing receipts
 // after an intent remain uncertain; inspection never resends the request.
 const digest=value=>crypto.createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
 const closed=(value,required,optional=[])=>value&&typeof value==='object'&&!Array.isArray(value)&&required.every(k=>Object.hasOwn(value,k))&&Object.keys(value).every(k=>required.includes(k)||optional.includes(k));
 const negativeRequest=()=>({method:'POST',path:'/agents/'+encodeURIComponent(scope.employeeId)+'/tools/execute',body:payload('p1_file',{action:'search_paths',path:fixture,file_pattern:scope.searchFile,max_results:1,windowId:'aglit-feature-'+check.deploymentId+'-'+check.deviceId,unknown_contract_probe:true},check.steps['search-unknown'].executionId)});
 const proofBinding=()=>({kind:'aglit-feature-preflight-rejection-v1',deploymentId:check.deploymentId,releaseId:check.releaseId,releaseReceiptDigest:check.releaseReceiptDigest,deviceId:check.deviceId,sourceCommit:check.sourceCommit,generationId:check.generationId,generationPid:generation.pid,executionId:check.steps['search-unknown'].executionId,employeeId:scope.employeeId,taskId:scope.taskId,sessionId:scope.sessionId,planCreatedAt:check.createdAt,attemptedAt:check.steps['search-unknown'].attemptedAt,requestDigest:digest(negativeRequest())});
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
  if(require('node:child_process').execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_FEATURE_RECEIPT:file},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true})!=='private')throw Error('Private feature evidence unavailable');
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
 const toolFor=step=>step.startsWith('terminal')?'p1_terminal':step.startsWith('search')?'p1_file':step==='delegation-check'?'p1_employee':'p1_chat';
 const actionFor=step=>({'terminal-open':'open','terminal-view':'view','terminal-close':'close','search-paths':'search_paths','search-content':'search_content','search-unknown':'search_paths','recent-chats':'list','aide-hello':'send_message','aide-work':'send_message','delegation-check':'create'}[step]);
 const workGoal='Create a UTF-8 text artifact containing exactly AGLIT_PIPELINE_WORK_'+check.deploymentId+'_'+check.deviceId+'_'+check.sourceCommit+'. Have a separate subsequent reviewer inspect the actual artifact bytes and independently verify this exact criterion before accepting the work. Use this existing Pipeline QA task; preserve approvals and stop if blocked.';
 function chatArgs(step){return step==='recent-chats'?{action:'list',employee_id:scope.employeeId,limit:20,include_hidden:false}:{action:'send_message',task_id:scope.taskId,message:step==='aide-hello'?'hello':workGoal,client_message_id:check.steps[step].executionId,completion_mode:step==='aide-hello'?'finalized':'queued',focus:false};}
 async function record(step){
  if(step==='proxy-response')return probeProxy(input,authority);
  const executionId=check.steps[step].executionId,toolName=toolFor(step);
  const action=actionFor(step);
  const absent={executionId,toolName,action,employeeId:scope.employeeId,sessionId:scope.sessionId,state:'absent',approvalPending:false,output:'',exitCode:null,resultSuccess:false,matchCount:0,unknownRejected:false,toolReason:reason,rejectionProof:null};
  const candidates=[];
  for(const session of [path.join(root,'sessions',scope.sessionId),path.join(root,'agents',scope.employeeId,'sessions',scope.sessionId)]){
   const dir=path.join(session,'tool-use');if(!fs.existsSync(dir))continue;if(fs.lstatSync(session).isSymbolicLink()||fs.lstatSync(dir).isSymbolicLink())throw Error('Canonical audit directory required');
   const names=fs.readdirSync(dir);if(names.length>20000)throw Error('Audit directory bound exceeded');
   for(const name of names.filter(n=>n.endsWith('_'+executionId+'.json')))candidates.push(path.join(dir,name));
  }
  const proof=step==='search-unknown'?rejectionProof():null;
  if(proof){if(candidates.length)throw Error('Preflight rejection also has an execution record');return {...absent,state:'rejected',unknownRejected:true,rejectionProof:proof};}
  if(!candidates.length)return step==='delegation-check'?probeDelegation(input,authority):['aide-hello','recent-chats','aide-work'].includes(step)?probeProduct(input,authority,step):absent;if(candidates.length!==1)throw Error('Original execution record is ambiguous');
  const raw=JSON.parse(readPrivate(candidates[0],2*1024**2,false)),meta=raw.metadata,args=raw.request?.arguments,response=raw.response;
  // The writer binds the execution through the unique filename in this canonical
  // session directory. Regular start/completion records persist employeeId, request
  // and isExecuting; id/sessionId are optional approval metadata, not required fields.
  if(meta?.employeeId!==scope.employeeId||
     meta.id!==undefined&&meta.id!==executionId||
     meta.sessionId!==undefined&&meta.sessionId!==scope.sessionId||
     raw.request?.toolName!==toolName||args?.action!==action||args.x_aglit_ai_tool_reason!==reason||(!step.startsWith('terminal')&&!step.startsWith('search')&&step!=='delegation-check'&&Object.entries(chatArgs(step)).some(([key,value])=>args[key]!==value)))throw Error('Original audited execution identity differs');
  if(step==='delegation-check'){const pending=['pending','pending_approval','PENDING_APPROVAL'].includes(meta.approvalStatus)||['pending','pending_approval','PENDING_APPROVAL'].includes(response?.status)||raw.content==='PENDING_APPROVAL';const state=pending||meta.isExecuting!==false||!response?'pending':raw.isError===true||response?.isError===true?'failed':'completed';return probeDelegation(input,authority,{args,response,state,pending});}
  const result=unpack(response)??response?._meta,text=(response?.content??[]).filter(c=>c.type==='text').map(c=>c.text).join('\n')+' '+(typeof response?.error==='string'?response.error:'');
  const approvalPending=value=>['pending','pending_approval','PENDING_APPROVAL'].includes(value);
  const pending=approvalPending(meta.approvalStatus)||approvalPending(response?.status)||raw.content==='PENDING_APPROVAL';
  let state=pending||meta.isExecuting!==false||!response?'pending':raw.isError===true||response?.isError===true?'failed':'completed';
  let output=(typeof result?.output==='string'?result.output:typeof result?.stdout==='string'?result.stdout:'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
  const expectedWindow='aglit-feature-'+check.deploymentId+'-'+check.deviceId;
  const processIdle=step==='terminal-view'&&result?.processStatus==='idle'&&result?.isProcessRunning===false;
  const capturedStatus=output.match(/^COMMAND_EXIT_STATUS=([0-9]+)$/m);
  const exitCode=Number.isSafeInteger(result?.exitCode)?result.exitCode:processIdle&&capturedStatus?Number(capturedStatus[1]):null;
  let resultSuccess=state==='completed'&&(step==='terminal-open'?result?.commandSubmitted===true&&result?.windowId===expectedWindow:step==='terminal-view'?processIdle&&result?.windowId===expectedWindow:step==='terminal-close'?response?._meta?.sessionClosed===true&&response?._meta?.windowId===expectedWindow:response?._meta?.executionMode==='codex-native'&&response?._meta?.exitCode===0);
  let matchCount=Number.isSafeInteger(result?.continuation?.returned)?result.continuation.returned:Array.isArray(result?.matches)?result.matches.length:Array.isArray(result?.paths)?result.paths.length:Array.isArray(result?.results)?result.results.length:0;
  if(step==='recent-chats'&&state==='completed'){
   const summaries=result?.summaries;
   const found=result?.success===true&&result?.action==='list'&&Array.isArray(summaries)&&summaries.length<=20&&summaries.some(item=>item.id===scope.sessionId&&item.employeeId===scope.employeeId);
   resultSuccess=found;matchCount=Array.isArray(summaries)?summaries.length:0;
   output=JSON.stringify({kind:'aglit-recent-chat-proof-v1',employeeId:scope.employeeId,sessionId:scope.sessionId,found,summaryCount:matchCount});
  }
  if(step==='aide-hello'&&state==='completed'){
   const m=response?._meta,reply=typeof m?.finalMessage==='string'?m.finalMessage:'';
   resultSuccess=m?.employeeId===scope.employeeId&&m?.sessionId===scope.sessionId&&m?.completionMode==='finalized'&&m?.awaitFinalMessage===true&&m?.awaitFinalMessageTimedOut===false&&m?.awaitFinalMessageBlockedByUnresolvedTodos!==true&&['respond_to_user','assistant_message'].includes(m?.finalMessageSource)&&reply.trim().length>0;
   output=JSON.stringify({kind:'aglit-hello-proof-v1',employeeId:scope.employeeId,sessionId:scope.sessionId,provider:typeof m?.provider==='string'?m.provider:'',finalMessageSource:typeof m?.finalMessageSource==='string'?m.finalMessageSource:'',replySha256:digest(reply),replyLength:reply.length,finalized:resultSuccess});
  }
  if(step==='aide-work'&&['completed','failed'].includes(state)){
   const m=response?._meta;
   if(m?.aideController!==true||m?.employeeId!==scope.employeeId||m?.sessionId!==scope.sessionId||m?.taskId!==scope.taskId||typeof m?.runId!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(m.runId)){state='pending';resultSuccess=false;output='Original Aide controller admission is unconfirmed; preserve its work owner';}
   else{
    // Inspection is a fresh authenticated read of the exact admitted occurrence.
    // A missing original send receipt is never replaced by a latest-run search.
    const freshRun=unpack(await call('p1_task',{action:'get_run',taskId:m.taskId,runId:m.runId},crypto.randomUUID()));
    const e=freshRun?.aideEvidence;
    const run=freshRun?.run,durable=freshRun?.durable_state;
    const terminal=freshRun?.success===true&&run?.id===m.runId&&run?.taskId===m.taskId&&run?.chatSessionId===m.sessionId&&['succeeded','failed','cancelled'].includes(run?.status)&&durable?.status===run.status&&Number.isFinite(Date.parse(run.finishedAt));
    // A blocked verifier can mean a goal amendment during active child work.
    // Neither a completed send nor a semantic failure releases that custody.
    if(e?.state!=='verified'&&!terminal){state='pending';resultSuccess=false;output='Original independently reviewed Aide work is active or uncertain';}
    else if(!e){resultSuccess=false;output='Terminal original Aide run has no accepted independent work proof';}
    else{resultSuccess=e.state==='verified'&&e.reason==='none'&&Array.isArray(e.requests)&&e.requests.some(r=>r.messageId===check.steps['aide-work'].executionId&&r.messageSha256===digest(workGoal)&&Date.parse(r.acceptedAt)>=check.steps['aide-work'].attemptedAt);output=JSON.stringify({kind:'aglit-pipeline-aide-proof-v1',generationPid:generation.pid,requestedGoalSha256:digest(workGoal),evidence:e});if(output.length>4096){resultSuccess=false;output='Bounded original Aide evidence required';}}
   }
  }
  return {...absent,state,approvalPending:pending,output:output.slice(-4096),exitCode,resultSuccess,matchCount:Math.min(200,matchCount),unknownRejected:false,toolReason:args.x_aglit_ai_tool_reason};
 }
 observation.records=await Promise.all(steps.map(record));
 if(input.step){
  if(observation.blockedSteps.includes(input.step))throw Error('Original feature prerequisite unavailable');
  if(!steps.includes(input.step)||check.steps[input.step].phase!=='attempted'||(await record(input.step)).state!=='absent')throw Error('Inspect original feature execution; do not replay');
  const index=steps.indexOf(input.step);if(observation.records.slice(0,index).some(r=>!['completed','failed','rejected'].includes(r.state)||r.approvalPending))throw Error('Earlier original feature execution is unresolved');
  if(input.step==='terminal-close'&&(await record('terminal-open')).state!=='completed')throw Error('Owned diagnostic terminal was not opened');
  const windowId='aglit-feature-'+check.deploymentId+'-'+check.deviceId,marker='AGLIT_PIPELINE_AUDIT_'+check.deploymentId+'_'+check.deviceId;
  let args;
  if(input.step==='terminal-open'){
   const command=process.platform==='win32'?"Write-Output '"+marker+"'; $aglitStatus=$?; if($aglitStatus){Write-Output 'COMMAND_EXIT_STATUS=0'}else{Write-Output 'COMMAND_EXIT_STATUS=1'}":"printf '%s\\n' '"+marker+"'; aglit_status=$?; printf 'COMMAND_EXIT_STATUS=%s\\n' \"$aglit_status\"";
   args={action:'open',windowId,name:'Pipeline feature verification',command};
  }else if(input.step.startsWith('terminal'))args={action:input.step==='terminal-view'?'view':'close',windowId};
  else if(['proxy-response','delegation-check'].includes(input.step))args=null;
  else if(!input.step.startsWith('search'))args=chatArgs(input.step);
  else{
   if(typeof scope.searchRoot!=='string'||!path.isAbsolute(scope.searchRoot)||typeof scope.searchFile!=='string'||path.basename(scope.searchFile)!==scope.searchFile||typeof scope.searchPattern!=='string'||!scope.searchPattern||scope.searchPattern.length>200)throw Error('Explicit bounded original source fixture required');
   const fixture=path.join(scope.searchRoot,scope.searchFile),stat=fs.lstatSync(fixture);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024||fs.realpathSync(fixture)!==fixture)throw Error('Canonical bounded search fixture required');
   args=input.step==='search-content'?{action:'search_content',path:fixture,pattern:scope.searchPattern,glob:scope.searchFile,max_results:1,windowId}:{action:'search_paths',path:fixture,file_pattern:scope.searchFile,max_results:1,windowId,...(input.step==='search-unknown'?{unknown_contract_probe:true}:{})};
  }
  // Recheck the original owner immediately before the one admitted dispatch.
  assertSocketOwner();
  const fresh=await inventory();if(fresh.activeGenerationId!==check.generationId||fresh.deviceId!==check.deviceId||JSON.stringify(JSON.parse(readPrivate(configFile,16384)))!==JSON.stringify(sdk))throw Error('Original SDK owner changed before dispatch');
  if(input.step==='delegation-check')await probeDelegation(input,authority,null,true);
  else if(input.step==='proxy-response')await probeProxy(input,authority,true);
  else if(['aide-hello','recent-chats','aide-work'].includes(input.step))await probeProduct(input,authority,input.step,true);
  else if(input.step==='search-unknown'){
   const binding=proofBinding();if(!Number.isSafeInteger(binding.attemptedAt)||binding.attemptedAt<check.createdAt)throw Error('Persisted attempted feature plan required');
   // O_EXCL prevents a second dispatch even if the original response/receipt is lost.
   writeExclusive(intentPath,binding);
   let response;try{response=await ipc(negativeRequest(),65000,true);}catch{/* No receipt means uncertain, never a fabricated rejection. */}
   if(response?.capabilityBlocked){observation.sdkState='blocked';observation.sdkReason='validation-rejection-unavailable';observation.scopeState='missing';}
   if(response?.validationRejection&&validRejection(response.validationRejection)){
    assertEndpointFresh();assertSocketOwner();
    writeExclusive(receiptPath,{proof:{...binding,receivedAt:Date.now(),response:response.validationRejection},request:negativeRequest(),configDigest:digest(configBytes.toString()),endpointStamp:endpointStamp??null});
   }
  }else try{await call(toolFor(input.step),args,check.steps[input.step].executionId,65000);}catch{/* Outcome is read from that exact persisted execution; never replay. */}
  observation.records=await Promise.all(steps.map(record));observation.checkedAt=Date.now();
 }
 return finalizeObservation();
}
function classifyFeatureFailure(message){
 const reasons={'Original SDK authentication denied':'sdk-auth-denied','Original SDK endpoint unavailable':'sdk-endpoint-unavailable','Original active SDK owner differs':'sdk-endpoint-unavailable','Original SDK transport unavailable':'sdk-configuration-invalid','Original private SDK authority unavailable':'sdk-configuration-invalid','Feature SDK request outcome unconfirmed':'sdk-timeout','Invalid SDK response':'sdk-protocol-invalid','Invalid duplicate SDK handshake':'sdk-protocol-invalid','Bounded SDK response required':'sdk-protocol-invalid','Original serving generation changed':'source-mismatch','Device identity mismatch':'identity-mismatch','Explicit bounded original source fixture required':'scope-unavailable','Canonical bounded search fixture required':'scope-unavailable'};
 return Object.hasOwn(reasons,message)?reasons[message]:'ownership-uncertain';
}
module.exports={collectFeatureAcceptance,classifyFeatureFailure};
