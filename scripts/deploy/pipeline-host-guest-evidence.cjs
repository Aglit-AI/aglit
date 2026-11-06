'use strict';
// Read only, serialized into the original guest; never dispatches acceptance actions.
async function collectHostGuestEvidence(input,openAuthority=require('./pipeline-guest-authority.cjs').openGuestAuthority){
 const check=input.check,steps=Object.keys(check.steps),reason='Verify the existing Pipeline host connection';
 const authority=await openAuthority({expectedGuestIdentity:{deviceId:check.deviceId,physicalHost:check.physicalHost,deviceFingerprint:check.deviceFingerprint,sourceCommit:check.guestSource,generationId:check.guestGenerationId,scope:check.scope},deviceId:input.deviceId,physicalHost:input.physicalHost,fingerprint:input.fingerprint,context:input.context,reason,packageSha256:null,requireValidationRejection:false});
 const o=authority.observation,result={checkedAt:o.checkedAt,deviceId:o.deviceId,sourceCommit:o.sourceCommit,generationId:o.generationId,pid:authority.generation?.pid??0,scopeState:o.scopeState,networkExposure:null,runtimeAccount:require('node:os').userInfo().username,originatingAudit:null,scope:o.employeeId?{employeeId:o.employeeId,taskId:o.taskId,sessionId:o.sessionId}:null,records:[]};
 // Missing canonical task scope blocks reads without dispatching even a diagnostic.
 if(!authority.ready)return result;
 const {fs,path,crypto,readPrivate,root,scope,unpack}=authority;
 const cp=require('node:child_process');
 if(process.platform==='win32'){
  const script="$ErrorActionPreference='Stop';$p=@(Get-NetTCPConnection -State Listen|Where-Object {$_.LocalPort -in @(22,3389) -and $_.LocalAddress -notin @('127.0.0.1','::1')});[pscustomobject]@{sshExposed=[bool](@($p|Where-Object LocalPort -eq 22).Count);remoteDesktopExposed=[bool](@($p|Where-Object LocalPort -eq 3389).Count)}|ConvertTo-Json -Compress";
  const data=JSON.parse(cp.execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true}));if(typeof data.sshExposed!=='boolean'||typeof data.remoteDesktopExposed!=='boolean')throw Error('Guest exposure observation unavailable');result.networkExposure={observedAt:Date.now(),...data};
 }else{
  const text=cp.execFileSync('/usr/sbin/netstat',['-an','-p','tcp'],{encoding:'utf8',timeout:5000,maxBuffer:262144});if(!text.includes('Proto'))throw Error('Guest exposure observation unavailable');const listeners=text.split('\n').map(line=>line.trim().split(/\s+/)).filter(p=>/^tcp[46]?$/.test(p[0])&&p.includes('LISTEN'));const exposed=port=>listeners.some(p=>p[3]?.endsWith('.'+port)&&!p[3].startsWith('127.')&&!p[3].startsWith('::1.'));result.networkExposure={observedAt:Date.now(),sshExposed:exposed(22),remoteDesktopExposed:exposed(5900)};
 }

 function record(step){
  const plan=check.steps[step],executionId=plan.executionId,terminal=step.startsWith('terminal-'),toolName=terminal?'p1_terminal':'p1_codex_computer',action=terminal?step.slice(9):'execute';
  const empty={executionId,toolName,action,state:'absent',approvalPending:false,success:false,codeSha256:null,output:'',exitCode:null,imageAssetUri:null,imageSha256:null,durationMs:null,nativeTarget:null};
  const candidates=[];
  for(const session of [path.join(root,'sessions',scope.sessionId),path.join(root,'agents',scope.employeeId,'sessions',scope.sessionId)]){
   const dir=path.join(session,'tool-use');if(!fs.existsSync(dir))continue;if(fs.realpathSync(dir)!==dir||!fs.lstatSync(dir).isDirectory())throw Error('Canonical audit directory required');
   const names=fs.readdirSync(dir);if(names.length>20000)throw Error('Audit directory bound exceeded');for(const name of names)if(name.endsWith('_'+executionId+'.json'))candidates.push({file:path.join(dir,name),session});
  }
  if(!candidates.length)return empty;if(candidates.length!==1)throw Error('Original execution record is ambiguous');
  const {file,session}=candidates[0],raw=JSON.parse(readPrivate(file,2*1024**2,false)),meta=raw.metadata,args=raw.request?.arguments,response=raw.response;
  if(meta?.employeeId!==scope.employeeId||meta.id!==undefined&&meta.id!==executionId||meta.sessionId!==undefined&&meta.sessionId!==scope.sessionId||raw.request?.toolName!==toolName||args?.action!==action||args.x_aglit_ai_tool_reason!==reason)throw Error('Original audited execution identity differs');
  const codeSha256=terminal?null:crypto.createHash('sha256').update(String(args.code??'')).digest('hex');
  if(codeSha256!==plan.codeSha256)throw Error('Original native code differs from persisted intent');
  const pending=['pending','pending_approval','PENDING_APPROVAL'].includes(meta.approvalStatus)||['pending','pending_approval','PENDING_APPROVAL'].includes(response?.status)||raw.content==='PENDING_APPROVAL';
  const state=pending||meta.isExecuting!==false||!response?'pending':raw.isError===true||response.isError===true?'failed':'completed',value=unpack(response)??response?._meta;
  let output=(typeof value?.output==='string'?value.output:typeof value?.stdout==='string'?value.stdout:'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
  let exitCode=Number.isSafeInteger(value?.exitCode)?value.exitCode:null,imageAssetUri=null,imageSha256=null;
  const windowId='aglit-host-check-'+check.deploymentId+'-'+check.deviceId;
  // Current native registry audits store the original result directly. Retain
  // the historical envelope reader for already-recorded acceptance executions.
  let success=false,nativeTarget=null;const nativeMetadata=response?._meta?.source==='codex_native_control'?response._meta:response?._meta?.metadata,nativeValue=response?.structuredContent??response?._meta?.result?.structuredContent;
  if(terminal){if(args.windowId!==windowId)throw Error('Owned acceptance terminal differs');const idle=action==='view'&&value?.processStatus==='idle'&&value?.isProcessRunning===false,match=output.match(/^COMMAND_EXIT_STATUS=([0-9]+)$/m);if(exitCode===null&&idle&&match)exitCode=Number(match[1]);success=state==='completed'&&(action==='open'?value?.commandSubmitted===true&&value?.windowId===windowId:action==='view'?idle&&value?.windowId===windowId:response?._meta?.sessionClosed===true&&response?._meta?.windowId===windowId);}
  else{
   const m=nativeMetadata;if(state==='completed'&&m?.source==='codex_native_control'&&m.provider==='codex'&&nativeValue?.success===true){
    success=true;if(['appId','windowId','streamId'].every(k=>typeof m[k]==='string'&&m[k].length>0&&m[k].length<=180))nativeTarget={appId:m.appId,windowId:m.windowId,streamId:m.streamId};const uri=m.imageAssetUri??nativeValue.imageAssetUri;
    if(typeof uri==='string'){
     // Resolve only the actual writer's original session asset, never a supplied path.
     const prefix='/session-assets/'+encodeURIComponent(scope.employeeId)+'/'+encodeURIComponent(scope.sessionId)+'/';
     const global='/session-assets/sessions/'+encodeURIComponent(scope.sessionId)+'/';
     const relative=uri.startsWith(prefix)?decodeURIComponent(uri.slice(prefix.length)):uri.startsWith(global)&&session===path.join(root,'sessions',scope.sessionId)?decodeURIComponent(uri.slice(global.length)):null;
     if(relative&&/^native-control\/(app|browser)\/[A-Za-z0-9._-]+\/[a-f0-9]{64}\.(png|jpg)$/.test(relative)){
      const image=path.join(session,relative);if(!image.startsWith(session+path.sep))throw Error('Native image scope differs');const bytes=readPrivate(image,16*1024**2,false);imageAssetUri=uri;imageSha256=crypto.createHash('sha256').update(bytes).digest('hex');
     }
    }
   }
  }
  const measured=nativeMetadata?.nativeDurationMs,roundTrip=response?._meta?.nativeRoundTripMs;const duration=typeof measured==='number'&&Number.isFinite(measured)&&measured>=0?measured:typeof roundTrip==='number'&&Number.isFinite(roundTrip)&&roundTrip>=0?roundTrip:null;return {...empty,state,approvalPending:pending,success,codeSha256,output:output.slice(-4096),exitCode,imageAssetUri,imageSha256,durationMs:duration!==null?Math.round(duration):null,nativeTarget};
 }
 if(check.promptAuthorization){
  const executionId=check.promptAuthorization.originatingExecutionId,candidates=[];
  if(!/^[A-Za-z0-9._-]{1,128}$/.test(executionId))throw Error('Original prompt operation required');
  for(const session of [path.join(root,'sessions',scope.sessionId),path.join(root,'agents',scope.employeeId,'sessions',scope.sessionId)]){const dir=path.join(session,'tool-use');if(!fs.existsSync(dir))continue;if(fs.realpathSync(dir)!==dir)throw Error('Canonical audit directory required');const names=fs.readdirSync(dir);if(names.length>20000)throw Error('Audit directory bound exceeded');for(const name of names)if(name.endsWith('_'+executionId+'.json'))candidates.push(path.join(dir,name));}
  if(candidates.length===1){const raw=JSON.parse(readPrivate(candidates[0],2*1024**2,false)),meta=raw.metadata,args=raw.request?.arguments;if(meta?.employeeId!==scope.employeeId||meta.id!==undefined&&meta.id!==executionId||meta.sessionId!==undefined&&meta.sessionId!==scope.sessionId||typeof meta.isExecuting!=='boolean'||typeof raw.request?.toolName!=='string'||raw.request.toolName.length>128||typeof args?.action!=='string'||args.action.length>128)throw Error('Original prompt operation scope differs');result.originatingAudit={executionId,toolName:raw.request.toolName,action:args.action,isExecuting:meta.isExecuting,approvalPending:['pending','pending_approval','PENDING_APPROVAL'].includes(meta.approvalStatus)||['pending','pending_approval','PENDING_APPROVAL'].includes(raw.response?.status)||raw.content==='PENDING_APPROVAL',state:meta.isExecuting!==false||!raw.response?'pending':raw.isError===true||raw.response.isError===true?'failed':'completed',success:meta.isExecuting===false&&Boolean(raw.response)&&raw.isError!==true&&raw.response.isError!==true,requestDigest:crypto.createHash('sha256').update(JSON.stringify(raw.request)).digest('hex')};}
  else if(candidates.length>1)throw Error('Original prompt operation is ambiguous');
 }
 result.records=steps.map(record);const final=await authority.finalizeObservation();result.checkedAt=final.checkedAt;return result;
}
module.exports={collectHostGuestEvidence};
