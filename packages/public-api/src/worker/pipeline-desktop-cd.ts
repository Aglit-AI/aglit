import type {DurableObjectState} from '@cloudflare/workers-types';
import type {components} from '@aglit-ai/types/generated/public-api-types';
import type {PipelineCommand,PipelineJob} from './pipeline-contract';
import {pipelineTargets} from './pipeline-targets';
import {sourceChangesSupportRuntimeRelease} from '../../../desktop-app/scripts/utils/runtime-source-compatibility.cjs';
import {isReleaseDocumentation} from './pipeline-cd';

type Platform='mac'|'win';
type Policy=components['schemas']['PipelinePolicy'];
type Projection=components['schemas']['PipelineDesktopCdRollout'];
type Binding={deviceId:string;host:string;channel:'canary'|'production'};
type Rollout=Projection & {bindings:Binding[]};
type Hooks={
 read:(id:string)=>PipelineJob|undefined;
 save:(job:PipelineJob)=>void;
 enqueue:(command:PipelineCommand)=>PipelineJob;
 policy:(channel:'canary'|'production')=>Policy;
 builder:(platform:Platform)=>boolean;
 acceptance:(deployment:PipelineJob,release:PipelineJob,deviceId:string)=>string|null;
 installed:(release:PipelineJob,deviceIds:string[])=>boolean;
 closed:(job:PipelineJob)=>boolean;
};
export class DesktopCdConflict extends Error {}
export function changesDesktopDelivery(paths:readonly string[]):boolean{
 return paths.some(p=>!isReleaseDocumentation(p)&&(!p.includes('/')||/^(packages|scripts|patches)\//.test(p)||p.startsWith('assets/icons/')));
}
/** Uses canonical native candidate and device commands; it never creates runtime-only baselines. */
export class PipelineDesktopCd{
 constructor(private ctx:DurableObjectState,private hooks:Hooks){
  ctx.storage.transactionSync(()=>{
  ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS desktop_cd_desired(id INTEGER PRIMARY KEY CHECK(id=1),source TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS desktop_cd_platform_desired(platform TEXT PRIMARY KEY,source TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS desktop_cd_rollouts(platform TEXT PRIMARY KEY,data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS desktop_cd_history(id TEXT PRIMARY KEY,data TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS desktop_cd_verified_history ON desktop_cd_history(json_extract(data,'$.platform'),json_extract(data,'$.state'),json_extract(data,'$.updatedAt') DESC);
   CREATE TABLE IF NOT EXISTS desktop_cd_sequence(platform TEXT PRIMARY KEY,value INTEGER NOT NULL CHECK(value>0));
   CREATE TABLE IF NOT EXISTS desktop_cd_waiting(platform TEXT PRIMARY KEY,reason TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS desktop_cd_source_state(id INTEGER PRIMARY KEY CHECK(id=1),source TEXT NOT NULL,native_revision INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS desktop_cd_source_points(source TEXT PRIMARY KEY,native_revision INTEGER NOT NULL,checked_at INTEGER NOT NULL,pinned INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX IF NOT EXISTS desktop_cd_source_recent ON desktop_cd_source_points(checked_at DESC,source);
   CREATE TABLE IF NOT EXISTS desktop_cd_migrations(id TEXT PRIMARY KEY);
   CREATE TABLE IF NOT EXISTS desktop_cd_deployment_devices(job_id TEXT NOT NULL,device_id TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(job_id,device_id));
   CREATE INDEX IF NOT EXISTS desktop_cd_device_latest ON desktop_cd_deployment_devices(device_id,created_at DESC,job_id DESC);
   CREATE TRIGGER IF NOT EXISTS desktop_cd_devices_insert AFTER INSERT ON jobs
   WHEN json_extract(NEW.data,'$.action') IN ('canary','promote') AND COALESCE(json_extract(NEW.data,'$.deploymentTarget'),'guest-desktop')='guest-desktop' AND NEW.state!='cancelled'
   BEGIN INSERT OR REPLACE INTO desktop_cd_deployment_devices SELECT NEW.id,value,NEW.created_at FROM json_each(NEW.data,'$.deviceIds'); END;
   CREATE TRIGGER IF NOT EXISTS desktop_cd_devices_update AFTER UPDATE ON jobs
   WHEN json_extract(OLD.data,'$.action') IN ('canary','promote') OR json_extract(NEW.data,'$.action') IN ('canary','promote')
   BEGIN
    DELETE FROM desktop_cd_deployment_devices WHERE job_id=NEW.id;
    INSERT OR REPLACE INTO desktop_cd_deployment_devices SELECT NEW.id,value,NEW.created_at FROM json_each(NEW.data,'$.deviceIds')
     WHERE json_extract(NEW.data,'$.action') IN ('canary','promote') AND COALESCE(json_extract(NEW.data,'$.deploymentTarget'),'guest-desktop')='guest-desktop' AND NEW.state!='cancelled';
   END;
   CREATE TRIGGER IF NOT EXISTS desktop_cd_devices_delete AFTER DELETE ON jobs
   BEGIN DELETE FROM desktop_cd_deployment_devices WHERE job_id=OLD.id; END;`);
  if(![...ctx.storage.sql.exec("SELECT id FROM desktop_cd_migrations WHERE id='deployment-devices-v1'")].length){
   ctx.storage.sql.exec(`INSERT OR IGNORE INTO desktop_cd_deployment_devices SELECT jobs.id,device.value,jobs.created_at FROM jobs,json_each(jobs.data,'$.deviceIds') AS device
    WHERE json_extract(jobs.data,'$.action') IN ('canary','promote') AND COALESCE(json_extract(jobs.data,'$.deploymentTarget'),'guest-desktop')='guest-desktop' AND jobs.state!='cancelled'`);
   ctx.storage.sql.exec("INSERT INTO desktop_cd_migrations VALUES ('deployment-devices-v1')");
  }
  });
 }
 desired(platform?:Platform):string|null{if(platform){const row=[...this.ctx.storage.sql.exec<{source:string}>('SELECT source FROM desktop_cd_platform_desired WHERE platform=?',platform)][0];if(row)return row.source;}return [...this.ctx.storage.sql.exec<{source:string}>('SELECT source FROM desktop_cd_desired WHERE id=1')][0]?.source??null;}
 private rollout(platform:Platform):Rollout|undefined{const row=[...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM desktop_cd_rollouts WHERE platform=?',platform)][0];return row?JSON.parse(row.data):undefined;}
 private bindings(platform:Platform,channel:'canary'|'production'):Binding[]{
  return pipelineTargets().filter(t=>t.channel==='canary'||channel==='production').flatMap(t=>t.devices.filter(d=>d.platform===platform).map(d=>{
   if(!d.host||t.channel!=='canary'&&t.channel!=='production')throw new DesktopCdConflict('Original physical host and channel are unavailable');return {deviceId:d.deviceId,host:d.host,channel:t.channel as Binding['channel']};
  })).sort((a,b)=>a.deviceId.localeCompare(b.deviceId));
 }
 private store(r:Rollout){r.updatedAt=Date.now();this.ctx.storage.sql.exec('INSERT INTO desktop_cd_rollouts VALUES (?,?) ON CONFLICT(platform) DO UPDATE SET data=excluded.data',r.platform,JSON.stringify(r));}
 baseline(platform:Platform):string|null{
  const current=this.rollout(platform),row=current?.state==='verified'?undefined:[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM desktop_cd_history WHERE json_extract(data,'$.platform')=? AND json_extract(data,'$.state')='verified' ORDER BY json_extract(data,'$.updatedAt') DESC LIMIT 1",platform)][0];
  const verified=current?.state==='verified'?current:row?JSON.parse(row.data) as Rollout:undefined;
  const release=verified?this.hooks.read(verified.buildJobId):undefined;
  return verified&&release?.state==='succeeded'&&release.build?.receiptDigest&&JSON.stringify(this.bindings(platform,verified.channel))===JSON.stringify(verified.bindings)&&this.hooks.installed(release,verified.bindings.map(b=>b.deviceId))?verified.source:null;
 }
 report(source:string,changed:boolean,comparison?:components['schemas']['PipelineCdChangeReport'],unchanged:Partial<Record<Platform,string>>={}){
  if(comparison?.baseSha&&comparison.baseSha!==source&&comparison.headSha===source&&!comparison.truncated){
   const prior=[...this.ctx.storage.sql.exec<{source:string;native_revision:number}>('SELECT source,native_revision FROM desktop_cd_source_state WHERE id=1')][0];
   let revision=prior?.native_revision??1;
   if(!prior)this.ctx.storage.sql.exec('INSERT OR IGNORE INTO desktop_cd_source_points VALUES (?,?,?,0)',comparison.baseSha,revision,comparison.checkedAt);
   else if(prior.source!==comparison.baseSha)revision++; // Unknown writer gaps require a new native baseline.
   if(!sourceChangesSupportRuntimeRelease(comparison.paths))revision++;
   this.ctx.storage.sql.exec('INSERT OR IGNORE INTO desktop_cd_source_points VALUES (?,?,?,0)',source,revision,comparison.checkedAt);
   this.ctx.storage.sql.exec('INSERT INTO desktop_cd_source_state VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET source=excluded.source,native_revision=excluded.native_revision',source,revision);
   this.ctx.storage.sql.exec('DELETE FROM desktop_cd_source_points WHERE pinned=0 AND source NOT IN (SELECT source FROM desktop_cd_source_points ORDER BY checked_at DESC,source LIMIT 256)');
  }
  if(changed)this.ctx.storage.sql.exec('INSERT INTO desktop_cd_desired VALUES (1,?) ON CONFLICT(id) DO UPDATE SET source=excluded.source',source);
  for(const platform of ['mac','win'] as const){const desired=unchanged[platform]??(changed?source:this.desired(platform));if(desired)this.ctx.storage.sql.exec('INSERT INTO desktop_cd_platform_desired VALUES (?,?) ON CONFLICT(platform) DO UPDATE SET source=excluded.source',platform,desired);}
 }
 private runtimeCompatible(base:string,head:string):boolean{
  const current=[...this.ctx.storage.sql.exec<{native_revision:number}>('SELECT native_revision FROM desktop_cd_source_points WHERE source=?',head)][0];
  const baseline=[...this.ctx.storage.sql.exec<{native_revision:number}>('SELECT native_revision FROM desktop_cd_source_points WHERE source=?',base)][0];
  return current!==undefined&&baseline!==undefined&&baseline.native_revision===current.native_revision;
 }
 private runtimeBaseline(prior:Rollout|undefined,bindings:Binding[],desired:string):PipelineJob|undefined{
  const row=prior&&prior.state!=='verified'?[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM desktop_cd_history WHERE json_extract(data,'$.platform')=? AND json_extract(data,'$.state')='verified' ORDER BY json_extract(data,'$.updatedAt') DESC LIMIT 1",prior.platform)][0]:undefined;
  const verified=prior?.state==='verified'?prior:row?JSON.parse(row.data) as Rollout:undefined;
  if(!verified||JSON.stringify(verified.bindings)!==JSON.stringify(bindings))return;
  const installed=this.hooks.read(verified.buildJobId);
  const baseline=installed?.buildMode==='managed-runtime'?this.hooks.read(installed.baselineReleaseId!):installed;
  if(!installed||!baseline||baseline.action!=='build'||baseline.state!=='succeeded'||baseline.buildMode!=='managed-shell'||!baseline.sha||!baseline.build?.receiptDigest||baseline.build.modes[verified.platform]!=='full'||Object.keys(baseline.build.modes).length!==1||!this.runtimeCompatible(baseline.sha,desired))return;
  if(!this.hooks.installed(installed,bindings.map(b=>b.deviceId)))throw new DesktopCdConflict('Waiting for fresh original-device inventory matching the verified signed runtime baseline');
  this.ctx.storage.sql.exec('UPDATE desktop_cd_source_points SET pinned=1 WHERE source=?',baseline.sha);
  return baseline;
 }
 private policyEnabled(channel:'canary'|'production'){const p=this.hooks.policy(channel);return p.deployEnabled&&p.autoDeployEnabled===true;}
 private canRetry(r:Rollout,source:string,channel:'canary'|'production'){
  const canary=this.hooks.policy('canary'),production=this.hooks.policy('production');
  return r.source!==source||r.channel!==channel||r.state==='failed'&&(r.reason==='Superseded by a newer relevant source; preserve original owners and receipts'||canary.revision>r.canaryPolicyRevision||production.revision>r.productionPolicyRevision);
 }
 blocking(job:PipelineJob):string|null{
  if(!job.desktopCdRolloutId)return null;
  const r=(['mac','win'] as const).map(p=>this.rollout(p)).find(r=>r?.id===job.desktopCdRolloutId);
  if(!r||![r.buildJobId,...r.canaryJobIds,...r.productionJobIds].includes(job.id))return 'Original desktop CD rollout binding is unavailable';
  if(!this.policyEnabled('canary')||r.channel==='production'&&!this.policyEnabled('production'))return 'Guest desktop continuous deployment is disabled for its original scope';
  if(!this.hooks.builder(r.platform))return 'The original native desktop builder is not qualified';
  if(JSON.stringify(this.bindings(r.platform,r.channel))!==JSON.stringify(r.bindings))return 'Original desktop device or physical host bindings changed';
  if(job.state==='queued'&&this.desired(r.platform)!==r.source)return 'A newer relevant desktop source superseded this queued attempt';
  return null;
 }
 status():components['schemas']['PipelineDesktopCdStatus']{
  const canaryEnabled=this.policyEnabled('canary'),productionEnabled=this.policyEnabled('production');
  const platforms=(['mac','win'] as const).map(platform=>({platform,canaryEnabled,productionEnabled,builder:this.hooks.builder(platform)?platform==='mac'?'native-mac' as const:'native-win' as const:'unqualified' as const,
   reason:[...this.ctx.storage.sql.exec<{reason:string}>('SELECT reason FROM desktop_cd_waiting WHERE platform=?',platform)][0]?.reason||(!this.hooks.builder(platform)?platform==='win'?'Native Windows desktop builder qualification is missing. No Windows build is dispatched.':'The canonical Mac build and command connection is not configured.':!canaryEnabled?'Guest desktop Staging automatic deployment is disabled.':!productionEnabled?'Guest desktop Production automatic deployment is disabled.':'')}));
  const rollouts=(['mac','win'] as const).flatMap(platform=>{const r=this.rollout(platform);if(!r)return [];const {bindings,...projection}=r;return [projection];});
  return {desiredSource:this.desired(),platforms,rollouts};
 }
 originalCanary(release:PipelineJob,deviceId:string):PipelineJob|undefined{
  const rollout=(['mac','win'] as const).map(platform=>this.rollout(platform)).find(r=>r!==undefined&&r.id===release.desktopCdRolloutId&&r.buildJobId===release.id);
  if(!rollout||!rollout.bindings.some(b=>b.deviceId===deviceId&&b.channel==='canary'))return undefined;
  const matches=rollout.canaryJobIds.map(id=>this.hooks.read(id)).filter((job):job is PipelineJob=>!!job&&job.action==='canary'&&job.desktopCdRolloutId===rollout.id&&job.releaseId===release.id&&job.sha===rollout.source&&job.deviceIds.length===1&&job.deviceIds[0]===deviceId);
  return matches.length===1?matches[0]:undefined;
 }
 rolloutJobs():PipelineJob[]{
  const ids=(['mac','win'] as const).flatMap(platform=>{const r=this.rollout(platform);return r?[r.buildJobId,...r.canaryJobIds,...r.productionJobIds]:[];}).filter(Boolean);
  if(!ids.length)return [];
  const placeholders=ids.map(()=>'?').join(',');
  return [...this.ctx.storage.sql.exec<{data:string}>(`SELECT data FROM jobs WHERE id IN (${placeholders}) OR json_extract(data,'$.workflowForDeploy') IN (${placeholders}) OR json_extract(data,'$.postDeployForJobId') IN (${placeholders}) ORDER BY created_at DESC LIMIT 160`,...ids,...ids,...ids)].map(row=>JSON.parse(row.data));
 }
 private enqueue(r:Rollout,command:PipelineCommand):PipelineJob{const job=this.hooks.enqueue(command);this.hooks.save({...job,desktopCdRolloutId:r.id});return job;}
 schedule(source:components['schemas']['PipelineSource']|undefined):PipelineJob[]{
  const dispatch:PipelineJob[]=[];
  for(const platform of ['mac','win'] as const){
   if(!this.policyEnabled('canary'))continue;
   const prior=this.rollout(platform);
   if(prior&&!['verified','failed'].includes(prior.state)){this.advance(platform);continue;}
   const desired=this.desired(platform),channel=this.policyEnabled('production')?'production':'canary';
   if(desired&&this.baseline(platform)===desired)continue;
   if(!this.hooks.builder(platform)||!desired||!source||source.checkedAt>Date.now()||Date.now()-source.checkedAt>180000||!source.commits.some(c=>c.sha===desired)||prior&&!this.canRetry(prior,desired,channel))continue;
   try{const admitted=this.ctx.storage.transactionSync(()=>{
    const current=this.rollout(platform),bindings=this.bindings(platform,channel),canary=bindings.filter(b=>b.channel==='canary');
    if(this.desired(platform)!==desired||!this.policyEnabled('canary')||current&&!['verified','failed'].includes(current.state)||current&&!this.canRetry(current,desired,channel)||!canary.length)return;
    const generation=[...this.ctx.storage.sql.exec<{value:number}>('INSERT INTO desktop_cd_sequence VALUES (?,1) ON CONFLICT(platform) DO UPDATE SET value=value+1 RETURNING value',platform)][0].value;
    const r:Rollout={id:'dcd-'+platform+'-'+generation+'-'+desired,platform,channel,source:desired,canaryPolicyRevision:this.hooks.policy('canary').revision,productionPolicyRevision:this.hooks.policy('production').revision,bindings,buildJobId:'',canaryJobIds:[],productionJobIds:[],state:'building',createdAt:Date.now(),updatedAt:Date.now()};
    const baseline=this.runtimeBaseline(current,bindings,desired);
    if(!baseline)this.ctx.storage.sql.exec('UPDATE desktop_cd_source_points SET pinned=1 WHERE source=?',desired);
    const job=this.enqueue(r,{action:'build',requestId:r.id+'-build',sha:desired,deviceId:canary[0].deviceId,platform,...(baseline?{buildMode:'managed-runtime' as const,baselineReleaseId:baseline.id}:{buildMode:'managed-shell' as const}),deploymentTarget:'guest-desktop'});
    r.buildJobId=job.id;if(current)this.ctx.storage.sql.exec('INSERT INTO desktop_cd_history VALUES (?,?)',current.id,JSON.stringify(current));this.store(r);this.ctx.storage.sql.exec('DELETE FROM desktop_cd_waiting WHERE platform=?',platform);return job;
   });if(admitted)dispatch.push(admitted);}catch(error){if(!(error instanceof DesktopCdConflict))throw error;this.ctx.storage.sql.exec('INSERT INTO desktop_cd_waiting VALUES (?,?) ON CONFLICT(platform) DO UPDATE SET reason=excluded.reason',platform,error.message.slice(0,400));}
  }
  return dispatch;
 }
 private advance(platform:Platform){this.ctx.storage.transactionSync(()=>{
  const r=this.rollout(platform);if(!r||['verified','failed'].includes(r.state))return;
  if(this.desired(platform)!==r.source){const jobs=[r.buildJobId,...r.canaryJobIds,...r.productionJobIds].map(id=>this.hooks.read(id));r.state=jobs.every(j=>j&&this.hooks.closed(j))?'failed':'blocked';r.reason='Superseded by a newer relevant source; preserve original owners and receipts';this.store(r);return;}
  const release=this.hooks.read(r.buildJobId),blocked=release?this.blocking(release):'Original native desktop build is unavailable';
  const stop=(reason:string,state:Rollout['state']='blocked')=>{r.state=state;r.reason=reason.slice(0,400);this.store(r);};
  if(blocked){stop(blocked);return;}
  if(!release||['failed','cancelled','uncertain'].includes(release.state)){stop('Preserve original native build outcome: '+(release?.state??'missing'),release&&['failed','cancelled'].includes(release.state)?'failed':'blocked');return;}
  if(release.state!=='succeeded'){r.state='building';delete r.reason;this.store(r);return;}
  if(release.sha!==r.source||release.deploymentTarget!=='guest-desktop'||!['managed-shell','managed-runtime'].includes(release.buildMode??'')||!release.build?.receiptDigest||release.build.modes[platform]!== (release.buildMode==='managed-runtime'?'runtime':'full')||Object.keys(release.build.modes).length!==1){stop('The sealed desktop candidate differs from this original rollout');return;}
  try{
   for(const channel of ['canary','production'] as const){
    if(channel==='production'&&r.channel!=='production')break;
    const jobs=channel==='canary'?r.canaryJobIds:r.productionJobIds;
    for(const binding of r.bindings.filter(b=>b.channel===channel)){
     let deployment=jobs.map(id=>this.hooks.read(id)).find(j=>j?.deviceIds.includes(binding.deviceId));
     if(!deployment){deployment=this.enqueue(r,{action:channel==='canary'?'canary':'promote',requestId:r.id+'-'+channel+'-'+binding.deviceId,releaseId:release.id,deviceId:binding.deviceId,resetPermissions:false,deploymentTarget:'guest-desktop'});jobs.push(deployment.id);this.store(r);}
     if(['failed','cancelled','uncertain'].includes(deployment.state)){stop('Preserve original '+deployment.action+' '+deployment.id+': '+deployment.state,deployment.state==='uncertain'?'blocked':'failed');return;}
     if(deployment.state!=='succeeded'){r.state=channel==='canary'?'canary':'promoting';delete r.reason;this.store(r);return;}
     const gate=this.hooks.acceptance(deployment,release,binding.deviceId);
     if(gate){stop(gate,channel==='canary'?'acceptance':'production-acceptance');return;}
    }
   }
   r.state='verified';delete r.reason;this.store(r);
  }catch(error){if(!(error instanceof DesktopCdConflict))throw error;stop(error.message);}
 });}
}
