import type { components } from '@aglit-ai/types/generated/public-api-types';
import { strictObject, idPattern, type PipelineJob } from './pipeline-contract';
import { pipelineTargets } from './pipeline-targets';
import {delegationGate} from './pipeline-feature-delegation-evidence';
import { featureProductGate } from './pipeline-feature-product-evidence';
import registry from '../../../pipeline-app/data/managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';

export const featureNames = ['identity','sdk','audited-terminal','file-search','native-control','delegation','aide-hello','aide-work','proxy','browser-thumbnails','terminal-lifecycle','recent-chats','chat-ui','managed-extension'] as const;
export const featureSteps = ['terminal-open','terminal-view','search-paths','search-content','search-unknown','terminal-close','aide-hello','recent-chats','aide-work','proxy-response','delegation-check'] as const;
type PublicAcceptance = components['schemas']['PipelineFeatureAcceptance'];
export type Acceptance = PublicAcceptance & { lease: string|null; leaseExpiresAt: number };
type Gate = Acceptance['gates'][typeof featureNames[number]];
export type FeatureRecord = components['schemas']['PipelineFeatureObservation']['records'][number];
export type FeatureObservation = {
  checkedAt:number; deviceId:string; physicalHost:string; sourceCommit:string; generationId:string;
  deviceFingerprint:string; packageSha256:string|null;
  sdkState:'ready'|'blocked'|'unknown'; sdkReason:string;
  scopeState:'ready'|'missing'|'paused'; employeeId:string|null; taskId:string|null; sessionId:string|null;
  records:FeatureRecord[];blockedSteps?:('proxy-response'|'delegation-check'|'aide-hello'|'recent-chats'|'aide-work')[];
  managedExtension?:components['schemas']['PipelineFeatureObservation']['managedExtension'];
};
function gate(state:Gate['state']='pending',reason:Gate['reason']='not-run',checkedAt=0,executionIds:string[]=[],output='',exitCode:number|null=null):Gate {
  return {state,reason,checkedAt,executionIds,output,exitCode};
}
export function createAcceptance(job:PipelineJob,deviceId:string,release:PipelineJob,now=Date.now()):Acceptance {
  const target=pipelineTargets().flatMap(t=>t.devices).find(d=>d.deviceId===deviceId);
  const result=job.results?.[deviceId];
  const device=normalizeManagedDeviceRegistry(registry).find(d=>d.deviceId===deviceId&&d.rolloutEnabled);
  if(!['canary','promote'].includes(job.action)||job.state!=='succeeded'||job.deploymentTarget==='host-controller'||!job.deviceIds.includes(deviceId)||!target?.host||!device?.deviceIdentity?.publicKeyFingerprint||!job.sha||!job.releaseId||release.id!==job.releaseId||release.sha!==job.sha||release.state!=='succeeded'||!release.build?.receiptDigest||!result?.activeGenerationId||!result.generations.some(g=>g.id===result.activeGenerationId&&g.live&&g.gitCommit===job.sha))throw Error('Successful original-device deployment required');
  if(release.buildMode==='managed-runtime'&&(!release.baselineReleaseId||!release.baselineSource||!release.baselineBuildMode||!release.baselineReceiptDigest))throw Error('Original signed native runtime baseline required');
  const gates=Object.fromEntries(featureNames.map(name=>[name,gate()] )) as Acceptance['gates'];
  gates['native-control']=gate('pending','visual-review-required');
  gates.delegation=gate('pending','feature-check-required');
  gates['aide-work']=gate('pending','independent-review-required');
  gates.proxy=gate('pending','configured-proxy-required');
  return {kind:'aglit-pipeline-feature-acceptance-v1',revision:0,deploymentId:job.id,releaseId:release.id,deviceId,physicalHost:target.host,sourceCommit:job.sha,releaseReceiptDigest:release.build.receiptDigest,generationId:result.activeGenerationId,createdAt:now,updatedAt:now,deviceFingerprint:device!.deviceIdentity!.publicKeyFingerprint!,packageSha256:null,scope:null,buildMode:release.buildMode==='managed-shell'?'managed-shell':'native',ownershipHeld:false,workerActive:false,requested:false,lease:null,leaseExpiresAt:0,
    ...(release.buildMode==='managed-runtime'?{buildMode:'managed-runtime' as const,runtimeBaseline:{releaseId:release.baselineReleaseId!,source:release.baselineSource!,buildMode:release.baselineBuildMode!,receiptDigest:release.baselineReceiptDigest!}}:{}),
    steps:Object.fromEntries(featureSteps.map(step=>[step,{executionId:crypto.randomUUID(),phase:'prepared',attemptedAt:0}])) as Acceptance['steps'],gates};
}
export function acceptanceProjection(value:Acceptance):PublicAcceptance {
  const {lease,leaseExpiresAt,...result}=value;
  return {...result,gates:{...result.gates,'managed-extension':result.gates['managed-extension']??gate()}};
}
export function parseVerifyFeatures(value:unknown):{action:'verify-features';requestId:string;deploymentId:string;deviceId:string;expectedRevision:number} {
  strictObject(value,['action','requestId','deploymentId','deviceId','expectedRevision']);
  if(Object.keys(value).length!==5||value.action!=='verify-features'||typeof value.requestId!=='string'||!idPattern.test(value.requestId)||typeof value.deploymentId!=='string'||!idPattern.test(value.deploymentId)||typeof value.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(value.deviceId)||!Number.isSafeInteger(value.expectedRevision)||Number(value.expectedRevision)<0)throw Error('Closed feature verification request required');
  return value as ReturnType<typeof parseVerifyFeatures>;
}
export function parseFeatureObservation(value:unknown):FeatureObservation {
  strictObject(value,['checkedAt','deviceId','physicalHost','sourceCommit','generationId','deviceFingerprint','packageSha256','sdkState','sdkReason','scopeState','employeeId','taskId','sessionId','records','blockedSteps','managedExtension']);
  if(![14,15,16].includes(Object.keys(value).length)||!Number.isSafeInteger(value.checkedAt)||Math.abs(Date.now()-Number(value.checkedAt))>120000||typeof value.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(value.deviceId)||typeof value.physicalHost!=='string'||!/^[a-z0-9-]+\.tailnet\.ts\.net$/.test(value.physicalHost)||typeof value.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(value.sourceCommit)||typeof value.generationId!=='string'||!idPattern.test(value.generationId)||typeof value.deviceFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(value.deviceFingerprint)||value.packageSha256!==null&&(typeof value.packageSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.packageSha256))||!['ready','blocked','unknown'].includes(String(value.sdkState))||typeof value.sdkReason!=='string'||value.sdkReason.length>100||!['ready','missing','paused'].includes(String(value.scopeState))||['employeeId','taskId','sessionId'].some(k=>value[k]!==null&&(typeof value[k]!=='string'||!idPattern.test(value[k] as string)))||!Array.isArray(value.records)||value.records.length>featureSteps.length)throw Error('Bounded original-guest feature observation required');
  if(value.managedExtension!==undefined)validateManagedExtension(value.managedExtension,value as FeatureObservation);
  if(value.blockedSteps!==undefined&&(!Array.isArray(value.blockedSteps)||value.blockedSteps.length>5||new Set(value.blockedSteps).size!==value.blockedSteps.length||value.blockedSteps.some(v=>!['proxy-response','delegation-check','aide-hello','recent-chats','aide-work'].includes(String(v)))))throw Error('Closed native prerequisites required');
  if(value.scopeState==='ready'&&['employeeId','taskId','sessionId'].some(k=>!value[k]))throw Error('Canonical original task/chat binding required');
  for(const r of value.records){
    strictObject(r,['executionId','toolName','action','employeeId','sessionId','state','approvalPending','output','exitCode','resultSuccess','matchCount','unknownRejected','toolReason','rejectionProof']);
    if(Object.keys(r).length!==14||typeof r.executionId!=='string'||!idPattern.test(r.executionId)||['toolName','action','employeeId','sessionId'].some(k=>typeof r[k]!=='string'||!idPattern.test(r[k] as string))||!['absent','pending','completed','failed','rejected'].includes(String(r.state))||['approvalPending','resultSuccess','unknownRejected'].some(k=>typeof r[k]!=='boolean')||typeof r.output!=='string'||r.output.length>4096||r.exitCode!==null&&!Number.isSafeInteger(r.exitCode)||!Number.isSafeInteger(r.matchCount)||Number(r.matchCount)<0||Number(r.matchCount)>200||typeof r.toolReason!=='string'||r.toolReason.length>200)throw Error('Closed audited execution observation required');
    if((r.state==='rejected')!==(r.rejectionProof!==null)||r.unknownRejected!==(r.state==='rejected'))throw Error('Preflight rejection must be separate from executed audits');
    if(r.rejectionProof!==null&&(typeof r.rejectionProof!=='object'||JSON.stringify(r.rejectionProof).length>65536))throw Error('Bounded actual preflight response required');
  }
  if(new Set(value.records.map(r=>r.executionId)).size!==value.records.length)throw Error('Duplicate audited execution');
  return value as FeatureObservation;
}
function validateManagedExtension(raw:unknown,o:FeatureObservation):void {
  strictObject(raw,['state','reason','expectedTree','receipt']);
  if(Object.keys(raw).length!==4||!['connected','blocked'].includes(String(raw.state))||
      !['none','permission-unavailable','native-observation-unavailable'].includes(String(raw.reason))||
      typeof raw.expectedTree!=='string'||!/^[0-9a-f]{40}$/.test(raw.expectedTree))throw Error('Closed native extension observation required');
  if(raw.receipt===null){if(raw.state!=='blocked'||raw.reason!=='native-observation-unavailable')throw Error('Native extension receipt absent');return;}
  const e=raw.receipt;strictObject(e,['kind','checkedAt','deviceId','generationId','sourceCommit','runtimePid','runtimeBirthDigest','package','live','profileAuthority','receiptSha256']);
  const digest=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
  if(Object.keys(e).length!==11||e.kind!=='aglit-managed-extension-native-observation-v1'||e.profileAuthority!=='unproven'||
      e.deviceId!==o.deviceId||e.generationId!==o.generationId||e.sourceCommit!==o.sourceCommit||
      !Number.isSafeInteger(e.runtimePid)||Number(e.runtimePid)<1||!digest(e.runtimeBirthDigest)||!digest(e.receiptSha256)||
      !Number.isSafeInteger(e.checkedAt)||Number(e.checkedAt)>o.checkedAt+5000||o.checkedAt-Number(e.checkedAt)>90000)throw Error('Original generation extension receipt required');
  const p=e.package;strictObject(p,['packagedSourceCommit','extensionTreeOid','version','packagingReceiptSha256','managedSourceSha256','extensionId']);
  if(Object.keys(p).length!==6||typeof p.packagedSourceCommit!=='string'||!/^[0-9a-f]{40}$/.test(p.packagedSourceCommit)||
      p.extensionTreeOid!==raw.expectedTree||typeof p.version!=='string'||!/^\d+(\.\d+){3}$/.test(p.version)||
      !digest(p.packagingReceiptSha256)||!digest(p.managedSourceSha256)||typeof p.extensionId!=='string'||!/^[a-p]{32}$/.test(p.extensionId))throw Error('Actual desired extension package required');
  const live=e.live;strictObject(live,['checkedAt','socketId','nonce','extensionId','extensionVersion','fileAccess','userScriptsAvailable']);
  if(Object.keys(live).length!==7||!Number.isSafeInteger(live.checkedAt)||Number(live.checkedAt)>Number(e.checkedAt)||Number(e.checkedAt)-Number(live.checkedAt)>10000||
      ['socketId','nonce'].some(k=>typeof live[k]!=='string'||!/^[0-9a-f-]{36}$/.test(live[k] as string))||
      live.extensionId!==p.extensionId||live.extensionVersion!==p.version||typeof live.fileAccess!=='boolean'||typeof live.userScriptsAvailable!=='boolean'||
      (raw.state==='connected')!==(live.fileAccess&&live.userScriptsAvailable)||
      raw.reason!==(raw.state==='connected'?'none':'permission-unavailable'))throw Error('Fresh authenticated native extension metadata required');
}
function validatePreflightProof(proof:NonNullable<FeatureRecord['rejectionProof']>,current:Acceptance,o:FeatureObservation):void {
  strictObject(proof,['kind','deploymentId','releaseId','releaseReceiptDigest','deviceId','sourceCommit','generationId','generationPid','executionId','employeeId','taskId','sessionId','planCreatedAt','attemptedAt','requestDigest','receivedAt','response']);
  const expected={kind:'aglit-feature-preflight-rejection-v1',deploymentId:current.deploymentId,releaseId:current.releaseId,releaseReceiptDigest:current.releaseReceiptDigest,deviceId:current.deviceId,sourceCommit:current.sourceCommit,generationId:current.generationId,executionId:current.steps['search-unknown'].executionId,employeeId:o.employeeId,taskId:o.taskId,sessionId:o.sessionId,planCreatedAt:current.createdAt,attemptedAt:current.steps['search-unknown'].attemptedAt};
  if(Object.keys(proof).length!==17||Object.entries(expected).some(([k,v])=>(proof as Record<string,unknown>)[k]!==v)||!Number.isSafeInteger(proof.generationPid)||proof.generationPid<1||typeof proof.requestDigest!=='string'||!/^[a-f0-9]{64}$/.test(proof.requestDigest)||!Number.isSafeInteger(proof.receivedAt)||proof.attemptedAt<current.createdAt||proof.receivedAt<proof.attemptedAt||proof.receivedAt>o.checkedAt+5000)throw Error('Preflight response differs from original feature plan');
  const response=proof.response;strictObject(response,['statusCode','body']);
  if(Object.keys(response).length!==2||!Number.isInteger(response.statusCode)||response.statusCode<400||response.statusCode>499)throw Error('Actual SDK validation response required');
  const body=response.body;strictObject(body,['jsonrpc','id','error']);
  const e=body.error;strictObject(e,['code','message','data']);
  const d=e.data;strictObject(d,['action','issues','unknownFields','schemaLookup','requiredFields','allowedFields']);
  if(Object.keys(body).length!==3||body.jsonrpc!=='2.0'||body.id!==proof.executionId||Object.keys(e).length!==3||e.code!==-32602||typeof e.message!=='string'||e.message.length>4096||d.action!=='search_paths'||!Array.isArray(d.unknownFields)||d.unknownFields.length!==1||d.unknownFields[0]!=='unknown_contract_probe'||!Array.isArray(d.issues)||d.issues.length!==1)throw Error('Exact unknown-input validation rejection required');
  const issue=d.issues[0];strictObject(issue,['path','code','message']);
  if(Object.keys(issue).length!==3||issue.path!=='unknown_contract_probe'||issue.code!=='unknown_field'||issue.message!=='is not allowed'||['requiredFields','allowedFields'].some(k=>{const v=d[k as 'requiredFields'|'allowedFields'];return v!==undefined&&(!Array.isArray(v)||v.length>200||v.some(x=>typeof x!=='string'||x.length>4096));}))throw Error('Unknown input issue differs');
  const lookup=d.schemaLookup;strictObject(lookup,['tool','arguments']);const args=lookup.arguments;strictObject(args,['action','tool_name','tool_action','x_aglit_ai_tool_reason','x_aglit_ai_risk_score']);
  if(Object.keys(lookup).length!==2||Object.keys(args).length!==5||lookup.tool!=='p1_system'||args.action!=='view_action_input_schema'||args.tool_name!=='p1_file'||args.tool_action!=='search_paths'||args.x_aglit_ai_tool_reason!=='Checking tool inputs'||args.x_aglit_ai_risk_score!==0)throw Error('Validation schema identity differs');
}
export function applyFeatureObservation(current:Acceptance,raw:unknown,now=Date.now(),workGoalSha256:string|null=null,delegationVerified=false):Acceptance {
  const o=parseFeatureObservation(raw),next=structuredClone(current);
  if(o.deviceFingerprint!==current.deviceFingerprint||current.packageSha256!==null&&o.packageSha256!==current.packageSha256||o.deviceId!==current.deviceId||o.physicalHost!==current.physicalHost||o.sourceCommit!==current.sourceCommit||o.generationId!==current.generationId||o.checkedAt<current.createdAt)throw Error('Feature evidence is from another deployed identity/source');
  if(!o.packageSha256)throw Error('Exact admitted original release package binding required');
  next.packageSha256=o.packageSha256;
  if(current.scope&&(o.employeeId!==current.scope.employeeId||o.taskId!==current.scope.taskId||o.sessionId!==current.scope.sessionId))throw Error('Original canonical acceptance task/chat changed');
  if(o.scopeState==='ready')next.scope={employeeId:o.employeeId!,taskId:o.taskId!,sessionId:o.sessionId!};
  next.gates.identity=gate('verified','none',o.checkedAt);
  next.gates.sdk=gate(o.sdkState==='ready'?'verified':'blocked',o.sdkState==='ready'?'none':'sdk-unavailable',o.checkedAt);
  next.managedExtension=o.managedExtension;
  next.gates['managed-extension']=gate(o.managedExtension?.state==='connected'?'verified':'blocked',o.managedExtension?.state==='connected'?'none':'record-missing',o.checkedAt,[],o.managedExtension?.state==='connected'?'Current packaged extension version and live file/userScripts permissions verified; OS profile identity unproven':'Native managed extension observation required');
  const scopeReason=o.scopeState==='paused'?'scope-paused':'scope-unavailable';
  for(const name of ['audited-terminal','file-search','terminal-lifecycle'] as const)next.gates[name]=gate('blocked',scopeReason,o.checkedAt);
  if(o.scopeState==='ready'){
    const records=new Map(o.records.map(r=>[r.executionId,r]));
    for(const r of o.records){
      const step=featureSteps.find(s=>current.steps[s].executionId===r.executionId);
      const toolNames=step&&['aide-hello','recent-chats','aide-work'].includes(step)?['p1_chat','aglit_chat_http']:[step?.startsWith('terminal')?'p1_terminal':step?.startsWith('search')?'p1_file':step==='proxy-response'?'aglit_signed_model_proxy':step==='delegation-check'?'p1_employee':'p1_chat'];
      if(!step||r.employeeId!==o.employeeId||r.sessionId!==o.sessionId||!toolNames.includes(r.toolName)||r.action!==({'terminal-open':'open','terminal-view':'view','terminal-close':'close','search-paths':'search_paths','search-content':'search_content','search-unknown':'search_paths','recent-chats':'list','aide-hello':'send_message','aide-work':'send_message','proxy-response':'responses','delegation-check':'create'}[step])||r.toolReason!=='Verify the existing Pipeline feature workflow')throw Error('Audited execution differs from persisted plan');
      if(current.steps[step].phase==='prepared'&&r.state!=='absent')throw Error('Execution was not admitted by the persisted feature owner');
      if(r.state==='rejected'){
        if(step!=='search-unknown'||!r.rejectionProof||r.approvalPending||r.exitCode!==null||r.resultSuccess||r.matchCount!==0||r.output!=='')throw Error('Preflight rejection cannot claim execution');
        validatePreflightProof(r.rejectionProof,current,o);
      }
      if(r.state==='completed'||r.state==='failed'||r.state==='rejected')next.steps[step].phase='observed';
    }
    function outcome(names:typeof featureSteps[number][],kind:'audited-terminal'|'file-search') {
      const rs=names.map(n=>records.get(current.steps[n].executionId)),ids=names.map(n=>current.steps[n].executionId);
      if(rs.some(r=>r?.approvalPending)){next.gates[kind]=gate('pending','approval-required',o.checkedAt,ids);return;}
      if(rs.some(r=>!r||r.state==='absent')){next.gates[kind]=gate('blocked','record-missing',o.checkedAt,ids);return;}
      if(rs.some(r=>r!.state==='pending')){next.gates[kind]=gate('pending','execution-pending',o.checkedAt,ids);return;}
      if(kind==='audited-terminal'){
        const view=rs[1]!,marker='AGLIT_PIPELINE_AUDIT_'+current.deploymentId+'_'+current.deviceId;
        const ok=rs.every(r=>r!.state==='completed'&&r!.resultSuccess)&&view.output.split('\n').includes(marker)&&view.output.split('\n').includes('COMMAND_EXIT_STATUS=0')&&view.exitCode===0;
        next.gates[kind]=gate(ok?'verified':'failed',ok?'none':'evidence-mismatch',o.checkedAt,ids,view.output,view.exitCode);
      }else{
        const ok=rs[0]!.state==='completed'&&rs[0]!.resultSuccess&&rs[0]!.matchCount>0&&rs[1]!.state==='completed'&&rs[1]!.resultSuccess&&rs[1]!.matchCount>0&&rs[2]!.state==='rejected'&&rs[2]!.unknownRejected&&!!rs[2]!.rejectionProof;
        next.gates[kind]=gate(ok?'verified':'failed',ok?'none':'evidence-mismatch',o.checkedAt,ids,ok?'Unknown input rejected before tool execution (JSON-RPC -32602)':'');
      }
    }
    outcome(['terminal-open','terminal-view','terminal-close'],'audited-terminal');
    // The same original open/view/close receipts prove lifecycle: the collector
    // requires the owned window, idle process, exit marker, and sessionClosed.
    // Never infer closure from an absent terminal or from a later SDK owner.
    next.gates['terminal-lifecycle']=structuredClone(next.gates['audited-terminal']);
    outcome(['search-paths','search-content','search-unknown'],'file-search');
    next.gates.delegation=delegationGate(records.get(current.steps['delegation-check'].executionId),current,o,delegationVerified);
    for(const name of ['recent-chats','aide-hello','aide-work','proxy'] as const){const step=name==='proxy'?'proxy-response':name;next.gates[name]=featureProductGate(name,records.get(current.steps[step].executionId),current,o,workGoalSha256);}
  }
  const close=o.records.find(r=>r.executionId===current.steps['terminal-close'].executionId);
  if(current.ownershipHeld)next.ownershipHeld=!(featureSteps.every(step=>next.steps[step].phase!=='attempted')&&close?.state==='completed'&&close.resultSuccess);
  next.revision++;next.updatedAt=now;return next;
}

// Add only new never-dispatched intents. Preserve every prior execution and hold.
export function extendAcceptancePlan<T extends PublicAcceptance>(current:T):T {
  const missing=featureSteps.filter(step=>!current.steps[step]);if(!missing.length&&current.gates['managed-extension'])return current;
  const next=structuredClone(current);for(const step of missing)next.steps[step]={executionId:crypto.randomUUID(),phase:'prepared',attemptedAt:0};
  if(!next.gates['managed-extension'])next.gates['managed-extension']=gate();
  next.revision++;next.updatedAt=Date.now();return next;
}
