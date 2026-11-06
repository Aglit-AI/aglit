import {strictObject,idPattern} from './pipeline-contract';
import type {Acceptance,FeatureObservation,FeatureRecord} from './pipeline-feature-acceptance';
type Gate=Acceptance['gates']['delegation'];
const closed=(value:unknown,keys:string[]):Record<string,unknown>=>{strictObject(value,keys);if(Object.keys(value).length!==keys.length)throw Error('Closed original delegation proof required');return value;};
const id=(value:unknown):value is string=>typeof value==='string'&&idPattern.test(value);
const sha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const canonical=(value:unknown):string=>{const sort=(v:unknown):unknown=>Array.isArray(v)?v.map(sort):v!==null&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,child])=>[key,sort(child)])):v;return JSON.stringify(sort(value));};
const hash=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))).map(byte=>byte.toString(16).padStart(2,'0')).join('');
const digest=(value:unknown)=>hash(canonical(value));
export function featureDelegationGoal(deploymentId:string,deviceId:string):string {
 return 'Use an audited native terminal to print exactly AGLIT_PIPELINE_DELEGATION_'+deploymentId+'_'+deviceId+'. Print COMMAND_EXIT_STATUS=0 only after the command succeeds, then view the completed terminal output. Complete this original QA task and reply with that exact marker. Preserve approvals and stop if blocked.';
}
// Hashing occurs before the synchronous storage transaction. The caller still
// compares the original acceptance revision and applies the ordinary audit fence.
export async function verifyDelegationEvidence(current:Omit<Acceptance,'lease'|'leaseExpiresAt'>,o:FeatureObservation):Promise<boolean> {
 try{
  const step=current.steps['delegation-check'],r=o.records.find(record=>record.executionId===step.executionId);
  if(!r||!['completed','failed'].includes(r.state)||r.approvalPending||step.phase==='prepared'||step.attemptedAt<current.createdAt||o.scopeState!=='ready'||!o.employeeId||!o.taskId||!o.sessionId)return false;
  const p=JSON.parse(r.output) as unknown;
  strictObject(p,['kind','mode','generationPid','capability','requestSha256','denial','target','delegation','run']);
  if(p.kind!=='aglit-feature-delegation-proof-v1'||!Number.isSafeInteger(p.generationPid)||Number(p.generationPid)<1)return false;
  const member=(raw:unknown)=>{const v=closed(raw,['employeeId','deviceId','publicKeyFingerprint']);if(!id(v.employeeId)||!id(v.employeeId)||typeof v.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(v.deviceId)||!sha(v.publicKeyFingerprint))throw Error('Actual enrolled peer required');return v;};
  const capability=async(raw:unknown)=>{
   const c=closed(raw,['kind','state','reason','observedAt','workspaceId','employeeId','sessionId','source','generationId','generationPid','rosterCount','rosterSha256','eligiblePeers','capabilitySha256']);
   if(c.kind!=='aglit-employee-delegation-capability-v1'||!['available','no-peer'].includes(String(c.state))||!id(c.workspaceId)||c.employeeId!==o.employeeId||c.sessionId!==o.sessionId||c.generationId!==current.generationId||c.generationPid!==p.generationPid||!Number.isSafeInteger(c.observedAt)||Number(c.observedAt)<step.attemptedAt||Math.abs(Number(c.observedAt)-o.checkedAt)>120000||!Array.isArray(c.eligiblePeers)||c.eligiblePeers.length>999||c.rosterCount!==c.eligiblePeers.length+1||!sha(c.rosterSha256)||!sha(c.capabilitySha256))throw Error('Fresh authoritative source squad required');
   const source=member(c.source),peers=c.eligiblePeers.map(member),members=[source,...peers].sort((a,b)=>String(a.employeeId)<String(b.employeeId)?-1:String(a.employeeId)>String(b.employeeId)?1:0);
   if(source.deviceId!==current.deviceId||source.publicKeyFingerprint!==current.deviceFingerprint||['employeeId','deviceId','publicKeyFingerprint'].some(key=>new Set(members.map(m=>m[key])).size!==members.length)||c.state==='no-peer'&&(c.reason!=='no-enrolled-same-team-peer'||peers.length!==0)||c.state==='available'&&(c.reason!=='none'||peers.length===0))throw Error('Canonical original enrollment differs');
   const {observedAt,capabilitySha256,...body}=c;
   if(await digest(body)!==capabilitySha256||await digest(members)!==c.rosterSha256)throw Error('Enrolled capability digest differs');
   return {c,source,peers};
  };
  const {c,source,peers}=await capability(p.capability),negative=p.mode==='no-peer-denial';
  const target=negative?null:member(p.target),targetId=negative?'pipeline-unassigned-'+current.deploymentId:target!.employeeId;
  const args={action:'create',employee_id:targetId,name:'Verify signed peer delegation',description:featureDelegationGoal(current.deploymentId,current.deviceId),parentTaskId:o.taskId,x_aglit_ai_tool_reason:'Verify the existing Pipeline feature workflow',x_aglit_ai_risk_score:0};
  if(!sha(p.requestSha256)||await digest({toolName:'p1_employee',arguments:args})!==p.requestSha256)return false;
  if(negative){
   if(Object.keys(p).length!==6||c.state!=='no-peer'||r.state!=='failed'||r.resultSuccess)return false;
   const d=closed(p.denial,['kind','reason','observedAt','executionId','employeeId','sessionId','targetEmployeeId','requestSha256','admission','capability']),inner=await capability(d.capability);
   return d.kind==='aglit-employee-delegation-denial-v1'&&d.reason==='no-enrolled-same-team-peer'&&d.executionId===step.executionId&&d.employeeId===o.employeeId&&d.sessionId===o.sessionId&&d.targetEmployeeId===targetId&&d.targetEmployeeId!==source.employeeId&&d.requestSha256===p.requestSha256&&d.admission==='no-task-or-run-admitted'&&Number.isSafeInteger(d.observedAt)&&Number(d.observedAt)>=step.attemptedAt&&Number(d.observedAt)<=o.checkedAt+5000&&inner.c.capabilitySha256===c.capabilitySha256;
  }
  if(p.mode!=='signed-peer'||Object.keys(p).length!==8||c.state!=='available'||r.state!=='completed'||!r.resultSuccess||!peers.some(peer=>canonical(peer)===canonical(target)))return false;
  const d=closed(p.delegation,['sourceDeviceId','targetDeviceId','employeeId','originSessionId','employeeTaskId','requestId']),run=closed(p.run,['id','taskId','sessionId','startedAt','finishedAt','status','durableStatus','providerOwnerPresent','activityState','goalSha256','replySha256','replyText','replyAt','tools']);
  const start=typeof run.startedAt==='string'?Date.parse(run.startedAt):NaN,end=typeof run.finishedAt==='string'?Date.parse(run.finishedAt):NaN,reply=typeof run.replyAt==='string'?Date.parse(run.replyAt):NaN;
  if(d.sourceDeviceId!==current.deviceId||d.targetDeviceId!==target!.deviceId||d.employeeId!==target!.employeeId||d.employeeId!==target!.employeeId||d.originSessionId!==o.sessionId||!id(d.employeeTaskId)||d.requestId!==await hash(step.executionId)||run.taskId!==d.employeeTaskId||!id(run.id)||!id(run.sessionId)||!Number.isFinite(start)||!Number.isFinite(end)||!Number.isFinite(reply)||start<step.attemptedAt||end<start||end>o.checkedAt+5000||reply<start||reply>end+5000||run.status!=='succeeded'||run.durableStatus!=='succeeded'||run.providerOwnerPresent!==false||run.activityState!=='available'||typeof run.replyText!=='string'||run.replyText.length>1200||!run.replyText.includes('AGLIT_PIPELINE_DELEGATION_'+current.deploymentId+'_'+current.deviceId)||run.goalSha256!==await hash(args.description)||run.replySha256!==await hash(run.replyText)||!Array.isArray(run.tools)||run.tools.length<1||run.tools.length>5)return false;
  for(const raw of run.tools){const tool=closed(raw,['executionId','toolName','isError','observedAt','summary','summarySha256']),at=typeof tool.observedAt==='string'?Date.parse(tool.observedAt):NaN;if(!id(tool.executionId)||tool.toolName!=='p1_terminal'||tool.isError!==false||!Number.isFinite(at)||at<start||at>end||typeof tool.summary!=='string'||tool.summary.length>1200||tool.summarySha256!==await hash(tool.summary)) return false;const terminal=JSON.parse(tool.summary) as Record<string,unknown>,output=typeof terminal.output==='string'?terminal.output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,''):'';if(!id(terminal.sessionId)||!id(terminal.windowId)||terminal.processStatus!=='idle'||terminal.isProcessRunning!==false||!output.split('\n').includes('AGLIT_PIPELINE_DELEGATION_'+current.deploymentId+'_'+current.deviceId)||!output.split('\n').includes('COMMAND_EXIT_STATUS=0'))return false;}
  return true;
 }catch{return false;}
}
export function delegationGate(r:FeatureRecord|undefined,current:Acceptance,o:FeatureObservation,verified:boolean):Gate {
 const base:Gate={state:'blocked',reason:'record-missing',checkedAt:o.checkedAt,executionIds:[current.steps['delegation-check'].executionId],output:'',exitCode:null};
 if(!r||r.state==='absent')return {...base,reason:o.blockedSteps?.includes('delegation-check')?'feature-check-required':'record-missing'};
 if(r.approvalPending)return {...base,state:'pending',reason:'approval-required'};
 if(r.state==='pending')return {...base,state:'pending',reason:'execution-pending'};
 return {...base,state:verified?'verified':'failed',reason:verified?'none':'evidence-mismatch',output:verified?(r.state==='failed'?'Canonical singleton squad denied the original create before any task/run admission':'Original signed enrolled peer completed the exact terminal task and reply'):''};
}
