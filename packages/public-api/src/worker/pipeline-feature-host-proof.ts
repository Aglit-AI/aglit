import type {DurableObjectState} from '@cloudflare/workers-types';
import type {components} from '@aglit-ai/types/generated/public-api-types';
import type {PipelineJob,PipelineInventory} from './pipeline-contract';
import {refreshGuestUi} from './pipeline-feature-visual-proof';
import {hostDeploymentBlocker,hostVisualSteps} from './pipeline-host-acceptance';
type Acceptance=components['schemas']['PipelineFeatureAcceptance'];
export class PipelineFeatureHostProof {
 constructor(private ctx:DurableObjectState,private read:(id:string)=>PipelineJob|undefined){
  ctx.storage.transactionSync(()=>{
   ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS feature_host_bindings(guest_job_id TEXT NOT NULL,device_id TEXT NOT NULL,host_job_id TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(guest_job_id,device_id,host_job_id));
    CREATE INDEX IF NOT EXISTS feature_host_bindings_latest ON feature_host_bindings(guest_job_id,device_id,created_at DESC,host_job_id DESC);
    CREATE INDEX IF NOT EXISTS feature_host_bindings_owner ON feature_host_bindings(host_job_id);
    CREATE TABLE IF NOT EXISTS host_feature_archive(job_id TEXT NOT NULL,device_id TEXT NOT NULL,guest_job_id TEXT NOT NULL,revision INTEGER NOT NULL,created_at INTEGER NOT NULL,actor TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(job_id,device_id,guest_job_id,revision));
    CREATE TRIGGER IF NOT EXISTS host_feature_archive_delete AFTER DELETE ON jobs BEGIN DELETE FROM host_feature_archive WHERE job_id=OLD.id; END;
    CREATE TABLE IF NOT EXISTS feature_host_migrations(id TEXT PRIMARY KEY);
    CREATE TRIGGER IF NOT EXISTS feature_host_bindings_insert AFTER INSERT ON jobs BEGIN
     INSERT INTO feature_host_bindings SELECT json_extract(value,'$.guestDeploymentId'),key,NEW.id,NEW.created_at FROM json_each(NEW.data,'$.hostAcceptance') WHERE json_extract(NEW.data,'$.deploymentTarget')='host-controller' AND json_extract(value,'$.guestDeploymentId') IS NOT NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS feature_host_bindings_update AFTER UPDATE OF data ON jobs BEGIN
     DELETE FROM feature_host_bindings WHERE host_job_id=NEW.id;
     INSERT INTO feature_host_bindings SELECT json_extract(value,'$.guestDeploymentId'),key,NEW.id,NEW.created_at FROM json_each(NEW.data,'$.hostAcceptance') WHERE json_extract(NEW.data,'$.deploymentTarget')='host-controller' AND json_extract(value,'$.guestDeploymentId') IS NOT NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS feature_host_bindings_delete AFTER DELETE ON jobs BEGIN DELETE FROM feature_host_bindings WHERE host_job_id=OLD.id; END;`);
   if(![...ctx.storage.sql.exec("SELECT id FROM feature_host_migrations WHERE id='original-guest-v1'")].length){
    ctx.storage.sql.exec("INSERT OR IGNORE INTO feature_host_bindings SELECT json_extract(proof.value,'$.guestDeploymentId'),proof.key,jobs.id,jobs.created_at FROM jobs,json_each(jobs.data,'$.hostAcceptance') proof WHERE json_extract(jobs.data,'$.deploymentTarget')='host-controller' AND json_extract(proof.value,'$.guestDeploymentId') IS NOT NULL");
    ctx.storage.sql.exec("INSERT INTO feature_host_migrations VALUES('original-guest-v1')");
   }
  });
 }
 apply(current:Acceptance,guest:PipelineJob,inventory:PipelineInventory|undefined,now=Date.now()):Acceptance {
  const row=[...this.ctx.storage.sql.exec<{host_job_id:string}>('SELECT host_job_id FROM feature_host_bindings WHERE guest_job_id=? AND device_id=? ORDER BY created_at DESC,host_job_id DESC LIMIT 1',guest.id,current.deviceId)][0];
  const host=row?this.read(row.host_job_id):undefined,release=host?.releaseId?this.read(host.releaseId):undefined,check=host?.hostAcceptance?.[current.deviceId];
  const blocked=!host||!release||!check||!current.scope||!check.scope||(Object.keys(current.scope) as (keyof NonNullable<Acceptance['scope']>)[]).some(key=>current.scope![key]!==check.scope![key])?'Review native control for this exact original guest and QA task':hostDeploymentBlocker(host.action as 'canary'|'promote',host,release,guest,inventory,current.deviceId,now);
  const gate:Acceptance['gates']['native-control']={state:blocked?'blocked':'verified',reason:blocked?'visual-review-required':'none',checkedAt:now,executionIds:blocked||!check?[]:hostVisualSteps.map(step=>check.steps[step].executionId),output:blocked??'Current original host control and reconnect reviewed for deployment '+guest.id,exitCode:null};
  const prior=current.gates['native-control'];
  const next=prior.state===gate.state&&prior.reason===gate.reason&&prior.output===gate.output&&JSON.stringify(prior.executionIds)===JSON.stringify(gate.executionIds)?current:{...current,gates:{...current.gates,'native-control':gate}};
  return refreshGuestUi(next,guest,host,release,inventory);
 }
}
