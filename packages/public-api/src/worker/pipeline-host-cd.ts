import type {DurableObjectState} from '@cloudflare/workers-types';
import type {components} from '@aglit-ai/types/generated/public-api-types';
import {strictObject,idPattern,type PipelineCommand,type PipelineJob} from './pipeline-contract';
import {pipelineTargets} from './pipeline-targets';
import {verifyHostProducerAdmission,type HostProducerAdmission} from './pipeline-host-producer-admission';
import {isReleaseDocumentation} from './pipeline-cd';

type Platform='mac'|'win';
type Policy=components['schemas']['PipelineHostCdPolicy'];
type Control=components['schemas']['PipelineHostCdControl'];
type Recovery=components['schemas']['PipelineHostCdRecovery'];
type Projection=components['schemas']['PipelineHostCdRollout'];
type Source=components['schemas']['PipelineSource'];
type Binding={deviceId:string;host:string;channel:string};
type Rollout=Projection & {actor:string;admission:HostProducerAdmission;bindings:Binding[]};
type Hooks={
 read:(id:string)=>PipelineJob|undefined;
 enqueue:(command:PipelineCommand,actor:string)=>PipelineJob;
 save:(job:PipelineJob)=>void;
 closed:(job:PipelineJob)=>boolean;
 installed:(release:PipelineJob,deviceIds:string[])=>boolean;
 promotionBlocker:(release:PipelineJob,deviceIds:string[])=>string|null;
 acceptanceBlocker:(deployment:PipelineJob,release:PipelineJob,deviceId:string)=>string|null;
};
export class HostCdConflict extends Error {}
function preserveAttempt(r:Rollout|undefined,p:Policy,source:string,admissionSha256:string):boolean{
 if(!r)return false;
 if(r.state==='failed'&&r.reason==='Superseded by a newer relevant source; preserve original owners and receipts')return false;
 // Only a later, explicit operator policy revision can retry a closed failed
 // build. Observations cannot replay an attempt or replace an active rollout.
 return r.source===source&&r.channel===p.channel&&r.recipeId===p.recipeId&&r.admissionSha256===admissionSha256&&
  (r.state!=='failed'||p.revision<=r.policyRevision);
}
export function parseHostCdControl(value:unknown):Control{
 strictObject(value,['action','requestId','platform','channel','expectedRevision','enabled','recipeId']);
 if(value.action!=='configure-host-cd'||typeof value.requestId!=='string'||!idPattern.test(value.requestId)||
    !['mac','win'].includes(String(value.platform))||!['canary','production'].includes(String(value.channel))||!Number.isSafeInteger(value.expectedRevision)||Number(value.expectedRevision)<0||
    typeof value.enabled!=='boolean'||typeof value.recipeId!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(value.recipeId))throw Error('Invalid host CD policy');
 return value as Control;
}
export function parseHostCdRecovery(value:unknown):Recovery{
 strictObject(value,['action','requestId','platform','rolloutId','originalJobId','replacementJobId']);
 if(value.action!=='adopt-host-cd-deployment'||!['mac','win'].includes(String(value.platform))||
    [value.requestId,value.rolloutId,value.originalJobId,value.replacementJobId].some(v=>typeof v!=='string'||!idPattern.test(v)))throw Error('Invalid original host CD recovery');
 return value as Recovery;
}
export function changesHostDelivery(paths:readonly string[]):boolean{
 // The thin compiler admits only host-app, host-setup-shared and types source.
 // Hosted UI/API and guest-only changes therefore keep the installed host and
 // its original acceptance receipts. Unknown packages remain conservative.
 return paths.some(p=>{
  if(isReleaseDocumentation(p))return false;
  if(/^packages\/(?:pipeline|pipeline-app)\/data\/(?:managed-device-registry|generated-enterprise-workspaces)\.json$/.test(p))return true;
  if(/^packages\/public-api\/src\/worker\/(?:pipeline-targets|team-access-catalog|managed-device-registry-types)\.ts$/.test(p))return true;
  if(/^packages\/(?:public-api|public-api-client|pipeline|pipeline-app|mobile-app|web-app|shared-ui|model-proxy-service)\//.test(p))return false;
  if(/^packages\/desktop-app\//.test(p)&&!/^packages\/desktop-app\/scripts\/(?:gcp-sign-windows\.js|utils\/managed-macos-signing-keychain\.js)$/.test(p))return false;
  if(/^packages\/types\/(?:schema\/public-api\.openapi\.yaml|src\/generated\/public-api-types\.ts)$/.test(p))return false;
  return !p.includes('/')||/^(packages|scripts|patches)\//.test(p)||p.startsWith('assets/icons/');
 });
}

export class PipelineHostCd{
 constructor(private ctx:DurableObjectState,private hooks:Hooks){
  ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS host_cd_policies(platform TEXT PRIMARY KEY,data TEXT NOT NULL,actor TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS host_cd_events(request_id TEXT PRIMARY KEY,actor TEXT NOT NULL,inputs TEXT NOT NULL,result TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS host_cd_desired(id INTEGER PRIMARY KEY CHECK(id=1),source TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS host_cd_platform_desired(platform TEXT PRIMARY KEY CHECK(platform IN ('mac','win')),source TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS host_cd_rollouts(platform TEXT PRIMARY KEY,data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS host_cd_history(id TEXT PRIMARY KEY,data TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS host_cd_verified_history ON host_cd_history(json_extract(data,'$.platform'),json_extract(data,'$.state'),json_extract(data,'$.updatedAt') DESC);
   CREATE TABLE IF NOT EXISTS host_cd_waiting(platform TEXT PRIMARY KEY,reason TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS host_cd_sequence(platform TEXT PRIMARY KEY,value INTEGER NOT NULL CHECK(value>0));`);
 }
 private policyRow(platform:Platform){return [...this.ctx.storage.sql.exec<{data:string;actor:string}>('SELECT data,actor FROM host_cd_policies WHERE platform=?',platform)][0];}
 private policy(platform:Platform):Policy{const r=this.policyRow(platform);return r?JSON.parse(r.data):{platform,channel:'canary',revision:0,enabled:false,recipeId:''};}
 private rollout(platform:Platform):Rollout|undefined{const r=[...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM host_cd_rollouts WHERE platform=?',platform)][0];return r?JSON.parse(r.data):undefined;}
 private bindings(platform:Platform,channel:'canary'|'production'):Binding[]{return pipelineTargets().filter(t=>t.channel==='canary'||channel==='production').flatMap(t=>t.devices.filter(d=>d.platform===platform).map(d=>{if(!d.host)throw new HostCdConflict("Original physical host binding is unavailable");return {deviceId:d.deviceId,host:d.host,channel:t.channel};})).sort((a,b)=>a.deviceId.localeCompare(b.deviceId));}
 private store(r:Rollout){r.updatedAt=Date.now();this.ctx.storage.sql.exec('INSERT INTO host_cd_rollouts VALUES (?,?) ON CONFLICT(platform) DO UPDATE SET data=excluded.data',r.platform,JSON.stringify(r));}
 desired(platform?:Platform):string|null{
  if(platform){const row=[...this.ctx.storage.sql.exec<{source:string}>('SELECT source FROM host_cd_platform_desired WHERE platform=?',platform)][0];if(row)return row.source;}
  return [...this.ctx.storage.sql.exec<{source:string}>('SELECT source FROM host_cd_desired WHERE id=1')][0]?.source??null;
 }
 private verified(platform:Platform):Rollout|undefined{
  const current=this.rollout(platform),row=current?.state==='verified'?undefined:[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM host_cd_history WHERE json_extract(data,'$.platform')=? AND json_extract(data,'$.state')='verified' ORDER BY json_extract(data,'$.updatedAt') DESC LIMIT 1",platform)][0];
  const verified=current?.state==='verified'?current:row?JSON.parse(row.data) as Rollout:undefined;
  const release=verified?this.hooks.read(verified.buildJobId):undefined;
  return verified&&release?.state==='succeeded'&&release.build?.receiptDigest&&JSON.stringify(this.bindings(platform,verified.channel))===JSON.stringify(verified.bindings)&&this.hooks.installed(release,verified.bindings.map(b=>b.deviceId))?verified:undefined;
 }
 baseline(platform:Platform):string|null{return this.verified(platform)?.source??null;}
 report(source:string,changed:boolean,configuredPlatform?:Platform,unchangedBaseline?:string){
  this.ctx.storage.transactionSync(()=>{
   // Keep the last relevant source independently for each native platform.
   for(const platform of ['mac','win'] as const){
    if(configuredPlatform&&configuredPlatform!==platform)continue;
    const previous=this.desired(platform);
    const newRequest=changed&&(!configuredPlatform||configuredPlatform===platform);
    const desired=unchangedBaseline??(newRequest?source:previous);
    if(desired)this.ctx.storage.sql.exec('INSERT INTO host_cd_platform_desired VALUES (?,?) ON CONFLICT(platform) DO UPDATE SET source=excluded.source WHERE host_cd_platform_desired.source!=excluded.source',platform,desired);
   }
   // Retain the public latest actual host/cohort request separately from these
   // platform admission pins and the immutable original deployment receipts.
   if(changed)this.ctx.storage.sql.exec('INSERT INTO host_cd_desired VALUES (1,?) ON CONFLICT(id) DO UPDATE SET source=excluded.source WHERE host_cd_desired.source!=excluded.source',source);
  });
 }
 configure(value:unknown,actor:string):Policy{
  const c=parseHostCdControl(value);return this.ctx.storage.transactionSync(()=>{
   const old=[...this.ctx.storage.sql.exec<{actor:string;inputs:string;result:string}>('SELECT actor,inputs,result FROM host_cd_events WHERE request_id=?',c.requestId)][0];
   if(old){if(old.actor!==actor||old.inputs!==JSON.stringify(c))throw new HostCdConflict('Host CD request belongs to different inputs or operator');return JSON.parse(old.result);}
   const p=this.policy(c.platform),r=this.rollout(c.platform),bindings=this.bindings(c.platform,c.channel);
   if(p.revision!==c.expectedRevision)throw new HostCdConflict('Refresh the host CD policy revision');
   if(p.enabled&&(p.recipeId!==c.recipeId||p.channel!==c.channel))throw new HostCdConflict('Pause host CD before changing its scope or recipe');
   if(c.enabled&&(!bindings.some(b=>b.channel==='canary')||c.channel==='production'&&!bindings.some(b=>b.channel==='production')))throw new HostCdConflict('Original host canary and production cohorts are required for this platform');
   if(r&&!['verified','failed'].includes(r.state)&&(r.recipeId!==c.recipeId||r.channel!==c.channel))throw new HostCdConflict('Preserve the original admitted host rollout and recipe');
   const next:Policy={platform:c.platform,channel:c.channel,revision:p.revision+1,enabled:c.enabled,recipeId:c.recipeId};
   this.ctx.storage.sql.exec('INSERT INTO host_cd_policies VALUES (?,?,?) ON CONFLICT(platform) DO UPDATE SET data=excluded.data,actor=excluded.actor',c.platform,JSON.stringify(next),actor);
   this.ctx.storage.sql.exec('INSERT INTO host_cd_events VALUES (?,?,?,?)',c.requestId,actor,JSON.stringify(c),JSON.stringify(next));return next;
  });
 }
 recover(value:unknown,actor:string):Projection{
  const c=parseHostCdRecovery(value);return this.ctx.storage.transactionSync(()=>{
   const old=[...this.ctx.storage.sql.exec<{actor:string;inputs:string;result:string}>('SELECT actor,inputs,result FROM host_cd_events WHERE request_id=?',c.requestId)][0];
   if(old){if(old.actor!==actor||old.inputs!==JSON.stringify(c))throw new HostCdConflict('Host CD request belongs to different inputs or operator');return JSON.parse(old.result);}
   const r=this.rollout(c.platform),original=this.hooks.read(c.originalJobId),replacement=this.hooks.read(c.replacementJobId);
   if(!r||r.id!==c.rolloutId||r.state==='verified'||!original||!replacement||
      !['failed','cancelled'].includes(original.state)||!['canary','promote'].includes(original.action)||original.hostCdRolloutId!==r.id||original.releaseId!==r.buildJobId||original.sha!==r.source||original.deploymentTarget!=='host-controller'||
      ![...r.canaryJobIds,...r.productionJobIds].includes(original.id)||original.deviceIds.length!==1||
      replacement.id===original.id||replacement.action!==original.action||replacement.state!=='succeeded'||
      replacement.deploymentTarget!=='host-controller'||replacement.releaseId!==r.buildJobId||replacement.sha!==r.source||
      replacement.deviceIds.length!==1||replacement.deviceIds[0]!==original.deviceIds[0]||replacement.createdAt<original.updatedAt||
      replacement.hostCdRolloutId!==undefined||[...r.canaryJobIds,...r.productionJobIds].includes(replacement.id))
    throw new HostCdConflict('An exact closed failed deployment and later successful original-device replacement are required');
   const release=this.hooks.read(r.buildJobId);if(!release)throw new HostCdConflict('Original sealed release is unavailable');
   if(JSON.stringify(this.bindings(r.platform,r.channel))!==JSON.stringify(r.bindings))throw new HostCdConflict('Original physical host bindings changed');
   const blocked=this.hooks.acceptanceBlocker(replacement,release,original.deviceIds[0]);if(blocked)throw new HostCdConflict(blocked);
   // Preserve the failed original, previous rollout and exact operator decision.
   this.ctx.storage.sql.exec('INSERT INTO host_cd_history VALUES (?,?)',r.id+'-recovery-'+c.requestId,JSON.stringify(r));
   if(original.action==='canary')r.canaryJobIds=r.canaryJobIds.map(id=>id===original.id?replacement.id:id);
   else r.productionJobIds=r.productionJobIds.map(id=>id===original.id?replacement.id:id);
   this.hooks.save({...replacement,hostCdRolloutId:r.id});r.state=original.action==='canary'?'acceptance':'production-acceptance';delete r.reason;this.store(r);
   const {actor:owner,admission,bindings,...projection}=r;
   this.ctx.storage.sql.exec('INSERT INTO host_cd_events VALUES (?,?,?,?)',c.requestId,actor,JSON.stringify(c),JSON.stringify(projection));return projection;
  });
 }
 blocking(job:PipelineJob):string|null{
  if(!job.hostCdRolloutId)return null;
  const r=(['mac','win'] as const).map(p=>this.rollout(p)).find(r=>r?.id===job.hostCdRolloutId);
  if(!r||![r.buildJobId,...r.canaryJobIds,...r.productionJobIds].includes(job.id))return 'Original host CD rollout binding is unavailable';
  const p=this.policy(r.platform);
  if(!p.enabled||p.recipeId!==r.recipeId||p.channel!==r.channel)return 'Host continuous deployment is disabled or its recipe changed';
  if(JSON.stringify(this.bindings(r.platform,r.channel))!==JSON.stringify(r.bindings))return 'Original host CD device or physical host bindings changed';
  if(job.state==='queued'&&this.desired(r.platform)!==r.source)return 'A newer relevant host source superseded this queued attempt';
  return null;
 }
 status():components['schemas']['PipelineHostCdStatus']{
  const rollouts=(['mac','win'] as const).flatMap(p=>{const r=this.rollout(p);if(!r)return [];const {actor,admission,bindings,...publicRollout}=r;return [publicRollout];});
  return {policies:(['mac','win'] as const).map(p=>this.policy(p)),desiredSource:this.desired(),rollouts,blockers:[...this.ctx.storage.sql.exec<{platform:Platform;reason:string}>('SELECT platform,reason FROM host_cd_waiting LIMIT 2')]};
 }
 private enqueue(r:Rollout,command:PipelineCommand):PipelineJob{
  const j=this.hooks.enqueue(command,r.actor);this.hooks.save({...j,hostCdRolloutId:r.id});return j;
 }
 private invalid(r:Rollout,reason:string){r.state='blocked';r.reason=reason.slice(0,400);this.store(r);}
 private closedFailure(j:PipelineJob|undefined):string|null{
  if(!j)return 'Original host CD job is unavailable';
  return ['failed','cancelled','uncertain'].includes(j.state)?'Preserve original '+j.action+' '+j.id+': '+j.state+(j.error?' · '+j.error:''):null;
 }
 async schedule(source:Source|undefined):Promise<void>{
  for(const platform of ['mac','win'] as const){
   const p=this.policy(platform);if(!p.enabled)continue;
   const old=this.rollout(platform),desired=this.desired(platform);
   if(old&&!['verified','failed'].includes(old.state)){this.advance(platform);continue;}
   if(desired&&this.baseline(platform)===desired)continue;
   if(!desired||!source||!source.commits.some(c=>c.sha===desired)||source.checkedAt>Date.now()||Date.now()-source.checkedAt>180000)continue;
   const bindings=this.bindings(platform,p.channel),canary=bindings.filter(b=>b.channel==='canary'),production=bindings.filter(b=>b.channel==='production');
   if(!canary.length||p.channel==='production'&&!production.length)continue;
   const matches=source.hostProducers?.filter(s=>s.platform===platform&&s.observedAt===source.checkedAt).flatMap(s=>s.producers).filter(v=>v.sourceCommit===desired&&v.admission?.recipeId===p.recipeId&&bindings.every(b=>v.deviceIds.includes(b.deviceId)))??[];
   if(matches.length!==1){this.ctx.storage.sql.exec('INSERT INTO host_cd_waiting VALUES (?,?) ON CONFLICT(platform) DO UPDATE SET reason=excluded.reason',platform,'One fresh original-target recipe admission is required');continue;}
   const admission=await verifyHostProducerAdmission(matches[0].admission);
   if(preserveAttempt(old,p,desired,admission.admissionSha256))continue;
   try{this.ctx.storage.transactionSync(()=>{
    const current=this.rollout(platform),policy=this.policy(platform);
    if(this.desired(platform)!==desired||policy.revision!==p.revision||!policy.enabled||current&&!['verified','failed'].includes(current.state)||preserveAttempt(current,p,desired,admission.admissionSha256))return;
    const generation=[...this.ctx.storage.sql.exec<{value:number}>('INSERT INTO host_cd_sequence VALUES (?,1) ON CONFLICT(platform) DO UPDATE SET value=value+1 RETURNING value',platform)][0].value;
    const actor=this.policyRow(platform)!.actor,id='hcd-'+platform+'-'+generation+'-'+admission.admissionSha256;
    const r:Rollout={id,platform,channel:p.channel,source:desired,policyRevision:p.revision,recipeId:p.recipeId,admissionSha256:admission.admissionSha256,admission,actor,bindings,canaryDeviceIds:canary.map(b=>b.deviceId),productionDeviceIds:production.map(b=>b.deviceId),state:'building',buildJobId:'',canaryJobIds:[],productionJobIds:[],createdAt:Date.now(),updatedAt:Date.now()};
    const job=this.enqueue(r,{action:'build',buildMode:'native',requestId:id+'-build',sha:desired,deviceId:canary[0].deviceId,deploymentTarget:'host-controller',hostProducerRecipeId:p.recipeId});
    if(job.hostProducerAdmission?.admissionSha256!==admission.admissionSha256)throw new HostCdConflict('Canonical build differs from the frozen host admission');
    r.buildJobId=job.id;if(current){this.ctx.storage.sql.exec('INSERT INTO host_cd_history VALUES (?,?)',current.id,JSON.stringify(current));}this.store(r);this.ctx.storage.sql.exec('DELETE FROM host_cd_waiting WHERE platform=?',platform);
   });}catch(error){if(!(error instanceof HostCdConflict))throw error;this.ctx.storage.sql.exec('INSERT INTO host_cd_waiting VALUES (?,?) ON CONFLICT(platform) DO UPDATE SET reason=excluded.reason',platform,error.message.slice(0,400));}
  }
 }
 private advance(platform:Platform){this.ctx.storage.transactionSync(()=>{
  const r=this.rollout(platform);if(!r||['verified','failed'].includes(r.state))return;
  if(this.desired(platform)!==r.source){
   const jobs=[r.buildJobId,...r.canaryJobIds,...r.productionJobIds].map(id=>this.hooks.read(id));
   r.state=jobs.every(j=>j&&this.hooks.closed(j))?'failed':'blocked';r.reason='Superseded by a newer relevant source; preserve original owners and receipts';this.store(r);return;
  }
  const release=this.hooks.read(r.buildJobId),blocked=release?this.blocking(release):'Original host build is unavailable';
  if(blocked){this.invalid(r,blocked);return;}
  const failure=this.closedFailure(release);if(failure){if(release&&['failed','cancelled'].includes(release.state)){r.state='failed';r.reason=failure;this.store(r);}else this.invalid(r,failure);return;}
  if(release!.state!=='succeeded'){r.state='building';delete r.reason;this.store(r);return;}
  if(release!.deploymentTarget!=='host-controller'||release!.sha!==r.source||!release!.build?.receiptDigest||release!.hostProducerAdmission?.admissionSha256!==r.admissionSha256){this.invalid(r,'Original sealed host build does not match its admitted rollout');return;}
  const verified=this.verified(platform),installed=verified?this.hooks.read(verified.buildJobId)?.build?.hostControllerInstallers?.[platform]:undefined,candidate=release!.build.hostControllerInstallers?.[platform];
  if(verified&&verified.id!==r.id&&!r.canaryJobIds.length&&!r.productionJobIds.length&&JSON.stringify(verified.bindings)===JSON.stringify(r.bindings)&&installed&&candidate&&candidate.installerSha256===installed.installerSha256&&candidate.sourceCommit===installed.sourceCommit&&candidate.installedVersion===installed.installedVersion){
   // The signed cache may admit a later requested source to the exact bytes
   // already accepted on this original cohort. Preserve that actual acceptance.
   if(!this.hooks.closed(release!)){r.state='blocked';r.reason='Unchanged signed installer; waiting for the original build owner to close';this.store(r);return;}
   this.ctx.storage.sql.exec('INSERT INTO host_cd_platform_desired VALUES (?,?) ON CONFLICT(platform) DO UPDATE SET source=excluded.source',platform,verified.source);
   r.state='failed';r.reason='No deployment required: admitted signed installer bytes match the current accepted original-device installation';r.updatedAt=Date.now();this.ctx.storage.sql.exec('INSERT INTO host_cd_history VALUES (?,?)',r.id,JSON.stringify(r));
   this.ctx.storage.sql.exec('UPDATE host_cd_rollouts SET data=? WHERE platform=?',JSON.stringify(verified),platform);return;
  }
  // A newer requested source may follow a completely closed failed rollout or
  // closed canaries that never gained acceptance. Preserve the original jobs;
  // an outstanding native owner or admitted production job still prevents this.
  const deployments=[...r.canaryJobIds,...r.productionJobIds].map(id=>this.hooks.read(id));
  const desired=this.desired(platform);
  const unacceptedCanaries=r.state==='acceptance'&&r.productionJobIds.length===0&&
   deployments.length===r.canaryDeviceIds.length&&deployments.every(j=>j?.action==='canary'&&j.state==='succeeded'&&j.deviceIds.length===1);
  if(desired&&desired!==r.source&&(deployments.some(j=>j&&['failed','cancelled'].includes(j.state))||unacceptedCanaries)&&
     r.canaryDeviceIds.every(deviceId=>deployments.some(j=>j?.action==='canary'&&j.deviceIds.includes(deviceId)))&&
     this.hooks.closed(release!)&&deployments.every(j=>j&&j.hostCdRolloutId===r.id&&j.releaseId===release!.id&&j.sha===r.source&&
       j.deploymentTarget==='host-controller'&&['canary','promote'].includes(j.action)&&this.hooks.closed(j))){
   if(unacceptedCanaries)this.ctx.storage.sql.exec('INSERT INTO host_cd_history VALUES (?,?)',r.id+'-unaccepted-'+desired,JSON.stringify(r));
   r.state='failed';r.reason=unacceptedCanaries?'Closed original canaries were not accepted; a newer requested source may proceed':'Closed failed original rollout preserved; a newer requested source may proceed';this.store(r);return;
  }
  try{
   for(const deviceId of r.canaryDeviceIds){
    if(r.canaryJobIds.some(id=>this.hooks.read(id)?.deviceIds.includes(deviceId)))continue;
    const j=this.enqueue(r,{action:'canary',resetPermissions:false,requestId:r.id+'-canary-'+deviceId,releaseId:release!.id,deviceId,deploymentTarget:'host-controller'});r.canaryJobIds.push(j.id);this.store(r);
   }
   for(const id of r.canaryJobIds){const j=this.hooks.read(id),failure=this.closedFailure(j);if(failure){this.invalid(r,failure);return;}if(j!.state!=='succeeded'){r.state='canary';delete r.reason;this.store(r);return;}}
   if(r.channel==='canary'){
    for(const id of r.canaryJobIds){const deployment=this.hooks.read(id)!;for(const deviceId of deployment.deviceIds){const gate=this.hooks.acceptanceBlocker(deployment,release!,deviceId);if(gate){r.state='acceptance';r.reason=gate;this.store(r);return;}}}
    r.state='verified';delete r.reason;this.store(r);return;
   }
   // Canary freshness is an admission gate. Do not retroactively invalidate
   // already admitted production jobs while observing their actual outcome.
   if(r.productionDeviceIds.some(deviceId=>!r.productionJobIds.some(id=>this.hooks.read(id)?.deviceIds.includes(deviceId)))){
    const gate=this.hooks.promotionBlocker(release!,r.productionDeviceIds);
    if(gate){r.state='acceptance';r.reason=gate;this.store(r);return;}
   }
   for(const deviceId of r.productionDeviceIds){
    if(r.productionJobIds.some(id=>this.hooks.read(id)?.deviceIds.includes(deviceId)))continue;
    const j=this.enqueue(r,{action:'promote',resetPermissions:false,requestId:r.id+'-promote-'+deviceId,releaseId:release!.id,deviceId,deploymentTarget:'host-controller'});r.productionJobIds.push(j.id);this.store(r);
   }
   for(const id of r.productionJobIds){const j=this.hooks.read(id),failure=this.closedFailure(j);if(failure){this.invalid(r,failure);return;}if(j!.state!=='succeeded'){r.state='promoting';delete r.reason;this.store(r);return;}for(const deviceId of j!.deviceIds){const gate=this.hooks.acceptanceBlocker(j!,release!,deviceId);if(gate){r.state='production-acceptance';r.reason=gate;this.store(r);return;}}}
   r.state='verified';delete r.reason;this.store(r);
  }catch(error){if(!(error instanceof HostCdConflict))throw error;this.invalid(r,error.message);}
 });}
}
