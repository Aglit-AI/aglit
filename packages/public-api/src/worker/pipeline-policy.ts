import {parseHostCdControl,parseHostCdRecovery} from './pipeline-host-cd';
import {parseGuestUiReview} from './pipeline-feature-visual-proof';
import {parseHostControl} from './pipeline-host-acceptance';
import { parseVerifyFeatures } from './pipeline-feature-acceptance';
import type { DurableObjectState } from '@cloudflare/workers-types';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { strictObject, idPattern, type PipelineJob } from './pipeline-contract';
import { pipelineFlows } from './pipeline-catalog';
import { pipelineTargets } from './pipeline-targets';
import { parseAppStorePublication } from './pipeline-mobile-review-intent';
export type Policy = components['schemas']['PipelinePolicy'];
export type Control = components['schemas']['PipelineControlRequest'];
export class PipelinePolicyConflict extends Error {}
export function parseControl(value:unknown):Control {
  if(value&&typeof value==='object'&&(value as {action?:string}).action==='adopt-host-cd-deployment')return parseHostCdRecovery(value);
  if(value&&typeof value==='object'&&(value as {action?:string}).action==='configure-host-cd')return parseHostCdControl(value);
  if(value&&typeof value==='object'&&['verify-host-features','renew-host-features','attempt-host-feature','review-host-features','authorize-host-prompt'].includes(String((value as {action?:string}).action)))return parseHostControl(value);
  if(value&&typeof value==='object'&&(value as {action?:string}).action==='review-guest-ui')return parseGuestUiReview(value);
  if(value&&typeof value==='object'&&(value as {action?:string}).action==='verify-features')return parseVerifyFeatures(value);
  strictObject(value,['action','requestId','flowId','channel','expectedRevision','deployEnabled','rollbackEnabled','autoRollbackEnabled','autoDeployEnabled','appStorePublication','steps','releaseId','stepId','deploymentId','workflowId','reason']);
  if(!['configure','complete-step','bypass-workflow','retry-workflow','bypass-capacity'].includes(String(value.action))||!pipelineFlows.some(f=>f.id===value.flowId)||!['canary','production'].includes(String(value.channel))||
    typeof value.requestId!=='string'||!idPattern.test(value.requestId)||!Number.isSafeInteger(value.expectedRevision)||Number(value.expectedRevision)<0)throw Error('Invalid policy request');
  if(value.action==='configure'){
    strictObject(value,['action','requestId','flowId','channel','expectedRevision','deployEnabled','rollbackEnabled','autoRollbackEnabled','autoDeployEnabled','appStorePublication','steps']);
    if(typeof value.deployEnabled!=='boolean'||typeof value.rollbackEnabled!=='boolean'||!Array.isArray(value.steps)||value.steps.length>10)throw Error('Invalid transition policy');
    if(value.autoRollbackEnabled!==undefined&&typeof value.autoRollbackEnabled!=='boolean'||value.autoRollbackEnabled===true&&(value.flowId!=='desktop'||value.rollbackEnabled!==true))throw Error('Automatic rollback requires Desktop rollbacks to be enabled');
    if(value.autoDeployEnabled!==undefined&&(typeof value.autoDeployEnabled!=='boolean'||value.autoDeployEnabled&&(!value.deployEnabled||value.flowId!=='desktop'&&value.steps.length!==0)))throw Error('Automatic release requires an enabled transition; resource releases require no manual gates');
    parseAppStorePublication(value.appStorePublication,value.flowId,value.channel);
    const ids=new Set<string>();
    for(const step of value.steps){
      strictObject(step,['id','type','label','notBefore']);
      if(typeof step.id!=='string'||!idPattern.test(step.id)||ids.has(step.id)||typeof step.label!=='string'||!step.label.trim()||step.label.length>100)throw Error('Invalid workflow step');ids.add(step.id);
      if(step.type==='not-before'){if(!Number.isSafeInteger(step.notBefore)||Number(step.notBefore)<0||Number(step.notBefore)>8640000000000000)throw Error('Invalid workflow time');}
      else if(step.type==='manual-qa'){strictObject(step,['id','type','label']);}
      else throw Error('Unknown workflow step type');
    }
  }else if(['bypass-workflow','retry-workflow','bypass-capacity'].includes(String(value.action))){
    strictObject(value,['action','requestId','flowId','channel','expectedRevision','deploymentId','workflowId','reason']);
    if(value.flowId!=='desktop'||[value.deploymentId,value.workflowId].some(v=>typeof v!=='string'||!idPattern.test(v))||typeof value.reason!=='string'||!value.reason.trim()||value.reason.length>500)throw Error('Invalid workflow bypass');
  }else{
    strictObject(value,['action','requestId','flowId','channel','expectedRevision','releaseId','stepId']);
    if(typeof value.releaseId!=='string'||!idPattern.test(value.releaseId)||typeof value.stepId!=='string'||!idPattern.test(value.stepId))throw Error('Invalid workflow completion');
  }
  return value as Control;
}
export class PipelinePolicies {
  constructor(private ctx:DurableObjectState){ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS policies (policy_key TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS policy_events (request_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, inputs TEXT NOT NULL, result TEXT NOT NULL, actor TEXT NOT NULL);');}
  read(flowId:Policy['flowId'],channel:Policy['channel']):Policy {
    const row=[...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM policies WHERE policy_key = ?',flowId+':'+channel)][0];
    return row?{autoRollbackEnabled:false,autoDeployEnabled:false,...JSON.parse(row.data)}:{flowId,channel,revision:0,deployEnabled:false,rollbackEnabled:false,autoRollbackEnabled:false,autoDeployEnabled:false,steps:[],approvals:[]};
  }
  all(){return pipelineFlows.flatMap(f=>(['canary','production'] as const).map(c=>this.read(f.id,c)));}
  update(control:Exclude<Control,{action:'review-guest-ui'|'verify-features'|'renew-host-features'|'verify-host-features'|'attempt-host-feature'|'review-host-features'|'authorize-host-prompt'|'configure-host-cd'|'adopt-host-cd-deployment'}>,release:PipelineJob|undefined,actor:string):Policy {
    if(control.action==='bypass-workflow'||control.action==='retry-workflow'||control.action==='bypass-capacity')throw new PipelinePolicyConflict('Workflow bypass belongs to its exact deployment');
    return this.ctx.storage.transactionSync(()=>{
      const old=[...this.ctx.storage.sql.exec<{inputs:string;result:string;actor:string}>('SELECT inputs,result,actor FROM policy_events WHERE request_id = ?',control.requestId)][0];
      if(old){if(old.actor!==actor)throw new PipelinePolicyConflict('Idempotency key belongs to another operator');if(old.inputs!==JSON.stringify(control))throw new PipelinePolicyConflict('Idempotency key belongs to another policy request');return JSON.parse(old.result);}
      const policy=this.read(control.flowId,control.channel);
      if(policy.revision!==control.expectedRevision)throw new PipelinePolicyConflict('Policy changed; refresh before editing');
      if(control.action==='configure'){
        policy.revision++;policy.deployEnabled=control.deployEnabled;policy.rollbackEnabled=control.rollbackEnabled;policy.autoRollbackEnabled=control.autoRollbackEnabled??false;policy.autoDeployEnabled=control.autoDeployEnabled??false;policy.steps=control.steps;policy.approvals=[];
        if(control.appStorePublication!==undefined)policy.appStorePublication=control.appStorePublication;
      }else if(control.action==='complete-step'){
        if(!release||!(release.action==='build'&&release.state==='succeeded'&&release.build?.receiptDigest||release.action==='resource-release'&&release.flowId===control.flowId&&(release.channel===control.channel||release.flowId==='mobile'&&(release.pairedMobileRelease||release.submitForReview))&&release.state==='queued'))throw new PipelinePolicyConflict('Select an immutable successful release');
        if(release.action==='build'&&control.flowId!=='desktop')throw new PipelinePolicyConflict('This release belongs to Desktop; other release adapters are not connected');
        const index=policy.steps.findIndex(s=>s.id===control.stepId&&s.type==='manual-qa');
        if(index<0)throw new PipelinePolicyConflict('Manual workflow step not found');
        if(policy.steps.slice(0,index).some(s=>s.type==='not-before'?Date.now()<s.notBefore:!policy.approvals.some(a=>a.releaseId===control.releaseId&&a.stepId===s.id)))throw new PipelinePolicyConflict('Complete earlier workflow steps first');
        if(!policy.approvals.some(a=>a.releaseId===control.releaseId&&a.stepId===control.stepId))policy.approvals.push({releaseId:control.releaseId,stepId:control.stepId,approvedAt:Date.now(),actor});
        if(policy.approvals.length>200)throw new PipelinePolicyConflict('Workflow approval history is full; create a new policy revision');
      }
      this.ctx.storage.sql.exec('INSERT INTO policies VALUES (?,?) ON CONFLICT(policy_key) DO UPDATE SET data=excluded.data',policy.flowId+':'+policy.channel,JSON.stringify(policy));
      this.ctx.storage.sql.exec('INSERT INTO policy_events VALUES (?,?,?,?,?)',control.requestId,Date.now(),JSON.stringify(control),JSON.stringify(policy),actor);
      return policy;
    });
  }
  blocking(job:Pick<PipelineJob,'action'|'deviceIds'|'releaseId'|'verifyLegacyController'|'flowId'|'channel'|'pairedMobileRelease'|'automaticPublication'|'submitForReview'>):string|null {
    if(['build','inventory','sanity','maintenance'].includes(job.action)||job.action==='reconcile'&&!job.verifyLegacyController)return null;
    const channel=job.action==='resource-release'?job.channel:job.action==='canary'?'canary':job.action==='promote'?'production':pipelineTargets().find(t=>t.devices.some(d=>job.deviceIds.includes(d.deviceId)))?.channel;
    if(channel!=='canary'&&channel!=='production')return 'Unknown transition target';
    const policy=this.read(job.action==='resource-release'?job.flowId!:'desktop',channel);
    if(job.action==='rollback')return policy.rollbackEnabled?null:'Rollbacks disabled for this transition';
    if(!policy.deployEnabled)return 'Deploys disabled for this transition';
    if(job.action==='permission-reset')return null; // Follow-up belongs to an already verified deployment; still honors its deploy kill switch.
    if(job.automaticPublication){const production=this.read('mobile','production');if(!production.deployEnabled||!production.autoDeployEnabled||production.steps.length||production.appStorePublication==='manual')return 'Automatic App Store production publication is disabled or gated';}
    const policies=job.action==='resource-release'&&(job.pairedMobileRelease||job.submitForReview||job.automaticPublication)?[policy,this.read('mobile',channel==='canary'?'production':'canary')]:[policy];
    for(const targetPolicy of policies){
    if(!targetPolicy.deployEnabled)return 'Deploys disabled for a mobile release target';
    for(const step of targetPolicy.steps){
      if(step.type==='not-before'&&Date.now()<step.notBefore)return 'Waiting until '+new Date(step.notBefore).toISOString();
      if(step.type==='manual-qa'&&!targetPolicy.approvals.some(a=>a.stepId===step.id&&a.releaseId===job.releaseId))return 'QA required: '+step.label;
    }
    }
    return null;
  }
}
