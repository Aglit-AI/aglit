'use strict';
// Normal signed employee operations only. One native intent prevents create
// replay; exact original run reads never select a latest run or resume work.
async function probeDelegationEvidence(input,authority,audit=null,dispatch=false){
 const {check,context:scope}=input,{fs,path,crypto,ipcDir,readPrivate,call,unpack,generation,assertEndpointFresh,assertSocketOwner,configBytes,endpointStamp}=authority;
 const step=check.steps['delegation-check'],reason='Verify the existing Pipeline feature workflow';
 const base={executionId:step.executionId,toolName:'p1_employee',action:'create',employeeId:scope.employeeId,sessionId:scope.sessionId,state:audit?.state??'absent',approvalPending:audit?.pending??false,output:'',exitCode:null,resultSuccess:false,matchCount:0,unknownRejected:false,toolReason:reason,rejectionProof:null};
 const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
 const canonical=value=>{const sort=v=>Array.isArray(v)?v.map(sort):v!==null&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort(v[k])])):v;return JSON.stringify(sort(JSON.parse(JSON.stringify(value))));};
 const digest=value=>sha(canonical(value));
 const marker='AGLIT_PIPELINE_DELEGATION_'+check.deploymentId+'_'+check.deviceId;
 const goal='Use an audited native terminal to print exactly '+marker+'. Print COMMAND_EXIT_STATUS=0 only after the command succeeds, then view the completed terminal output. Complete this original QA task and reply with that exact marker. Preserve approvals and stop if blocked.';
 const terminalProof=summary=>{try{const v=JSON.parse(summary),output=typeof v.output==='string'?v.output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,''):'';return typeof v.sessionId==='string'&&typeof v.windowId==='string'&&v.processStatus==='idle'&&v.isProcessRunning===false&&output.split('\n').includes(marker)&&output.split('\n').includes('COMMAND_EXIT_STATUS=0');}catch{return false;}};
 const noPeerTarget='pipeline-unassigned-'+check.deploymentId;
 const binding={kind:'aglit-feature-delegation-intent-v1',deploymentId:check.deploymentId,releaseId:check.releaseId,releaseReceiptDigest:check.releaseReceiptDigest,deviceId:check.deviceId,sourceCommit:check.sourceCommit,generationId:check.generationId,generationPid:generation.pid,packageSha256:input.packageSha256,executionId:step.executionId,employeeId:scope.employeeId,taskId:scope.taskId,sessionId:scope.sessionId,attemptedAt:step.attemptedAt,configSha256:sha(configBytes),endpointStamp:endpointStamp??null};
 const intentFile=path.join(ipcDir,'feature-delegation-'+step.executionId+'.json.intent');
 const blocked=()=>{if(!authority.observation.blockedSteps.includes('delegation-check'))authority.observation.blockedSteps.push('delegation-check');return base;};
 const capabilityDigest=c=>{const {observedAt,capabilitySha256,...body}=c;return digest(body);};
 async function capability(){
  const response=unpack(await call('p1_employee',{action:'list',include_capacity:false},crypto.randomUUID()));const c=response?.delegationCapability;
  if(response?.success!==true||response.action!=='list'||!c||!['available','no-peer'].includes(c.state)||c.kind!=='aglit-employee-delegation-capability-v1'||c.employeeId!==scope.employeeId||c.sessionId!==scope.sessionId||c.source?.deviceId!==check.deviceId||c.source.publicKeyFingerprint!==check.deviceFingerprint||c.generationId!==check.generationId||c.generationPid!==generation.pid||!Number.isSafeInteger(c.observedAt)||Math.abs(Date.now()-c.observedAt)>120000||!Array.isArray(c.eligiblePeers)||c.eligiblePeers.length>999||c.rosterCount!==c.eligiblePeers.length+1||capabilityDigest(c)!==c.capabilitySha256)throw Error('Canonical enrolled delegation capability unavailable');
  const members=[c.source,...c.eligiblePeers].sort((a,b)=>a.employeeId<b.employeeId?-1:a.employeeId>b.employeeId?1:0);
  if(digest(members)!==c.rosterSha256||new Set(members.map(m=>m.employeeId)).size!==members.length||new Set(members.map(m=>m.deviceId)).size!==members.length||new Set(members.map(m=>m.publicKeyFingerprint)).size!==members.length||members.some(m=>typeof m.employeeId!=='string'||typeof m.employeeId!=='string'||!/^[a-f0-9]{16}$/.test(m.deviceId)||!/^[a-f0-9]{64}$/.test(m.publicKeyFingerprint))||c.state==='no-peer'&&(c.reason!=='no-enrolled-same-team-peer'||c.eligiblePeers.length!==0)||c.state==='available'&&(c.reason!=='none'||!c.eligiblePeers.length))throw Error('Original enrolled squad differs');
  return c;
 }
 const privacy=file=>{if(process.platform!=='win32')return;const command="$ErrorActionPreference='Stop';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$acl=Get-Acl -LiteralPath $env:AGLIT_FEATURE_DELEGATION_RECEIPT;if(([Security.Principal.NTAccount]$acl.Owner).Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid){exit 1};foreach($r in $acl.Access){if($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){exit 1}};[Console]::Out.Write('private')";if(require('node:child_process').execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true,env:{...process.env,AGLIT_FEATURE_DELEGATION_RECEIPT:file}})!=='private')throw Error('Original private delegation intent required');};
 const write=value=>{const fd=fs.openSync(intentFile,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}privacy(intentFile);};
 const employeeResult=response=>{const value=unpack(response);return value?.employeeTask?.result??value;};
 if(dispatch){
  if(step.phase!=='attempted'||step.attemptedAt<check.createdAt)throw Error('Original delegation intent required');
  assertEndpointFresh();assertSocketOwner();const c=await capability();
  const target=c.state==='no-peer'?null:scope.delegationEmployeeId?c.eligiblePeers.find(peer=>peer.employeeId===scope.delegationEmployeeId):c.eligiblePeers[0];
  if(c.state==='available'&&!target)throw Error('Configured enrolled peer unavailable');
  const args={action:'create',employee_id:target?.employeeId??noPeerTarget,name:'Verify signed peer delegation',description:goal,parentTaskId:scope.taskId,x_aglit_ai_tool_reason:reason,x_aglit_ai_risk_score:0};
  write({binding,capability:c,target,arguments:args,requestSha256:digest({toolName:'p1_employee',arguments:args})});
  try{await call('p1_employee',args,step.executionId,65000);}catch{/* Read this exact original audit; never resend create. */}
 }
 if(!audit){
  if(step.phase==='prepared')try{const c=await capability();if(c.state==='available'&&scope.delegationEmployeeId&&!c.eligiblePeers.some(peer=>peer.employeeId===scope.delegationEmployeeId))return blocked();}catch{return blocked();}
  return base;
 }
 if(audit.pending||audit.state==='pending')return {...base,state:'pending'};
 if(!fs.existsSync(intentFile))return {...base,state:'pending',output:'Original delegation intent is unconfirmed; preserve its work owner'};
 privacy(intentFile);const intent=JSON.parse(readPrivate(intentFile,524288));
 if(canonical(intent.binding)!==canonical(binding)||canonical(intent.arguments)!==canonical(audit.args)||intent.requestSha256!==digest({toolName:'p1_employee',arguments:audit.args})||intent.capability?.capabilitySha256!==capabilityDigest(intent.capability))throw Error('Original native delegation intent differs');
 const current=await capability();
 if(current.capabilitySha256!==intent.capability.capabilitySha256)throw Error('Original enrolled delegation squad changed');
 const outcome=employeeResult(audit.response),denial=outcome?.delegationDenial;
 if(!intent.target){
  const valid=audit.state==='failed'&&audit.response?.isError===true&&outcome?.success===false&&outcome.action==='error'&&denial?.kind==='aglit-employee-delegation-denial-v1'&&denial.reason==='no-enrolled-same-team-peer'&&denial.executionId===step.executionId&&denial.employeeId===scope.employeeId&&denial.sessionId===scope.sessionId&&denial.targetEmployeeId===noPeerTarget&&denial.requestSha256===intent.requestSha256&&denial.admission==='no-task-or-run-admitted'&&denial.observedAt>=step.attemptedAt&&denial.capability?.capabilitySha256===current.capabilitySha256&&capabilityDigest(denial.capability)===current.capabilitySha256;
  return {...base,state:valid?'failed':'pending',output:valid?JSON.stringify({kind:'aglit-feature-delegation-proof-v1',mode:'no-peer-denial',generationPid:generation.pid,capability:current,requestSha256:intent.requestSha256,denial}):'Original no-peer admission outcome is unconfirmed; preserve custody'};
 }
 const reference=audit.response?._meta?.employeeTask,d=reference?.delegation,target=intent.target;
 if(!d||d.sourceDeviceId!==check.deviceId||d.targetDeviceId!==target.deviceId||d.employeeId!==target.employeeId||d.employeeId!==target.employeeId||d.originSessionId!==scope.sessionId||d.requestId!==sha(step.executionId)||typeof d.employeeTaskId!=='string'||outcome?.taskId!==d.employeeTaskId||typeof outcome?.runId!=='string')return {...base,state:'pending',output:'Original signed task/run admission is unconfirmed; preserve custody'};
 const runId=outcome.runId,createdSession=typeof outcome.sessionId==='string'?outcome.sessionId:null;
 const get=employeeResult(await call('p1_employee',{action:'get',employee_id:target.employeeId,taskId:d.employeeTaskId},crypto.randomUUID())),detail=employeeResult(await call('p1_employee',{action:'get_run',employee_id:target.employeeId,taskId:d.employeeTaskId,runId},crypto.randomUUID()));
 const task=get?.task,run=detail?.run,activity=detail?.activity;
 if(detail?.success!==true||run?.id!==runId||run?.taskId!==d.employeeTaskId||typeof run.chatSessionId!=='string'||createdSession&&createdSession!==run.chatSessionId)return {...base,state:'pending',output:'Exact original signed peer occurrence is unavailable; preserve custody'};
 if(!['succeeded','failed','cancelled'].includes(run.status)||detail.durable_state?.status!==run.status||!Number.isFinite(Date.parse(run.finishedAt))||activity?.provider_owner_present!==false)return {...base,state:'pending',output:'Original signed peer work is active or uncertain'};
 const reply=activity?.messages?.find(message=>message.role==='assistant'&&typeof message.text==='string'&&message.text.includes(marker)&&Date.parse(message.timestamp)>=Date.parse(run.startedAt));
 const tools=Array.isArray(activity?.tools)?activity.tools.filter(tool=>tool.tool_name==='p1_terminal'&&tool.is_error===false&&typeof tool.summary==='string'&&terminalProof(tool.summary)&&Date.parse(tool.timestamp)>=Date.parse(run.startedAt)&&Date.parse(tool.timestamp)<=Date.parse(run.finishedAt)):[];
 const success=audit.state==='completed'&&get?.success===true&&task?.id===d.employeeTaskId&&task.description===goal&&detail.employeeId===target.employeeId&&run.status==='succeeded'&&activity.status==='available'&&!activity.blocker&&reply&&tools.length>0&&Date.parse(run.startedAt)>=step.attemptedAt;
 const proof={kind:'aglit-feature-delegation-proof-v1',mode:'signed-peer',generationPid:generation.pid,capability:current,requestSha256:intent.requestSha256,target,delegation:{sourceDeviceId:d.sourceDeviceId,targetDeviceId:d.targetDeviceId,employeeId:d.employeeId,originSessionId:d.originSessionId,employeeTaskId:d.employeeTaskId,requestId:d.requestId},run:{id:runId,taskId:run.taskId,sessionId:run.chatSessionId,startedAt:run.startedAt,finishedAt:run.finishedAt,status:run.status,durableStatus:detail.durable_state.status,providerOwnerPresent:activity.provider_owner_present,activityState:activity.status,goalSha256:sha(goal),replySha256:reply?sha(reply.text):null,replyText:reply?.text??'',replyAt:reply?.timestamp??null,tools:tools.slice(0,1).map(tool=>({executionId:tool.execution_id,toolName:tool.tool_name,isError:tool.is_error,observedAt:tool.timestamp,summary:tool.summary,summarySha256:sha(tool.summary)}))}};
 const output=JSON.stringify(proof);return {...base,state:audit.state,resultSuccess:!!success&&output.length<=4096,output:output.length<=4096?output:'Bounded original signed peer proof required'};
}
module.exports={probeDelegationEvidence};
