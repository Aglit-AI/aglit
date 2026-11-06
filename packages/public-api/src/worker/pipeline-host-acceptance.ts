import type {components} from '@aglit-ai/types/generated/public-api-types';
import {strictObject,idPattern,type PipelineJob} from './pipeline-contract';
import {pipelineTargets} from './pipeline-targets';
import registry from '../../../pipeline-app/data/managed-device-registry.json';
import {normalizeManagedDeviceRegistry} from './managed-device-registry-types';
export type HostAcceptance=components['schemas']['PipelineHostAcceptance'];
export type HostObservation=components['schemas']['PipelineHostAcceptanceObservation'];
export const hostSteps=['native-discover','native-target','native-click','native-type','terminal-open','terminal-view','terminal-close','reconnect-target','reconnect-click','reconnect-type','native-prompt-before','native-prompt-resolve','native-prompt-after'] as const;
export const hostVisualSteps=['native-target','native-click','native-type','reconnect-target','reconnect-click','reconnect-type'] as const;
type Gate=HostAcceptance['gates']['host-package'];
const sha=(v:unknown,n=64):v is string=>typeof v==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&idPattern.test(v);
const integer=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const gate=(state:Gate['state']='pending',reason:Gate['reason']='not-run',checkedAt=0,executionIds:string[]=[],output='',exitCode:number|null=null):Gate=>({state,reason,checkedAt,executionIds,output,exitCode});
function refreshRemoteEntry(current:HostAcceptance):void{
 const exposure=current.evidence?.guest.networkExposure,now=Date.now(),required=['host-package','original-guest','host-bridge','native-screen','click-type','audited-terminal','reconnect','responsiveness'] as const;
 if(!exposure){current.gates['remote-entry']=gate('blocked','scope-unavailable',now);return;}
 const exposed=exposure.sshExposed||exposure.remoteDesktopExposed,fresh=exposure.observedAt>=now-120000,verified=!exposed&&fresh&&required.every(name=>current.gates[name].state==='verified');
 current.gates['remote-entry']=gate(exposed?'blocked':verified?'verified':'pending',verified?'none':'feature-check-required',exposure.observedAt,verified?[...new Set(required.flatMap(name=>current.gates[name].executionIds))]:[],'Guest SSH exposed: '+exposure.sshExposed+'; remote desktop exposed: '+exposure.remoteDesktopExposed+'. Preserve recovery until verified Codex control and an authorized exposure change.');
}
// The runner enforces its private signing policy before producing or installing
// these receipts. Internal unsigned acceptance additionally requires the same
// server-frozen managed recipe throughout build, sealing and original deployment.
function admittedHostInstaller(deployment:PipelineJob,release:PipelineJob,deviceId:string,platform:'mac'|'win'|undefined):boolean{
 const receipt=deployment.hostControllerReceipts?.[deviceId];
 if(!receipt||receipt.platform!==platform)return false;
 if(platform==='mac')return receipt.nativeSignatureAdmitted==='notarized-developer-id';
 if(platform!=='win')return false;
 if(receipt.nativeSignatureAdmitted==='authenticode-windows')return true;
 if(receipt.nativeSignatureAdmitted!=='explicit-unsigned-windows')return false;
 const admission=release.hostProducerAdmission,installedAdmission=deployment.hostProducerAdmission;
 return release.action==='build'&&release.state==='succeeded'&&release.deploymentTarget==='host-controller'&&
  deployment.deploymentTarget==='host-controller'&&deployment.releaseId===release.id&&deployment.sha===release.sha&&
  admission?.kind==='aglit-pipeline-host-producer-admission-ref-v1'&&admission.repository==='Aglit-AI/monorepo'&&
  admission.branch==='master'&&admission.platform==='win'&&admission.buildFlavor==='managed-existing-vm'&&
  admission.recipeId==='managed-windows-host'&&admission.policyRevision===1&&
  admission.sourceCommit===release.sha&&admission.deviceIds.includes(deviceId)&&
  release.hostProducerRecipeId===admission.recipeId&&deployment.hostProducerRecipeId===admission.recipeId&&
  release.build?.hostProducerAdmissionSha256===admission.admissionSha256&&
  installedAdmission?.admissionSha256===admission.admissionSha256;
}
export function createHostAcceptance(job:PipelineJob,release:PipelineJob,guest:PipelineJob,deviceId:string):HostAcceptance{
 const hostReceipt=job.hostControllerReceipts?.[deviceId],target=pipelineTargets().flatMap(t=>t.devices).find(d=>d.deviceId===deviceId),device=normalizeManagedDeviceRegistry(registry).find(d=>d.deviceId===deviceId&&d.rolloutEnabled),g=guest.results?.[deviceId];
 if(!job.sha||!guest.sha||job.state!=='succeeded'||!['canary','promote'].includes(job.action)||job.deploymentTarget!=='host-controller'||!job.deviceIds.includes(deviceId)||release.id!==job.releaseId||release.state!=='succeeded'||release.sha!==job.sha||!release.build?.receiptDigest||!hostReceipt||hostReceipt.jobId!==job.id||hostReceipt.sourceCommit!==release.build?.hostControllerInstallers?.[target?.platform as 'mac'|'win']?.sourceCommit||hostReceipt.physicalHost!==target?.host||hostReceipt.hostEntryAdmitted!==true||!admittedHostInstaller(job,release,deviceId,target?.platform as 'mac'|'win'|undefined)||guest.state!=='succeeded'||guest.deploymentTarget==='host-controller'||!['canary','promote'].includes(guest.action)||!guest.deviceIds.includes(deviceId)||!g?.activeGenerationId||!g.generations.some(v=>v.id===g.activeGenerationId&&v.live&&v.gitCommit===guest.sha)||!device?.deviceIdentity?.publicKeyFingerprint)throw Error('Original admitted host installation and guest deployment required');
 const now=Date.now();return {kind:'aglit-pipeline-host-acceptance-v1',revision:0,deploymentId:job.id,releaseId:release.id,releaseReceiptDigest:release.build.receiptDigest,guestDeploymentId:guest.id,deviceId,physicalHost:target!.host!,hostSource:hostReceipt.sourceCommit,installerSha256:hostReceipt.installerSha256,guestSource:guest.sha,guestGenerationId:g.activeGenerationId,deviceFingerprint:device.deviceIdentity.publicKeyFingerprint!,createdAt:now,updatedAt:now,requested:true,ownershipHeld:false,workerActive:false,scope:null,evidence:null,review:null,runtimeAccount:null,promptAuthorization:null,steps:Object.fromEntries(hostSteps.map(step=>[step,{executionId:crypto.randomUUID(),phase:'prepared',attemptedAt:0,codeSha256:null}])) as HostAcceptance['steps'],gates:Object.fromEntries(['host-package','original-guest','host-bridge','native-screen','click-type','audited-terminal','reconnect','responsiveness','native-security-prompt','remote-entry'].map(s=>[s,gate()])) as HostAcceptance['gates']};
}
export function parseHostControl(raw:unknown):Extract<components['schemas']['PipelineControlRequest'],{action:'verify-host-features'|'renew-host-features'|'attempt-host-feature'|'review-host-features'|'authorize-host-prompt'}>{
 const action=(raw as {action?:unknown})?.action,keys=action==='renew-host-features'?['action','requestId','deploymentId','deviceId','expectedRevision','guestDeploymentId']:action==='authorize-host-prompt'?['action','requestId','deploymentId','deviceId','expectedRevision','originatingExecutionId','kind','operationDescription','authorization']:action==='verify-host-features'?['action','requestId','deploymentId','deviceId','expectedRevision']:action==='attempt-host-feature'?['action','requestId','deploymentId','deviceId','expectedRevision','step','codeSha256']:['action','requestId','deploymentId','deviceId','expectedRevision','executionIds','decision','reason'];strictObject(raw,keys);
 if(Object.keys(raw).length!==keys.length||!['verify-host-features','renew-host-features','attempt-host-feature','review-host-features','authorize-host-prompt'].includes(String(raw.action))||!id(raw.requestId)||!id(raw.deploymentId)||!sha(raw.deviceId,16)||!integer(raw.expectedRevision))throw Error('Closed host acceptance control required');
 if(action==='renew-host-features'&&!id(raw.guestDeploymentId))throw Error('Exact newly installed guest deployment required');
 if(action==='attempt-host-feature'&&(!hostSteps.includes(raw.step as typeof hostSteps[number])||(String(raw.step).startsWith('terminal-')?raw.codeSha256!==null:!sha(raw.codeSha256))))throw Error('Native code must match the original persisted intent');
 if(action==='review-host-features'&&(!Array.isArray(raw.executionIds)||![6,9].includes(raw.executionIds.length)||new Set(raw.executionIds).size!==raw.executionIds.length||raw.executionIds.some(v=>!id(v))||!['verified','failed'].includes(String(raw.decision))||typeof raw.reason!=='string'||!raw.reason.trim()||raw.reason.length>1000))throw Error('Exact visual outcome review required');
 if(action==='authorize-host-prompt'&&(!id(raw.originatingExecutionId)||!['windows-uac','macos-keychain','macos-permission'].includes(String(raw.kind))||['operationDescription','authorization'].some(k=>typeof raw[k]!=='string'||!raw[k].trim()||raw[k].length>1000)))throw Error('Exact originating operation and scoped native authorization required');
 return raw as ReturnType<typeof parseHostControl>;
}
function parseObservation(raw:unknown):HostObservation{
 strictObject(raw,['host','guest']);if(Object.keys(raw).length!==2)throw Error('Closed host and guest evidence required');const h=raw.host,g=raw.guest;
 strictObject(h,['kind','checkedAt','deviceId','physicalHost','hostSource','installerSha256','deviceFingerprint','vmId','hostBinding','enrollmentSha256','records']);strictObject(g,['checkedAt','deviceId','sourceCommit','generationId','pid','scopeState','scope','records','runtimeAccount','originatingAudit','networkExposure']);
 if(Object.keys(h).length!==11||Object.keys(g).length!==11||h.kind!=='aglit-host-bridge-observation-v1'||![h.checkedAt,g.checkedAt].every(v=>integer(v)&&Math.abs(Date.now()-Number(v))<=120000)||!sha(h.deviceId,16)||h.deviceId!==g.deviceId||![h.hostSource,g.sourceCommit].every(v=>sha(v,40))||![h.installerSha256,h.deviceFingerprint,h.enrollmentSha256].every(v=>sha(v))||typeof h.physicalHost!=='string'||!/^[a-z0-9-]+\.tailnet\.ts\.net$/.test(h.physicalHost)||!id(h.vmId)||typeof h.hostBinding!=='string'||h.hostBinding.length>128||!id(g.generationId)||!integer(g.pid)||Number(g.pid)<1||!['ready','missing','paused'].includes(String(g.scopeState)))throw Error('Current original host and guest evidence required');
 if(typeof g.runtimeAccount!=='string'||!g.runtimeAccount||g.runtimeAccount.length>256)throw Error('Native guest account required');if(g.originatingAudit!==null){const a=g.originatingAudit;strictObject(a,['executionId','toolName','action','isExecuting','approvalPending','requestDigest','state','success']);if(Object.keys(a).length!==8||![a.executionId,a.toolName,a.action].every(id)||typeof a.isExecuting!=='boolean'||typeof a.approvalPending!=='boolean'||!['pending','completed','failed'].includes(String(a.state))||typeof a.success!=='boolean'||!sha(a.requestDigest))throw Error('Actual originating audit required');}
 if(g.networkExposure!==null){strictObject(g.networkExposure,['observedAt','sshExposed','remoteDesktopExposed']);if(Object.keys(g.networkExposure).length!==3||!integer(g.networkExposure.observedAt)||Math.abs(Number(g.checkedAt)-Number(g.networkExposure.observedAt))>120000||typeof g.networkExposure.sshExposed!=='boolean'||typeof g.networkExposure.remoteDesktopExposed!=='boolean')throw Error('Actual guest network exposure required');}else if(g.scopeState==='ready')throw Error('Actual guest network exposure required');
 if(g.scope!==null){strictObject(g.scope,['employeeId','taskId','sessionId']);if(Object.keys(g.scope).length!==3||!Object.values(g.scope).every(id))throw Error('Original canonical scope required');}if(g.scopeState==='ready'&&!g.scope)throw Error('Original canonical scope required');
 if(!Array.isArray(h.records)||!Array.isArray(g.records)||h.records.length>16||g.records.length>16||new Set(h.records.map(r=>r.executionId)).size!==h.records.length||new Set(g.records.map(r=>r.executionId)).size!==g.records.length)throw Error('Bounded unique original records required');
 for(const r of h.records){strictObject(r,['executionId','state','receipt']);if(Object.keys(r).length!==3||!id(r.executionId)||!['absent','pending','observed'].includes(String(r.state))||(r.state==='observed')!==(r.receipt!==null))throw Error('Closed bridge record required');if(r.receipt){const p=r.receipt,keys=['kind','sourceCommit','entrySha256','instanceId','pid','connectionId','connectedAt','deviceId','deviceFingerprint','vmId','hostBinding','enrollmentSha256','executionId','employeeId','sessionId','toolName','action','codeSha256','requestSha256','startedAt','completedAt','status','responseSha256','transport'];strictObject(p,keys);const t=p.transport;strictObject(t,['kind','connectionId','previousConnectionId','reconnected','previousClosed']);if(Object.keys(t).length!==5||t.kind!=='authenticated-product-http'||!id(t.connectionId)||t.previousConnectionId!==null&&!id(t.previousConnectionId)||typeof t.reconnected!=='boolean'||typeof t.previousClosed!=='boolean'||t.reconnected&&(!t.previousClosed||!t.previousConnectionId||t.previousConnectionId===t.connectionId))throw Error('Actual original transport events required');if(Object.keys(p).length!==keys.length||p.kind!=='aglit-host-bridge-control-v1'||p.executionId!==r.executionId||![p.entrySha256,p.requestSha256,p.responseSha256,p.deviceFingerprint,p.enrollmentSha256].every(v=>sha(v))||!sha(p.sourceCommit,40)||![p.instanceId,p.connectionId,p.vmId,p.employeeId,p.sessionId].every(v=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,180}$/.test(v))||![p.pid,p.connectedAt,p.startedAt,p.completedAt].every(integer)||Number(p.pid)<1||Number(p.connectedAt)>Number(p.startedAt)||Number(p.startedAt)>Number(p.completedAt)||!Number.isInteger(p.status)||Number(p.status)<100||Number(p.status)>599||p.codeSha256!==null&&!sha(p.codeSha256)||!['p1_codex_computer','p1_terminal'].includes(String(p.toolName))||!['execute','open','view','close'].includes(String(p.action)))throw Error('Actual native bridge receipt required');}}
 for(const r of g.records){const keys=['executionId','toolName','action','state','approvalPending','success','codeSha256','output','exitCode','imageAssetUri','imageSha256','durationMs','nativeTarget'];strictObject(r,keys);if(r.nativeTarget!==null){strictObject(r.nativeTarget,['appId','windowId','streamId']);if(Object.keys(r.nativeTarget).length!==3||Object.values(r.nativeTarget).some(v=>typeof v!=='string'||!v||v.length>180))throw Error('Actual native target receipt required');}if(Object.keys(r).length!==keys.length||!id(r.executionId)||!['p1_codex_computer','p1_terminal'].includes(String(r.toolName))||!['execute','open','view','close'].includes(String(r.action))||!['absent','pending','completed','failed'].includes(String(r.state))||typeof r.approvalPending!=='boolean'||typeof r.success!=='boolean'||r.codeSha256!==null&&!sha(r.codeSha256)||typeof r.output!=='string'||r.output.length>4096||r.exitCode!==null&&!Number.isSafeInteger(r.exitCode)||r.imageSha256!==null&&!sha(r.imageSha256)||r.imageAssetUri!==null&&(typeof r.imageAssetUri!=='string'||r.imageAssetUri.length>4096)||r.durationMs!==null&&!integer(r.durationMs))throw Error('Closed original guest execution required');}
 return raw as HostObservation;
}
export function applyHostObservation(current:HostAcceptance,raw:unknown):HostAcceptance{
 const o=parseObservation(raw),h=o.host,g=o.guest,next=structuredClone(current),now=Math.max(h.checkedAt,g.checkedAt);
 if(h.deviceId!==current.deviceId||h.physicalHost!==current.physicalHost||h.hostSource!==current.hostSource||h.installerSha256!==current.installerSha256||h.deviceFingerprint!==current.deviceFingerprint||g.sourceCommit!==current.guestSource||g.generationId!==current.guestGenerationId||Math.min(h.checkedAt,g.checkedAt)<current.createdAt||current.scope&&(['employeeId','taskId','sessionId'] as const).some(k=>g.scope?.[k]!==current.scope![k]))throw Error('Host and guest proof differs from original deployment');
 if(current.evidence&&(current.evidence.host.vmId!==h.vmId||current.evidence.host.hostBinding!==h.hostBinding||current.evidence.host.enrollmentSha256!==h.enrollmentSha256||current.evidence.guest.pid!==g.pid))throw Error('Original VM or loaded runtime changed');
 if(current.runtimeAccount!==null&&current.runtimeAccount!==g.runtimeAccount)throw Error('Original guest account changed');next.runtimeAccount=g.runtimeAccount;next.evidence=o;if(g.scopeState==='ready')next.scope=g.scope;next.gates['remote-entry']=g.networkExposure?gate(g.networkExposure.sshExposed||g.networkExposure.remoteDesktopExposed?'blocked':'pending','feature-check-required',g.networkExposure.observedAt,[],'Guest SSH exposed: '+g.networkExposure.sshExposed+'; remote desktop exposed: '+g.networkExposure.remoteDesktopExposed+'. Preserve recovery until verified Codex control and an authorized exposure change.'):gate('blocked','scope-unavailable',now);next.gates['host-package']=gate('verified','none',now);next.gates['original-guest']=gate(g.scopeState==='ready'?'verified':'blocked',g.scopeState==='paused'?'scope-paused':g.scopeState==='ready'?'none':'scope-unavailable',now);
 const plannedIds=new Set(Object.values(current.steps).map(s=>s.executionId));if([...h.records,...g.records].some(r=>!plannedIds.has(r.executionId)))throw Error('Unknown acceptance record');
 const joined=new Map<string,{host:NonNullable<HostObservation['host']['records'][number]['receipt']>;guest:HostObservation['guest']['records'][number]}>();
 for(const step of hostSteps){const plan=current.steps[step],host=h.records.find(r=>r.executionId===plan.executionId),guest=g.records.find(r=>r.executionId===plan.executionId);if(plan.phase==='prepared'&&(host?.state!=='absent'&&host||guest?.state!=='absent'&&guest))throw Error('Acceptance action was not durably admitted');if(!host||!guest||host.state!=='observed'||!host.receipt||!['completed','failed'].includes(guest.state))continue;const p=host.receipt,terminal=step.startsWith('terminal-');if(!g.scope||p.employeeId!==g.scope.employeeId||p.sessionId!==g.scope.sessionId||p.deviceId!==current.deviceId||p.deviceFingerprint!==current.deviceFingerprint||p.sourceCommit!==current.hostSource||p.vmId!==h.vmId||p.hostBinding!==h.hostBinding||p.enrollmentSha256!==h.enrollmentSha256||p.toolName!==guest.toolName||p.action!==guest.action||p.codeSha256!==plan.codeSha256||guest.codeSha256!==plan.codeSha256||p.startedAt<plan.attemptedAt||p.status<200||p.status>=300||terminal!==(guest.toolName==='p1_terminal'))throw Error('Host route and actual guest audit differ');joined.set(step,{host:p,guest});next.steps[step].phase='observed';}
 const ids=(ss:readonly typeof hostSteps[number][])=>ss.map(s=>current.steps[s].executionId);
 function actual(ss:readonly typeof hostSteps[number][],name:keyof HostAcceptance['gates'],visual=false){const rs=ss.map(s=>joined.get(s));let state:Gate['state']='pending',reason:Gate['reason']='record-missing';if(rs.every(Boolean)){state=rs.every(r=>r!.guest.success)?visual?'pending':'verified':'failed';reason=state==='failed'?'execution-failed':visual?'visual-review-required':'none';}else if(ss.some(s=>g.records.find(r=>r.executionId===current.steps[s].executionId)?.approvalPending))reason='approval-required';next.gates[name]=gate(state,reason,now,ids(ss));}
 actual(['native-target'],'host-bridge');actual(['native-target'],'native-screen',true);actual(['native-click','native-type'],'click-type',true);actual(['reconnect-target','reconnect-click','reconnect-type'],'reconnect',true);actual(['terminal-open','terminal-view','terminal-close'],'audited-terminal');
 const view=joined.get('terminal-view')?.guest,marker='AGLIT_HOST_AUDIT_'+current.deploymentId+'_'+current.deviceId;if(next.gates['audited-terminal'].state==='verified'&&(!view||view.exitCode!==0||!view.output.split('\n').includes(marker)||!view.output.split('\n').includes('COMMAND_EXIT_STATUS=0')))next.gates['audited-terminal']=gate('failed','evidence-mismatch',now,ids(['terminal-open','terminal-view','terminal-close']),view?.output??'',view?.exitCode??null);else if(view){next.gates['audited-terminal'].output=view.output;next.gates['audited-terminal'].exitCode=view.exitCode;}
 if(current.promptAuthorization){actual(['native-prompt-before','native-prompt-resolve','native-prompt-after'],'native-security-prompt',true);if(!g.originatingAudit||g.originatingAudit.executionId!==current.promptAuthorization.originatingExecutionId||g.originatingAudit.approvalPending)next.gates['native-security-prompt']=gate('blocked',g.originatingAudit?.approvalPending?'approval-required':'record-missing',now);if(current.evidence?.guest.originatingAudit&&g.originatingAudit&&current.evidence.guest.originatingAudit.requestDigest!==g.originatingAudit.requestDigest)throw Error('Original native prompt operation changed');}
 const before=joined.get('native-target')?.host,after=joined.get('reconnect-target')?.host,priorEpochs=new Set(hostSteps.slice(0,hostSteps.indexOf('reconnect-target')).map(s=>joined.get(s)?.host.transport.connectionId));if(before&&after&&(before.instanceId!==after.instanceId||before.pid!==after.pid||!after.transport.reconnected||!after.transport.previousClosed||!after.transport.previousConnectionId||!priorEpochs.has(after.transport.previousConnectionId)||after.transport.connectionId===after.transport.previousConnectionId))next.gates.reconnect=gate('failed','evidence-mismatch',now,ids(['reconnect-target','reconnect-click','reconnect-type']));
 const visual=hostVisualSteps.map(s=>joined.get(s));if(visual.every(Boolean)){const ms=visual.map(r=>r!.guest.durationMs);next.gates.responsiveness=gate(ms.every(v=>v!==null&&v<=30000)?'verified':'blocked',ms.every(v=>v!==null&&v<=30000)?'none':'evidence-mismatch',now,ids(hostVisualSteps),'Native action duration (ms): '+ms.join(', '));}
 const reviewSteps=current.promptAuthorization?[...hostVisualSteps,'native-prompt-before','native-prompt-resolve','native-prompt-after'] as const:hostVisualSteps;
 const sameReviewedFrames=current.review?.decision==='verified'&&current.review.checkedAt<=Date.now()&&JSON.stringify([...current.review.executionIds].sort())===JSON.stringify(reviewSteps.map(step=>current.steps[step].executionId).sort())&&g.scopeState==='ready'&&reviewSteps.every(step=>{
  const executionId=current.steps[step].executionId,prior=current.evidence?.guest.records.find(r=>r.executionId===executionId),fresh=g.records.find(r=>r.executionId===executionId),priorBridge=current.evidence?.host.records.find(r=>r.executionId===executionId)?.receipt,freshBridge=h.records.find(r=>r.executionId===executionId)?.receipt;
  return prior?.success&&fresh?.success&&prior.state==='completed'&&fresh.state==='completed'&&!fresh.approvalPending&&prior.imageSha256&&prior.imageSha256===fresh.imageSha256&&prior.imageAssetUri===fresh.imageAssetUri&&JSON.stringify(prior.nativeTarget)===JSON.stringify(fresh.nativeTarget)&&prior.codeSha256===fresh.codeSha256&&priorBridge?.responseSha256&&priorBridge.responseSha256===freshBridge?.responseSha256&&priorBridge.requestSha256===freshBridge.requestSha256&&priorBridge.completedAt===freshBridge.completedAt;
 });
 if(sameReviewedFrames)for(const name of (current.promptAuthorization?['native-screen','click-type','reconnect','native-security-prompt']:['native-screen','click-type','reconnect']) as Array<keyof HostAcceptance['gates']>)if(next.gates[name].reason==='visual-review-required'&&current.gates[name].state==='verified')next.gates[name]={...current.gates[name]};
 refreshRemoteEntry(next);next.ownershipHeld=Boolean(current.promptAuthorization&&(!g.originatingAudit||g.originatingAudit.state==='pending'))||hostSteps.some(s=>next.steps[s].phase==='attempted')||next.steps['terminal-open'].phase!=='prepared'&&next.steps['terminal-close'].phase!=='observed';next.updatedAt=Date.now();next.revision++;return next;
}
export function hasNativePromptTarget(current:HostAcceptance):boolean{
 const app=current.evidence?.guest.records.find(r=>r.executionId===current.steps['native-prompt-before'].executionId)?.nativeTarget?.appId,kind=current.promptAuthorization?.kind;
 // Unknown OS surfaces, including secure desktop without a canonical native
 // identity, remain blocked. An Aglit approval window never satisfies this gate.
 return kind==='macos-keychain'?app==='com.apple.SecurityAgent':kind==='macos-permission'?['com.apple.SecurityAgent','com.apple.systempreferences','com.apple.CoreServicesUIAgent'].includes(app??''):false;
}
export function reviewHostOutcome(current:HostAcceptance,control:Extract<ReturnType<typeof parseHostControl>,{action:'review-host-features'}>,actor:string):HostAcceptance{
 if(!current.evidence||Math.min(current.evidence.host.checkedAt,current.evidence.guest.checkedAt)<Date.now()-120000)throw Error('Refresh the original host evidence before visual review');
 const visualSteps=current.promptAuthorization?[...hostVisualSteps,'native-prompt-before','native-prompt-resolve','native-prompt-after'] as const:hostVisualSteps;const expected=visualSteps.map(s=>current.steps[s].executionId);if(JSON.stringify([...control.executionIds].sort())!==JSON.stringify([...expected].sort())||!current.evidence||visualSteps.some(s=>current.steps[s].phase!=='observed'))throw Error('Original visual executions have not completed');
 const targets=hostVisualSteps.map(s=>current.evidence!.guest.records.find(r=>r.executionId===current.steps[s].executionId)?.nativeTarget);if(control.decision==='verified'&&(targets.some(t=>!t)||targets.some(t=>t!.appId!==targets[0]!.appId||t!.windowId!==targets[0]!.windowId||t!.streamId!==targets[0]!.streamId)))throw Error('Exact original native target continuity required');
 const records=visualSteps.map(s=>current.evidence!.guest.records.find(r=>r.executionId===current.steps[s].executionId));if(control.decision==='verified'&&(records.some(r=>!r?.success||r.state!=='completed'||!r.imageAssetUri||!r.imageSha256)||new Set(records.map(r=>r?.imageSha256)).size<4||current.gates.reconnect.state==='failed'||current.promptAuthorization&&(!hasNativePromptTarget(current)||current.evidence.guest.records.find(r=>r.executionId===current.steps['native-prompt-before'].executionId)?.imageSha256===current.evidence.guest.records.find(r=>r.executionId===current.steps['native-prompt-after'].executionId)?.imageSha256||!current.evidence.guest.originatingAudit||current.evidence.guest.originatingAudit.approvalPending||current.evidence.guest.originatingAudit.state!=='completed'||!current.evidence.guest.originatingAudit.success||current.gates['native-security-prompt'].reason!=='visual-review-required')))throw Error('Actual before/after/reconnected original frames required');
 const next=structuredClone(current);for(const name of (current.promptAuthorization?['native-screen','click-type','reconnect','native-security-prompt']:['native-screen','click-type','reconnect']) as Array<keyof HostAcceptance['gates']>)next.gates[name]={...next.gates[name],state:control.decision,reason:control.decision==='verified'?'none':'evidence-mismatch',checkedAt:Date.now()};next.review={actor,checkedAt:Date.now(),executionIds:control.executionIds,decision:control.decision,reason:control.reason};refreshRemoteEntry(next);next.revision++;next.updatedAt=Date.now();return next;
}

// Admission proof is checked at enqueue and again at queued -> running. Once
// admitted, the original runner lease and installer custody govern the rollout.
export function hostDeploymentBlocker(
 expectedAction: 'canary'|'promote',
 canary:PipelineJob|undefined, release:PipelineJob, guest:PipelineJob|undefined,
 inventory:import('./pipeline-contract').PipelineInventory|undefined, deviceId:string,
 now=Date.now()
):string|null {
 const check=canary?.hostAcceptance?.[deviceId];
 const target=pipelineTargets().flatMap(t=>t.devices).find(d=>d.deviceId===deviceId);
 const device=normalizeManagedDeviceRegistry(registry).find(d=>d.deviceId===deviceId&&d.rolloutEnabled);
 const artifact=release.build?.hostControllerInstallers?.[target?.platform as 'mac'|'win'];
 const installed=canary?.hostControllerReceipts?.[deviceId];
 if(!canary||canary.action!==expectedAction||canary.state!=='succeeded'||canary.deploymentTarget!=='host-controller'||
    canary.releaseId!==release.id||!canary.deviceIds.includes(deviceId)||release.action!=='build'||
    release.state!=='succeeded'||release.deploymentTarget!=='host-controller'||!release.build?.receiptDigest||
    !artifact||!installed||!check||!target?.host||!device?.deviceIdentity?.publicKeyFingerprint||
    check.deploymentId!==canary.id||check.releaseId!==release.id||
    check.releaseReceiptDigest!==release.build.receiptDigest||check.deviceId!==deviceId||
    check.physicalHost!==target.host||check.deviceFingerprint!==device.deviceIdentity.publicKeyFingerprint||
    check.hostSource!==artifact.sourceCommit||check.installerSha256!==artifact.installerSha256||
    installed.jobId!==canary.id||installed.sourceCommit!==check.hostSource||
    installed.installerSha256!==check.installerSha256||installed.physicalHost!==check.physicalHost||
    installed.installedVersion!==artifact.installedVersion||installed.hostEntryAdmitted!==true||
    !admittedHostInstaller(canary,release,deviceId,target.platform as 'mac'|'win'))
   return 'Original sealed host canary acceptance required: '+deviceId;
 const core=['host-package','original-guest','host-bridge','native-screen','click-type','audited-terminal','reconnect','responsiveness'] as const;
 if(core.some(name=>check.gates[name].state!=='verified')||
    check.promptAuthorization&&check.gates['native-security-prompt'].state!=='verified')
   return 'Complete original host canary control gates: '+deviceId;
 const visualSteps=check.promptAuthorization
   ? [...hostVisualSteps,'native-prompt-before','native-prompt-resolve','native-prompt-after'] as const
   : hostVisualSteps;
 const expected=visualSteps.map(step=>check.steps[step].executionId).sort();
 if(check.review?.decision!=='verified'||check.review.checkedAt>now||
    JSON.stringify([...check.review.executionIds].sort())!==JSON.stringify(expected)||
    visualSteps.some(step=>check.steps[step].phase!=='observed'))
   return 'Exact original host canary visual review required: '+deviceId;
 const evidence=check.evidence;
 const fresh=(at:number)=>Number.isSafeInteger(at)&&at<=now&&now-at<=120000;
 if(!evidence||!fresh(evidence.host.checkedAt)||!fresh(evidence.guest.checkedAt)||
    !inventory||inventory.deviceId!==deviceId||!fresh(inventory.observedAt))
   return 'Refresh original host canary observation and inventory: '+deviceId;
 if(check.ownershipHeld||check.workerActive||Object.values(check.steps).some(step=>step.phase==='attempted')||
    check.steps['terminal-close'].phase!=='observed'||evidence.guest.records.some(record=>record.approvalPending)||
    check.promptAuthorization&&(!evidence.guest.originatingAudit||evidence.guest.originatingAudit.approvalPending||
      evidence.guest.originatingAudit.state!=='completed'||!evidence.guest.originatingAudit.success))
   return 'Original host canary execution or approval remains unresolved: '+deviceId;
 const result=guest?.results?.[deviceId],g=evidence.guest,h=evidence.host;
 if(!check.scope||g.scopeState!=='ready'||!g.scope||
    (['employeeId','taskId','sessionId'] as const).some(key=>g.scope![key]!==check.scope![key])||
    !check.runtimeAccount||g.runtimeAccount!==check.runtimeAccount||
    h.deviceId!==deviceId||h.physicalHost!==check.physicalHost||h.hostSource!==check.hostSource||
    h.installerSha256!==check.installerSha256||h.deviceFingerprint!==check.deviceFingerprint||
    !guest||guest.id!==check.guestDeploymentId||guest.state!=='succeeded'||
    !['canary','promote'].includes(guest.action)||guest.deploymentTarget==='host-controller'||
    !guest.deviceIds.includes(deviceId)||guest.sha!==check.guestSource||
    result?.activeGenerationId!==check.guestGenerationId||
    !result.generations.some(value=>value.id===check.guestGenerationId&&value.live&&value.gitCommit===check.guestSource)||
    g.sourceCommit!==check.guestSource||g.generationId!==check.guestGenerationId||
    inventory.activeGenerationId!==check.guestGenerationId||
    !inventory.generations.some(value=>value.id===check.guestGenerationId&&value.live&&value.gitCommit===check.guestSource))
   return 'Original host canary guest identity or generation changed: '+deviceId;
 // remote-entry is a separate exposure policy. Preserve recovery SSH while
 // proving native control; disabling that transport is not promotion evidence.
 return null;
}

export function hostPromotionBlocker(...args:Parameters<typeof hostDeploymentBlocker> extends [unknown,...infer Rest]?Rest:never):string|null{
 return hostDeploymentBlocker('canary',...args);
}
