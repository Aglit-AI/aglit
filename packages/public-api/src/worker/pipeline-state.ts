import { readPipelineArchive, pipelineArchiveScope, validatePipelineArchiveCursor } from './pipeline-archived-history';
import { readPipelineWorkflowHistory } from './pipeline-workflow-history';
import { installPackagePublicationStorage, coordinatePackagePublication } from './pipeline-package-publication';
import {downloadPlatform,isDownloadResource,parseDownloadProducer,downloadProducerMatches,parseDownloadReceipt,type DownloadProducer} from './pipeline-download-release';
import {parseMobileStores,readMobileStoreObservations,parseStoreReviewNote,withStoreReviewNotes,type StoreReviewNote} from './pipeline-mobile-stores';
import { mobileReviewIntent } from './pipeline-mobile-review-intent';
import { readHostSnapshotJobs } from './pipeline-host-snapshot';
import { pipelineSqlCost } from './pipeline-sql-cost';
import {unmutatedListenerTarget,parseListenerInspection} from './pipeline-listener-inspection';
import {nativeCommandDeviceIds,nativeLocalWindowsCommandSupported,nativePendingQuery} from './pipeline-native-command-routing';
import {parseWindowsDesktopProfile,sameWindowsDesktopProfile,nativeDesktopAdmissionMatches,originalNativeListenerPlatform,validNativeListenerPredecessor,recordNativeListenerPredecessor,nativeCommandScopeMatches,windowsDesktopDevice,windowsDesktopHost,type NativeDesktopQualification} from './pipeline-desktop-qualification';
import { installPipelineJobIndexes } from './pipeline-job-indexes';
import { readRetentionPins } from './pipeline-retention-pins';
import { readPipelineRetentionInputs } from './pipeline-retention-inputs';
import { latestCdJob } from './pipeline-cd-job-query';
import {verifyDelegationEvidence} from './pipeline-feature-delegation-evidence';
import {parseModelProxyStatus} from './pipeline-model-proxy';
import {PipelineDesktopCd,DesktopCdConflict,changesDesktopDelivery} from './pipeline-desktop-cd';
import {PipelineHostCd,HostCdConflict,changesHostDelivery,parseHostCdControl} from './pipeline-host-cd';
import type {components} from '@aglit-ai/types/generated/public-api-types';
import {parseHostProducerAdmission,verifyHostProducerAdmission} from './pipeline-host-producer-admission';
import {createHostAcceptance,parseHostControl,applyHostObservation,reviewHostOutcome,hasNativePromptTarget,hostSteps,hostDeploymentBlocker} from './pipeline-host-acceptance';
import { createAcceptance, acceptanceProjection, parseVerifyFeatures, applyFeatureObservation, parseFeatureObservation, featureSteps, featureNames, extendAcceptancePlan } from './pipeline-feature-acceptance';
import {parseGuestUiReview,reviewGuestUi} from './pipeline-feature-visual-proof';
import {PipelineFeatureHostProof} from './pipeline-feature-host-proof';
import {featureWorkGoal} from './pipeline-feature-product-evidence';
import { PipelineRunnerSockets } from './pipeline-runner-sockets';
import { pipelineWakeChannels } from './pipeline-runner-wake';
import { parseReconciliation, reconciliationOutcome } from './pipeline-recovery';
import { isPipelineOperator } from './pipeline-access';
import { PipelinePolicies, parseControl, PipelinePolicyConflict } from './pipeline-policy';
import { pipelineFlows } from './pipeline-catalog';
import { changedCdResources, cdResourceIds, isMobileCdResource, retainMobileCapabilities, retainPinnedMobileSources, mobileCdRetryAllowed, queuedCdSupersessionRetryAllowed, type CdResourceId } from './pipeline-cd';
import type { DurableObjectState } from '@cloudflare/workers-types';
import { pipelineTargets } from './pipeline-targets';
import registry from '../../../pipeline-app/data/managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';
import { sdkReadinessUnknown, parseHostControllerReceipt, parsePipelineCommand, parseInventory, parseObservation, parseMaintenanceRequest, parseMaintenanceCapacity, parseMaintenanceCompletion, pipelineCleanupCompleted, pipelineIndependentNativeHostBuild, strictObject, idPattern, pipelineOwnedDeviceIds, retainedWorkOnly, type PipelineCommand, type PipelineInventory, type PipelineObservation, type PipelineJob } from './pipeline-contract';
export type PipelineEnv = {
  SCOPED_REMOTE_DEVICES?: import('@cloudflare/workers-types').KVNamespace;
  PIPELINE_DEVICE_SERVICE_READY?: string;
  PIPELINE_STATE?: import('@cloudflare/workers-types').DurableObjectNamespace;
  PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN?: string;
  PIPELINE_INGRESS_TOKEN?: string; PIPELINE_GITHUB_TOKEN?: string; PIPELINE_RUNNER_TOKEN?: string; PIPELINE_BUILD_TOKEN?: string;
};
const repo = 'Aglit-AI/monorepo';
export async function github(env: PipelineEnv, path: string, init: RequestInit = {}) {
  if (!env.PIPELINE_GITHUB_TOKEN) throw new Error('GitHub credential is not configured');
  const response = await fetch('https://api.github.com/repos/' + repo + path, { ...init,
    headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + env.PIPELINE_GITHUB_TOKEN,
      'User-Agent': 'aglit-pipeline', 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error('GitHub request failed (' + response.status + ')');
  return response;
}
class Conflict extends Error {}
// An uploaded TestFlight build can leave its original job uncertain when App
// Store review fails. Keep that job and its artifacts quarantined, but allow a
// distinct source after a fresh read-only check proves the runner is idle and
// either Apple has the old build or local preparation remains without an
// observed Apple build.
// The new job still has to pass its own unused-build preflight before upload.
function priorTestFlightUploadIsQuarantined(job: PipelineJob, nextSha: string, check: PipelineJob | undefined): boolean {
  const proof=check?.reconciliation, resource=proof?.resource;
  return job.action==='resource-release' && job.resourceId==='testflight' &&
    job.state==='uncertain' && job.sha!==nextSha && !job.resourceReceipt &&
    check?.action==='reconcile' && check.state==='succeeded' && check.targetJobId===job.id &&
    proof?.targetJobId===job.id && proof.expectedUpdatedAt===job.updatedAt &&
    proof.outcome==='unknown' && proof.runnerState==='idle' &&
    Number.isSafeInteger(proof.checkedAt) && Date.now()-proof.checkedAt>=0 &&
    Date.now()-proof.checkedAt<120000 && resource?.resourceId==='testflight' &&
    resource.sha===job.sha && (
      resource.storeState==='present' && ['present','unknown'].includes(resource.preparationState) ||
      resource.storeState==='absent' && resource.preparationState==='present');
}
// A stopped web build can retain output without a verifiable publication
// manifest. Preserve its outcome and artifacts, but allow a distinct source
// once a fresh exact-job inspection proves no runner is still publishing it.
function priorWebPublicationInspectionMatches(job: PipelineJob, nextSha: string, check: PipelineJob | undefined): boolean {
  const proof=check?.reconciliation, resource=proof?.resource;
  return job.action==='resource-release' && job.resourceId==='public-worker' &&
    job.state==='uncertain' && job.sha!==nextSha && !job.resourceReceipt &&
    check?.action==='reconcile' && check.state==='succeeded' && check.targetJobId===job.id &&
    proof?.targetJobId===job.id && proof.expectedUpdatedAt===job.updatedAt &&
    proof.outcome==='unknown' && proof.runnerState==='idle' &&
    Number.isSafeInteger(proof.checkedAt) && Date.now()>=proof.checkedAt && resource?.resourceId==='public-worker' &&
    resource.sha===job.sha && resource.publicationState==='unknown' &&
    ['present','unknown'].includes(resource.preparationState);
}
function priorWebPublicationIsQuarantined(job: PipelineJob, nextSha: string, check: PipelineJob | undefined): boolean {
  return priorWebPublicationInspectionMatches(job,nextSha,check)&&Date.now()-check!.reconciliation!.checkedAt<120000;
}
export class PipelineState {
  private sqlCost: ReturnType<typeof pipelineSqlCost>;
  private policies!:PipelinePolicies;
  private hostCd!:PipelineHostCd;
  private desktopCd!:PipelineDesktopCd;
  private featureHostProof!:PipelineFeatureHostProof;
  private runnerSockets!:PipelineRunnerSockets;
  private initialized=false;
  private nativeMacDesktopQualified=false;
  private nativeWindowsDesktopQualified=false;
  private downloadProducer(resource:unknown,source:unknown):DownloadProducer|undefined {
    const platform=downloadPlatform(resource);if(!platform)return;
    const row=[...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM download_producer_observations WHERE platform=? AND adapter_enabled=1',platform)][0];
    const producer=row?JSON.parse(row.data) as DownloadProducer:undefined;
    return downloadProducerMatches(producer,resource,source)?producer:undefined;
  }
  private qualifiedDownloadCaller(resource:unknown,caller:NativeDesktopQualification|undefined):boolean {
    const platform=downloadPlatform(resource);
    return Boolean(caller&&caller.platform===platform&&(platform==='mac'?this.nativeMacDesktopQualified&&this.runnerSockets.matchesQualifiedMacBuild(caller):platform==='win'&&this.nativeWindowsDesktopQualified&&this.runnerSockets.matchesQualifiedWindowsBuild(caller)));
  }
  private hostBuildInspectionPlatform(target:PipelineJob):'mac'|'win'|null {
    const devices=target.deviceIds.map(id=>pipelineTargets().flatMap(t=>t.devices).find(d=>d.deviceId===id));
    if(target.action!=='build'||target.deploymentTarget!=='host-controller'||target.state!=='uncertain'||target.build||target.hostControllerReceipts||!devices.length||devices.some(d=>!d))return null;
    if(this.nativeMacDesktopQualified&&devices.every(d=>d!.platform==='mac'))return 'mac';
    return this.nativeWindowsDesktopQualified&&target.deviceIds.length===1&&target.deviceIds[0]===windowsDesktopDevice?'win':null;
  }
  constructor(private ctx: DurableObjectState, private env: PipelineEnv) {
    this.sqlCost=pipelineSqlCost(ctx);
    this.ctx=ctx=this.sqlCost.ctx;
  }
  /** Preserve existing initialization for active legacy entry points, never for history reads. */
  private initialize() {
    if(this.initialized)return;
    const ctx=this.ctx,env=this.env;
    installPackagePublicationStorage(ctx.storage);
    this.policies=new PipelinePolicies(ctx);
    this.runnerSockets=new PipelineRunnerSockets(ctx, env, (proof,channel,ticket)=>{
      const job=this.read(proof.jobId),build=channel==='builds';
      const stage=[...ctx.storage.sql.exec<{plan_digest:string;ticket:string}>('SELECT plan_digest,ticket FROM listener_stage_handoffs WHERE job_id=? AND kind=?',proof.jobId,build?'build':'commands')][0];
      return nativeDesktopAdmissionMatches(job,stage,proof,channel,ticket);
    });
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS host_producer_master (id INTEGER PRIMARY KEY CHECK(id=1), head_sha TEXT NOT NULL, checked_at INTEGER NOT NULL)');
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS host_producer_observations (platform TEXT PRIMARY KEY, observed_at INTEGER NOT NULL, head_sha TEXT NOT NULL, data TEXT NOT NULL)');
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS download_producer_observations (platform TEXT PRIMARY KEY, observed_at INTEGER NOT NULL, adapter_enabled INTEGER NOT NULL, data TEXT NOT NULL)');
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS cd_cursor (id INTEGER PRIMARY KEY CHECK (id=1), head_sha TEXT NOT NULL, unsupported TEXT NOT NULL); CREATE TABLE IF NOT EXISTS cd_targets (resource_id TEXT PRIMARY KEY, desired_sha TEXT NOT NULL, reported_at INTEGER NOT NULL);');
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS jobs_state_created ON jobs(state, created_at);
      CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created_at DESC);
      CREATE INDEX IF NOT EXISTS jobs_action_created ON jobs(json_extract(data, '$.action'), created_at DESC);
      CREATE INDEX IF NOT EXISTS jobs_listener_platform_created ON jobs(COALESCE(json_extract(data,'$.listenerPlatform'),'mac'),created_at DESC,id DESC) WHERE json_extract(data,'$.listenerUpdateOnly')=1;
      CREATE TABLE IF NOT EXISTS inventory (device_id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS observations (device_id TEXT PRIMARY KEY, checked_at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS health_failures (device_id TEXT PRIMARY KEY, generation_id TEXT NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS maintenance_waiters (job_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS retention_poll_cursor (id INTEGER PRIMARY KEY CHECK(id=1), created_at INTEGER NOT NULL, job_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS maintenance_poll_cursor (id INTEGER PRIMARY KEY CHECK(id=1), created_at INTEGER NOT NULL, job_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS host_feature_waiters (job_id TEXT NOT NULL, device_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(job_id,device_id));
      CREATE TABLE IF NOT EXISTS host_feature_cursor (id INTEGER PRIMARY KEY CHECK(id=1), created_at INTEGER NOT NULL, job_id TEXT NOT NULL, device_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS feature_waiters (job_id TEXT NOT NULL, device_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(job_id,device_id));
      CREATE INDEX IF NOT EXISTS feature_waiters_cursor ON feature_waiters(created_at,job_id,device_id);
      CREATE TABLE IF NOT EXISTS feature_poll_cursor (id INTEGER PRIMARY KEY CHECK(id=1), created_at INTEGER NOT NULL, job_id TEXT NOT NULL, device_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS listener_handoffs (job_id TEXT PRIMARY KEY, ticket TEXT NOT NULL, plan_digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS listener_continuations (parent_job_id TEXT PRIMARY KEY, successor_job_id TEXT NOT NULL UNIQUE, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS listener_stage_handoffs (job_id TEXT NOT NULL, kind TEXT NOT NULL, ticket TEXT NOT NULL, plan_digest TEXT NOT NULL, PRIMARY KEY(job_id,kind));
      CREATE INDEX IF NOT EXISTS host_feature_native_cursor ON host_feature_waiters(device_id,created_at,job_id);
      CREATE INDEX IF NOT EXISTS feature_native_cursor ON feature_waiters(device_id,created_at,job_id);
      CREATE TABLE IF NOT EXISTS feature_holds (device_id TEXT PRIMARY KEY, job_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS feature_leases (job_id TEXT NOT NULL, device_id TEXT NOT NULL, lease TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(job_id,device_id));
      CREATE TABLE IF NOT EXISTS workflow_decisions (request_id TEXT PRIMARY KEY, inputs TEXT NOT NULL, actor TEXT NOT NULL, result TEXT NOT NULL);`);
    installPipelineJobIndexes(ctx.storage);
    this.featureHostProof=new PipelineFeatureHostProof(ctx,id=>this.read(id));
    this.hostCd=new PipelineHostCd(ctx,{
      read:id=>this.read(id),save:job=>this.save(job),
      installed:(release,devices)=>devices.every(id=>{const current=this.featureHostProof.currentHostDeploymentId(id),job=current?this.read(current):undefined,receipt=job?.hostControllerReceipts?.[id],check=job?.hostAcceptance?.[id];return !this.hasActiveJob(other=>!['build','resource-release','inventory','sanity'].includes(other.action),undefined,[id])&&job?.state==='succeeded'&&job.releaseId===release.id&&job.sha===release.sha&&receipt!==undefined&&receipt.installerSha256===release.build?.hostControllerInstallers?.[receipt.platform]?.installerSha256&&check?.releaseId===release.id&&check.releaseReceiptDigest===release.build?.receiptDigest&&!check.ownershipHeld&&Object.values(check.gates).every(gate=>gate.state==='verified');}),
      closed:job=>{
        const now=Date.now();
        if(!['succeeded','failed','cancelled'].includes(job.state)||(job.leaseExpiresAt??0)>=now)return false;
        for(const reference of ['workflowForDeploy','postDeployForJobId']){
          if([...ctx.storage.sql.exec("SELECT 1 FROM jobs WHERE json_extract(data,'$."+reference+"')=? AND (state NOT IN ('succeeded','failed','cancelled') OR COALESCE(json_extract(data,'$.leaseExpiresAt'),0)>=?) LIMIT 1",job.id,now)].length)return false;
        }
        return ![...ctx.storage.sql.exec('SELECT 1 FROM feature_holds WHERE job_id=? UNION ALL SELECT 1 FROM feature_leases WHERE job_id=? AND expires_at>=? LIMIT 1',job.id,job.id,now)].length;
      },
      enqueue:(command,actor)=>{try{return this.command(command,actor,true).job;}catch(error){if(error instanceof Conflict)throw new HostCdConflict(error.message);throw error;}},
      promotionBlocker:(release,devices)=>this.policies.read('desktop','production').deployEnabled?this.hostPromotionBlocking(release,devices):'Production deployments are disabled',
      acceptanceBlocker:(deployment,release,device)=>this.hostDeploymentBlocking(deployment,release,device),
    });
    this.desktopCd=new PipelineDesktopCd(ctx,{
      closed:job=>this.cdJobClosed(job),
      read:id=>this.read(id),save:job=>this.save(job),policy:channel=>this.policies.read('desktop',channel),
      builder:platform=>platform==='mac'?this.nativeMacDesktopQualified:this.nativeWindowsDesktopQualified,
      enqueue:command=>{try{return this.command(command,'pipeline-cd',true).job;}catch(error){if(error instanceof Conflict)throw new DesktopCdConflict(error.message);throw error;}},
      acceptance:(deployment,release,device)=>this.desktopDeploymentBlocking(deployment,release,device),
      installed:(release,devices)=>devices.every(id=>{
        const deployment=this.currentGuestDeployment(id),check=deployment?.featureAcceptance?.[id];
        return !this.hasActiveJob(other=>!['build','resource-release','inventory','sanity'].includes(other.action),undefined,[id])&&deployment?.releaseId===release.id&&deployment.sha===release.sha&&check?.releaseId===release.id&&check.releaseReceiptDigest===release.build?.receiptDigest&&check.sourceCommit===release.sha&&!check.ownershipHeld&&featureNames.every(name=>check.gates[name]?.state==='verified');
      }),
    });
    // Maintain the pending-cleanup projection with every writer, including
    // overlapping older Worker generations. No catalogue hydration per poll.
    ctx.storage.transactionSync(() => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS pipeline_migrations (id TEXT PRIMARY KEY);
        CREATE TRIGGER IF NOT EXISTS maintenance_waiters_insert AFTER INSERT ON jobs
        WHEN NEW.state='succeeded' AND json_extract(NEW.data,'$.action')='maintenance'
        BEGIN
          INSERT OR IGNORE INTO maintenance_waiters
          SELECT NEW.id WHERE EXISTS (
            SELECT 1 FROM json_each(NEW.data,'$.deviceIds') AS device
            WHERE json_extract(NEW.data,'$.maintenance') IS NOT NULL AND
              COALESCE(json_extract(NEW.data,'$.maintenanceCompletion.' || device.value || '.state'),'pending')='pending'
          );
        END;
        CREATE TRIGGER IF NOT EXISTS maintenance_waiters_update AFTER UPDATE ON jobs
        WHEN json_extract(OLD.data,'$.action')='maintenance' OR json_extract(NEW.data,'$.action')='maintenance'
        BEGIN
          DELETE FROM maintenance_waiters WHERE job_id=NEW.id;
          INSERT OR IGNORE INTO maintenance_waiters
          SELECT NEW.id WHERE NEW.state='succeeded' AND json_extract(NEW.data,'$.action')='maintenance' AND EXISTS (
            SELECT 1 FROM json_each(NEW.data,'$.deviceIds') AS device
            WHERE json_extract(NEW.data,'$.maintenance') IS NOT NULL AND
              COALESCE(json_extract(NEW.data,'$.maintenanceCompletion.' || device.value || '.state'),'pending')='pending'
          );
        END;
        CREATE TRIGGER IF NOT EXISTS maintenance_waiters_delete AFTER DELETE ON jobs
        WHEN json_extract(OLD.data,'$.action')='maintenance'
        BEGIN DELETE FROM maintenance_waiters WHERE job_id=OLD.id; END;
      `);
      const migrated = [...ctx.storage.sql.exec<{id:string}>("SELECT id FROM pipeline_migrations WHERE id='maintenance-waiters-v1'")].length;
      if (!migrated) {
        ctx.storage.sql.exec(`INSERT OR IGNORE INTO maintenance_waiters
          SELECT jobs.id FROM jobs WHERE state='succeeded' AND json_extract(data,'$.action')='maintenance'
          AND json_extract(data,'$.maintenance') IS NOT NULL AND EXISTS (
            SELECT 1 FROM json_each(jobs.data,'$.deviceIds') AS device
            WHERE COALESCE(json_extract(jobs.data,'$.maintenanceCompletion.' || device.value || '.state'),'pending')='pending'
          )`);
        ctx.storage.sql.exec("INSERT INTO pipeline_migrations VALUES ('maintenance-waiters-v1')");
      }
    });
    this.initialized=true;
  }
  private read(id: string): PipelineJob | undefined {
    const row = [...this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM jobs WHERE id = ?', id)][0];
    return row ? JSON.parse(row.data) : undefined;
  }
  private save(job: PipelineJob) {
    job.updatedAt = Date.now();
    const data = JSON.stringify(job);
    // Stable identity and state need only a payload write; retain the original
    // UPSERT for inserts, state transitions and immutable-column mismatches.
    const updated = this.ctx.storage.sql.exec<{id:string}>(
      'UPDATE jobs SET data=? WHERE id=? AND request_id=? AND created_at=? AND state=? RETURNING id',
      data, job.id, job.requestId, job.createdAt, job.state);
    if ([...updated].length) return;
    this.ctx.storage.sql.exec('INSERT INTO jobs VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state=excluded.state, data=excluded.data',
      job.id, job.requestId, job.createdAt, job.state, data);
  }
  /** Bounded product snapshot only; never use this page to authorize work. */
  private activeSnapshot(): PipelineJob[] {
    return [...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE state IN ('queued','running','dispatching','uncertain') ORDER BY created_at LIMIT 100")].map(row => JSON.parse(row.data));
  }
  /** Ownership is authoritative beyond the bounded UI snapshot; stop reading on a match. */
  private *activeJobs(action?:PipelineJob['action'],deviceIds?:string[]):Generator<PipelineJob> {
    if(deviceIds&&!deviceIds.length)return;
    let where=action?" AND json_extract(data,'$.action')=?":'';
    const bindings:string[]=action?[action]:[];
    if(deviceIds){
      // Match pipelineOwnedDeviceIds exactly: only uncertain jobs release their
      // reconciled devices. The native predicate still makes the final decision.
      where+=" AND EXISTS(SELECT 1 FROM json_each(jobs.data,'$.deviceIds') owned JOIN json_each(?) target ON target.value=owned.value WHERE COALESCE(json_extract(jobs.data,'$.state'),'')!='uncertain' OR NOT EXISTS(SELECT 1 FROM json_each(jobs.data,'$.reconciledDeviceIds') released WHERE released.value=owned.value))";
      bindings.push(JSON.stringify(deviceIds));
    }
    for(const row of this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE state IN ('queued','running','dispatching','uncertain')"+where+' ORDER BY created_at',...bindings))yield JSON.parse(row.data) as PipelineJob;
  }
  private hasActiveJob(matches:(job:PipelineJob)=>boolean,action?:PipelineJob['action'],deviceIds?:string[]):boolean {
    for(const job of this.activeJobs(action,deviceIds))if(matches(job))return true;
    return false;
  }
  /** Retained and queued jobs cannot satisfy live listener-busy predicates. */
  private *executing():Generator<PipelineJob> {
    for(const row of this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE state IN ('running','dispatching') ORDER BY created_at"))yield JSON.parse(row.data) as PipelineJob;
  }
  private *queued(rollbackFirst=false):Generator<PipelineJob> {
    const order=rollbackFirst?"(json_extract(data,'$.action')='rollback') DESC,created_at":'created_at';
    for(const row of this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE state='queued' ORDER BY "+order))yield JSON.parse(row.data) as PipelineJob;
  }
  private firstQueued(matches:(job:PipelineJob)=>boolean,rollbackFirst=false):PipelineJob|undefined {
    for(const job of this.queued(rollbackFirst))if(matches(job))return job;
    return undefined;
  }
  private hasQueued(): boolean {
    return [...this.ctx.storage.sql.exec("SELECT 1 FROM jobs WHERE state='queued' LIMIT 1")].length > 0;
  }
  private retentionCandidate(job: PipelineJob, hostIntermediates = false): boolean {
    // Failed builds cannot be promoted; preserve uncertain/recent/artifact owners.
    if (job.action !== 'build' || job.state !== 'failed' || job.build || !job.sha ||
        !/^[a-f0-9]{40}$/.test(job.sha) || (hostIntermediates ? job.deploymentTarget !== 'host-controller' : Date.now() - job.updatedAt < 48 * 3600000) ||
        (job.leaseExpiresAt ?? 0) >= Date.now()) return false;
    return true;
  }
  private retentionEligible(job: PipelineJob, hostIntermediates = false): boolean {
    if (!this.retentionCandidate(job,hostIntermediates)) return false;
    const pins = [...this.ctx.storage.sql.exec<{id:string}>(
      "SELECT id FROM jobs WHERE id != ? AND (json_extract(data, '$.releaseId') = ? OR json_extract(data, '$.baselineReleaseId') = ? OR (json_extract(data, '$.sha') = ? AND state IN ('queued','dispatching','running','uncertain')) OR (json_extract(data, '$.sha') = ? AND json_extract(data, '$.build') IS NOT NULL)) LIMIT 1",
      job.id, job.id, job.id, job.sha, job.sha)];
    return pins.length === 0;
  }
  private inventory(id: string): PipelineInventory | undefined {
    const row = [...this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM inventory WHERE device_id = ?', id)][0];
    if(!row)return undefined;
    const value=JSON.parse(row.data) as PipelineInventory;
    if(value.health&&!value.health.sdk)value.health={...value.health,sdk:sdkReadinessUnknown(value.health.checkedAt)};
    return value;
  }
  private workflows(job:PipelineJob):PipelineJob[] {
    const history=[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE json_extract(data, '$.workflowForDeploy') = ? ORDER BY created_at DESC LIMIT 100",job.id)].map(r=>JSON.parse(r.data) as PipelineJob);
    const latest=new Map<string,PipelineJob>();for(const step of history){const key=step.action+':'+step.deviceIds.join(',');if(!latest.has(key))latest.set(key,step);}return [...latest.values()];
  }
  private hostPromotionBlocking(release:PipelineJob,deviceIds:string[]):string|null {
    const teams=pipelineTargets(),devices=teams.flatMap(team=>team.devices);
    const staging=teams.find(team=>team.channel==='canary')!.devices;
    const platforms=new Set(deviceIds.map(id=>devices.find(device=>device.deviceId===id)?.platform));
    if(!platforms.size||platforms.has(undefined)||[...platforms].some(platform=>!staging.some(device=>device.platform===platform)))
      return 'A verified host canary is required for every promotion platform';
    for(const device of staging.filter(device=>platforms.has(device.platform))){
      const row=[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE json_extract(data,'$.action')='canary' AND json_extract(data,'$.deploymentTarget')='host-controller' AND EXISTS (SELECT 1 FROM json_each(jobs.data,'$.deviceIds') WHERE value=?) ORDER BY created_at DESC LIMIT 1",device.deviceId)][0];
      const canary=row?JSON.parse(row.data) as PipelineJob:undefined;
      if([...this.ctx.storage.sql.exec('SELECT 1 FROM feature_holds WHERE device_id=? UNION ALL SELECT 1 FROM feature_leases WHERE device_id=? AND expires_at>? LIMIT 1',device.deviceId,device.deviceId,Date.now())].length)
        return 'Original host canary feature worker remains active: '+device.deviceId;
      if(!canary)return 'Original host canary is unavailable: '+device.deviceId;
      const blocked=this.hostDeploymentBlocking(canary,release,device.deviceId);if(blocked)return blocked;
    }
    return null;
  }
  private currentGuestDeployment(deviceId:string):PipelineJob|undefined {
    const row=[...this.ctx.storage.sql.exec<{data:string}>('SELECT jobs.data FROM desktop_cd_deployment_devices d JOIN jobs ON jobs.id=d.job_id WHERE d.device_id=? ORDER BY d.created_at DESC,d.job_id DESC LIMIT 1',deviceId)][0];
    const job=row?JSON.parse(row.data) as PipelineJob:undefined,inventory=this.inventory(deviceId),result=job?.results?.[deviceId],now=Date.now();
    return job?.state==='succeeded'&&job.deploymentTarget!=='host-controller'&&['canary','promote'].includes(job.action)&&inventory&&inventory.observedAt<=now&&now-inventory.observedAt<=120000&&result?.activeGenerationId===inventory.activeGenerationId&&inventory.generations.some(g=>g.id===result.activeGenerationId&&g.live&&g.gitCommit===job.sha)?job:undefined;
  }
  private hostDeploymentBlocking(deployment:PipelineJob,release:PipelineJob,deviceId:string):string|null {
    if(!['canary','promote'].includes(deployment.action))return 'Original host deployment is unavailable';
    const now=Date.now(),check=deployment.hostAcceptance?.[deviceId];
    const blocked=hostDeploymentBlocker(deployment.action as 'canary'|'promote',deployment,release,check?this.read(check.guestDeploymentId):undefined,this.inventory(deviceId),deviceId,now);
    if(blocked)return blocked;
    if([...this.ctx.storage.sql.exec('SELECT 1 FROM feature_holds WHERE device_id=? UNION ALL SELECT 1 FROM feature_leases WHERE device_id=? AND expires_at>? LIMIT 1',deviceId,deviceId,now)].length)return 'Original host feature worker remains active: '+deviceId;
    const row=[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE json_extract(data,'$.postDeployForJobId')=? AND EXISTS (SELECT 1 FROM json_each(jobs.data,'$.deviceIds') WHERE value=?) ORDER BY created_at DESC LIMIT 1",deployment.id,deviceId)][0];
    const sanity=row?JSON.parse(row.data) as PipelineJob:undefined,result=sanity?.results?.[deviceId],installed=deployment.hostControllerReceipts?.[deviceId];
    const healthAt=result?.health?.healthCheckedAt;
    if(!sanity||sanity.action!=='sanity'||sanity.channel!==(deployment.action==='canary'?'canary':'production')||sanity.state!=='succeeded'||
       !sanity.deviceIds.includes(deviceId)||!installed||sanity.createdAt<installed.checkedAt||
       !check||result?.activeGenerationId!==check.guestGenerationId||
       !result.generations.some(g=>g.id===check.guestGenerationId&&g.live&&g.gitCommit===check.guestSource)||
       result.health?.state!=='healthy'||result.health.activeGenerationId!==check.guestGenerationId||
       !Number.isSafeInteger(healthAt)||healthAt!<installed.checkedAt||healthAt!>now)
      return 'Post-install sanity bound to the original host deployment required: '+deviceId;
    return null;
  }
  private cdJobClosed(job:PipelineJob):boolean{
    const now=Date.now();
    if(!['succeeded','failed','cancelled'].includes(job.state)||(job.leaseExpiresAt??0)>=now)return false;
    for(const reference of ['workflowForDeploy','postDeployForJobId'])if([...this.ctx.storage.sql.exec("SELECT 1 FROM jobs WHERE json_extract(data,'$."+reference+"')=? AND (state NOT IN ('succeeded','failed','cancelled') OR COALESCE(json_extract(data,'$.leaseExpiresAt'),0)>=?) LIMIT 1",job.id,now)].length)return false;
    return ![...this.ctx.storage.sql.exec('SELECT 1 FROM feature_holds WHERE job_id=? UNION ALL SELECT 1 FROM feature_leases WHERE job_id=? AND expires_at>=? LIMIT 1',job.id,job.id,now)].length;
  }
  private cdBlocking(job:PipelineJob):string|null{
    const resource=job.actor==='pipeline-cd'&&job.action==='resource-release'&&!job.listenerUpdateOnly;
    if(resource){const desired=this.cdTargets().find(t=>t.resource_id===job.resourceId)?.desired_sha;if(desired&&desired!==job.sha)return 'A newer relevant resource source superseded this attempt';}
    if(resource||job.state==='queued'&&(job.hostCdRolloutId||job.desktopCdRolloutId)){const master=[...this.ctx.storage.sql.exec<{head_sha:string;checked_at:number}>('SELECT head_sha,checked_at FROM host_producer_master WHERE id=1')][0];if(!master||master.head_sha!==this.cdCursor()?.head_sha||master.checked_at>Date.now()||Date.now()-master.checked_at>180000)return 'A complete fresh current GitHub change report is required before deployment';}
    return this.hostCd.blocking(job)??this.desktopCd.blocking(job);
  }
  private coalesceQueuedCd(){
    // A queued job has no native process. Running/dispatching/uncertain owners,
    // feature work and active maintenance descendants retain their original audit.
    const queued=[...this.queued()];
    for(const job of queued.reverse()){
      const parent=job.workflowForDeploy?this.read(job.workflowForDeploy):undefined;
      const reason=this.cdBlocking(parent?.state==='queued'?parent:job);
      if(!reason?.includes('newer relevant')||(job.leaseExpiresAt??0)>=Date.now())continue;
      const owned=[...this.ctx.storage.sql.exec("SELECT 1 FROM jobs WHERE (json_extract(data,'$.workflowForDeploy')=? OR json_extract(data,'$.postDeployForJobId')=?) AND (state IN ('running','dispatching','uncertain') OR COALESCE(json_extract(data,'$.leaseExpiresAt'),0)>=?) LIMIT 1",job.id,job.id,Date.now())].length||[...this.ctx.storage.sql.exec('SELECT 1 FROM feature_holds WHERE job_id=? UNION ALL SELECT 1 FROM feature_leases WHERE job_id=? AND expires_at>=? LIMIT 1',job.id,job.id,Date.now())].length;
      if(!owned)this.save({...job,state:'cancelled',error:reason});
    }
  }
  private requestGuestAcceptance(job:PipelineJob,release:PipelineJob,deviceId:string,refreshExisting=false){
    const existing=job.featureAcceptance?.[deviceId],current=existing?extendAcceptancePlan(existing):undefined;
    if(current&&current===existing&&!refreshExisting)return;
    const next=current?{...current,requested:true,revision:current.revision+1,updatedAt:Date.now()}:acceptanceProjection({...createAcceptance(job,deviceId,release),requested:true});
    job.featureAcceptance={...job.featureAcceptance,[deviceId]:next};this.save(job);
    this.ctx.storage.sql.exec('INSERT OR IGNORE INTO feature_waiters VALUES (?,?,?)',job.id,deviceId,job.createdAt);
  }
  private desktopDeploymentBlocking(deployment:PipelineJob,release:PipelineJob,deviceId:string):string|null {
    const target=pipelineTargets().flatMap(t=>t.devices).find(d=>d.deviceId===deviceId),result=deployment.results?.[deviceId],installedAt=deployment.desktopCdInstalledAt;
    if(deployment.state!=='succeeded'||deployment.deploymentTarget!=='guest-desktop'||!deployment.desktopCdRolloutId||deployment.releaseId!==release.id||deployment.sha!==release.sha||!release.build?.receiptDigest||deployment.receiptDigest!==release.build.receiptDigest||!target||!installedAt||!result?.activeGenerationId||!result.generations.some(g=>g.id===result.activeGenerationId&&g.live&&g.gitCommit===release.sha))return 'Exact completed native guest installation required: '+deviceId;
    const latest=[...this.ctx.storage.sql.exec<{job_id:string}>('SELECT job_id FROM desktop_cd_deployment_devices WHERE device_id=? ORDER BY created_at DESC,job_id DESC LIMIT 1',deviceId)][0];
    if(latest?.job_id!==deployment.id)return 'A newer original-device desktop rollout needs its own acceptance: '+deviceId;
    const sanityRow=[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE json_extract(data,'$.postDeployForJobId')=? AND EXISTS (SELECT 1 FROM json_each(jobs.data,'$.deviceIds') WHERE value=?) ORDER BY created_at DESC LIMIT 1",deployment.id,deviceId)][0];
    const sanity=sanityRow?JSON.parse(sanityRow.data) as PipelineJob:undefined,healthy=sanity?.results?.[deviceId];
    if(!sanity||sanity.action!=='sanity'||sanity.state!=='succeeded'||sanity.createdAt<installedAt||sanity.channel!==(deployment.action==='canary'?'canary':'production')||healthy?.activeGenerationId!==result.activeGenerationId||!healthy.generations.some(g=>g.id===result.activeGenerationId&&g.live&&g.gitCommit===release.sha)||healthy.health?.state!=='healthy'||healthy.health.activeGenerationId!==result.activeGenerationId)return 'Post-install sanity bound to this desktop deployment required: '+deviceId;
    const inventory=this.inventory(deviceId),now=Date.now();
    if(!inventory||inventory.observedAt>now||now-inventory.observedAt>120000||inventory.activeGenerationId!==result.activeGenerationId||inventory.health?.state!=='healthy')return 'Fresh original guest inventory and matching native health required: '+deviceId;
    this.requestGuestAcceptance(deployment,release,deviceId);
    const check=this.featureHostProof.apply(deployment.featureAcceptance![deviceId],deployment,inventory,now);
    if(check!==deployment.featureAcceptance![deviceId]){deployment.featureAcceptance={...deployment.featureAcceptance,[deviceId]:check};this.save(deployment);}
    if(check.deploymentId!==deployment.id||check.releaseId!==release.id||check.releaseReceiptDigest!==release.build.receiptDigest||check.deviceId!==deviceId||check.physicalHost!==target.host||check.sourceCommit!==release.sha||check.generationId!==result.activeGenerationId||!check.packageSha256)return 'Native feature evidence must match the original sealed desktop installation: '+deviceId;
    if(check.ownershipHeld||[...this.ctx.storage.sql.exec('SELECT 1 FROM feature_holds WHERE device_id=? UNION ALL SELECT 1 FROM feature_leases WHERE device_id=? AND expires_at>? LIMIT 1',deviceId,deviceId,now)].length)return 'Original desktop feature worker remains active: '+deviceId;
    for(const [name,gate]of Object.entries(check.gates))if(gate.state!=='verified')return 'Guest '+name+' acceptance '+gate.state+': '+deviceId;
    return null;
  }
  private workflowBlocking(job:PipelineJob):string|null {
    const hostCdBlocked=this.cdBlocking(job);if(hostCdBlocked)return hostCdBlocked;
    if(job.postDeployForJobId){
      const parent=this.read(job.postDeployForJobId);
      if(parent){const blocked=this.cdBlocking(parent);if(blocked)return blocked;}
      if(job.action!=='sanity'||!parent||!['canary','promote'].includes(parent.action)||
         parent.state!=='succeeded'||
         job.channel!==(parent.action==='canary'?'canary':'production')||
         !job.deviceIds.length||job.deviceIds.some(id=>!parent.deviceIds.includes(id)||
           (parent.deploymentTarget==='host-controller'?!parent.hostControllerReceipts?.[id]||job.createdAt<parent.hostControllerReceipts[id].checkedAt:
            !parent.desktopCdRolloutId||!parent.desktopCdInstalledAt||job.createdAt<parent.desktopCdInstalledAt)))
        return 'Original completed deployment is unavailable for post-install sanity';
    }
    if(job.workflowForDeploy){const parent=this.read(job.workflowForDeploy);if(parent){const blocked=this.cdBlocking(job.state==='running'?{...parent,state:'running'}:parent);if(blocked)return blocked;}if(!parent||parent.state!=='queued')return 'Deployment is no longer waiting for this workflow';const channel=parent.action==='canary'?'canary':'production';if(!this.policies.read('desktop',channel).deployEnabled)return 'Deploys disabled for this transition';return null;}
    // Check before workflow bypasses, and only before the original runner lease
    // admits dispatch. Time alone must not interrupt a serial native installation.
    if(job.action==='promote'&&job.deploymentTarget==='host-controller'&&job.state==='queued'){
      const release=job.releaseId?this.read(job.releaseId):undefined;
      if(!release)return 'Original sealed host release is unavailable';
      const blocked=this.hostPromotionBlocking(release,job.deviceIds);if(blocked)return blocked;
    }
    if(!['canary','promote'].includes(job.action))return null;
    const required=this.workflows(job);
    const hostOnly=job.workflowScope==='native-host-installer';
    if(hostOnly&&(job.deploymentTarget!=='host-controller'||job.hostProducerAdmission?.buildFlavor!=='managed-existing-vm'||job.hostProducerAdmission.sourceCommit!==job.sha||!job.deviceIds.every(id=>job.hostProducerAdmission!.deviceIds.includes(id))))return 'Original native host installer scope differs';
    if(required.length!==job.deviceIds.length*(hostOnly?1:2)||hostOnly&&required.some(step=>step.action!=='sanity'))return 'Automatic workflows have not been prepared';
    for(const step of required){
      if(job.workflowBypasses?.some(b=>b.workflowId===step.id))continue;
      if(step.state==='failed'||step.deviceIds.some(id=>step.maintenanceCompletion?.[id]?.state==='failed'&&!pipelineCleanupCompleted(step,id)))return 'Workflow failed: '+step.action+' · '+step.deviceIds.join(', ');
      if(step.state!=='succeeded'||step.action==='maintenance'&&!step.deviceIds.every(id=>pipelineCleanupCompleted(step,id)))return 'Waiting for workflow: '+step.action;
    }
    // Cleanup completion is historical. Check current guest capacity again at both
    // claim and authorize; native adapters retain their measured action-specific gates.
    const now=Date.now();
    for(const deviceId of job.deviceIds){
      const stored=this.inventory(deviceId)?.computerMetrics;
      const row=[...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM observations WHERE device_id = ?',deviceId)][0];
      const observed=row?(JSON.parse(row.data) as PipelineObservation).computerMetrics:undefined;
      const metrics=observed&&(!stored||observed.sampledAt>stored.sampledAt)?observed:stored;
      if(!metrics||metrics.sampledAt>now||now-metrics.sampledAt>120000||metrics.diskFreeBytes===null||
        !Number.isSafeInteger(metrics.diskFreeBytes)||metrics.diskFreeBytes<0)return 'Waiting for fresh disk capacity: '+deviceId;
    }
    return null;
  }
  private prepareWorkflows(job:PipelineJob){
    if(!['canary','promote'].includes(job.action)||this.workflows(job).length||!this.policies.read('desktop',job.action==='canary'?'canary':'production').deployEnabled)return;
    const channel=job.action==='canary'?'canary':'production';
    const hostOnly=job.deploymentTarget==='host-controller'&&job.hostProducerAdmission?.buildFlavor==='managed-existing-vm'&&job.hostProducerAdmission.sourceCommit===job.sha&&job.deviceIds.every(id=>job.hostProducerAdmission!.deviceIds.includes(id));
    // A shared host installer preserves the guest disk. Keep existing cleanup
    // workflows untouched; only newly prepared native host updates use this scope.
    Object.assign(job,{workflowPolicyRevision:this.policies.read('desktop',channel).revision,workflowScope:hostOnly?'native-host-installer':'guest-runtime'});this.save(job);
    const actions=hostOnly?['sanity'] as const:['maintenance','sanity'] as const;
    for(const deviceId of job.deviceIds)for(const action of actions){
      const command:PipelineCommand={action,requestId:'workflow-'+job.id+'-'+deviceId+'-'+action,channel,deviceId};
      const child:PipelineJob & {command:PipelineCommand}={...command,command,id:crypto.randomUUID(),actor:job.actor,deviceIds:[deviceId],createdAt:Date.now(),updatedAt:Date.now(),state:'queued',workflowForDeploy:job.id,workflowAttempt:1};this.save(child);
    }
  }
  private considerHealthRollback(current:PipelineInventory) {
    const health=current.health;
    if(!current.activeGenerationId||!health||health.state!=='unhealthy'||!health.activeGenerationId||health.generationId!==current.activeGenerationId||health.supervisorPid!==current.supervisorPid||Date.now()-health.checkedAt>120000){
      if(health?.state==='healthy')this.ctx.storage.sql.exec('DELETE FROM health_failures WHERE device_id = ?',current.deviceId);
      return;
    }
    const previous=[...this.ctx.storage.sql.exec<{generation_id:string;first_at:number;last_at:number}>('SELECT generation_id,first_at,last_at FROM health_failures WHERE device_id = ?',current.deviceId)][0];
    const first=previous?.generation_id===current.activeGenerationId&&health.checkedAt-previous.last_at<=120000?previous.first_at:health.checkedAt;
    this.ctx.storage.sql.exec('INSERT INTO health_failures VALUES (?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET generation_id=excluded.generation_id,first_at=excluded.first_at,last_at=excluded.last_at',current.deviceId,current.activeGenerationId,first,health.checkedAt);
    // Distinct supervisor health checks, not repeated transport reads of one failure.
    if(!health.guardedRollback||!previous||first===health.checkedAt||!health.healthCheckedAt||health.healthCheckedAt<=previous.last_at||health.checkedAt-first<5000||current.operationState!=='idle'||current.operationEvidence!=='supervisor-counter'||current.untrackedRuntimeCount!==0)return;
    const channel=pipelineTargets().find(t=>t.devices.some(d=>d.deviceId===current.deviceId))?.channel;
    if(channel!=='canary'&&channel!=='production')return;const policy=this.policies.read('desktop',channel);
    if(!policy.autoRollbackEnabled||!policy.rollbackEnabled)return;
    if(this.hasActiveJob(j=>pipelineOwnedDeviceIds(j).includes(current.deviceId),undefined,[current.deviceId]))return;
    const releases=[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE state='succeeded' ORDER BY created_at DESC LIMIT 100")].map(r=>JSON.parse(r.data) as PipelineJob);
    const release=releases.find(j=>j.deploymentTarget!=='host-controller'&&['canary','promote'].includes(j.action)&&j.deviceIds.includes(current.deviceId));
    const deployed=release?.results?.[current.deviceId];
    if(!release||Date.now()-release.updatedAt>600000||!isPipelineOperator(release.actor)||deployed?.activeGenerationId!==current.activeGenerationId||!current.generations.some(g=>g.id===current.activeGenerationId&&g.gitCommit===release.sha))return;
    // Only the single prior revision retained at the original deployment is admissible.
    const candidates=deployed.generations.filter(g=>g.rollbackAvailable&&g.id!==deployed.activeGenerationId&&current.generations.some(c=>c.id===g.id&&c.rollbackAvailable&&c.gitCommit===g.gitCommit));
    if(candidates.length!==1)return;
    const requestId='health-'+release.id+'-'+current.deviceId;
    const command:PipelineCommand={action:'rollback',force:false,requestId,deviceId:current.deviceId,generationId:candidates[0].id,expectedActiveGenerationId:current.activeGenerationId};
    try{const result=this.command(command,release.actor,true);if(result.created){Object.assign(result.job,{automaticRollbackOf:release.id});this.save(result.job);}}catch(error){if(!(error instanceof Conflict))throw error;}
  }
  private listenerOwner(job:PipelineJob):'mac'|'win'|undefined {
    const platform=originalNativeListenerPlatform(job);if(!platform)return undefined;
    // Legacy, mixed or malformed tickets remain a global owner. A new Mac plan
    // is independent only while the existing original native pair is qualified.
    if([...this.ctx.storage.sql.exec('SELECT 1 FROM listener_handoffs WHERE job_id=? LIMIT 1',job.id)].length)return undefined;
    const stages=[...this.ctx.storage.sql.exec<{kind:string;ticket:string;plan_digest:string}>('SELECT kind,ticket,plan_digest FROM listener_stage_handoffs WHERE job_id=?',job.id)];
    if(!stages.length)return platform==='mac'&&this.nativeMacDesktopQualified&&job.listenerUpdate?.state==='waiting-idle'&&job.listenerUpdate.revision===0&&
      [job.listenerUpdate.oldPid,job.listenerUpdate.newPid,job.listenerUpdate.buildOldPid,job.listenerUpdate.buildNewPid].every(pid=>pid===null)?platform:undefined;
    return (stages.length===1&&['staging-build','handoff-build','build-ready'].includes(job.listenerUpdate!.state)||
      stages.length===2&&['staging','handoff','verified'].includes(job.listenerUpdate!.state))&&
      new Set(stages.map(s=>s.kind)).size===stages.length&&stages.some(s=>s.kind==='build')&&
      stages.every(s=>['build','commands'].includes(s.kind)&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s.ticket)&&/^[a-f0-9]{64}$/.test(s.plan_digest))?platform:undefined;
  }
  private independentMacArtifact(job:PipelineJob,caller:NativeDesktopQualification|undefined):boolean {
    if(!caller||caller.platform!=='mac'||caller.producer!=='managed-shell-v1'||Date.now()<caller.checkedAt||Date.now()-caller.checkedAt>=150000||!this.nativeMacDesktopQualified||
      !this.runnerSockets.matchesQualifiedMacBuild(caller)||job.action!=='build'||job.listenerUpdateOnly||job.listenerInspectionOnly||
      typeof job.sha!=='string'||!/^[a-f0-9]{40}$/.test(job.sha)||job.deviceIds.length!==1||
      !nativeCommandScopeMatches(job.deviceIds,'mac',pipelineTargets().flatMap(team=>team.devices)))return false;
    if(job.deploymentTarget==='host-controller'){
      try{const a=parseHostProducerAdmission(job.hostProducerAdmission);return a.platform==='mac'&&a.buildFlavor==='managed-existing-vm'&&
        a.recipeId===job.hostProducerRecipeId&&a.sourceCommit===job.sha&&job.deviceIds.every(id=>a.deviceIds.includes(id));}catch{return false;}
    }
    // The authenticated original managed-shell producer executes this exact
    // frozen artifact recipe. No install, delta, legacy or implicit recipe.
    try{
      const command=parsePipelineCommand((job as PipelineJob & {command?:PipelineCommand}).command);
      return job.deploymentTarget==='guest-desktop'&&job.buildMode==='managed-shell'&&command.action==='build'&&
        command.deploymentTarget==='guest-desktop'&&command.buildMode==='managed-shell'&&command.sha===job.sha&&command.deviceId===job.deviceIds[0]&&
        (command.platform===undefined||command.platform==='mac');
    }catch{return false;}
  }
  private qualifiedWindowsGuestShell(job:PipelineJob,caller:NativeDesktopQualification|undefined):boolean {
    if(!caller||caller.platform!=='win'||caller.producer!=='managed-shell-v1'||Date.now()<caller.checkedAt||Date.now()-caller.checkedAt>=150000||
      !this.nativeWindowsDesktopQualified||!this.runnerSockets.matchesQualifiedWindowsBuild(caller)||caller.deviceId!==windowsDesktopDevice||caller.physicalHost!==windowsDesktopHost||
      job.action!=='build'||job.listenerUpdateOnly||job.listenerInspectionOnly||job.deploymentTarget!=='guest-desktop'||!['managed-shell','native'].includes(job.buildMode??'')||
      typeof job.sha!=='string'||!/^[a-f0-9]{40}$/.test(job.sha)||job.deviceIds.length!==1||job.deviceIds[0]!==windowsDesktopDevice)return false;
    try{
      const scope=nativeCommandDeviceIds('win',windowsDesktopDevice,pipelineTargets().flatMap(team=>team.devices));
      const command=parsePipelineCommand((job as PipelineJob & {command?:PipelineCommand}).command);
      return scope?.length===1&&scope[0]===job.deviceIds[0]&&command.action==='build'&&command.deploymentTarget==='guest-desktop'&&
        command.buildMode===job.buildMode&&command.sha===job.sha&&command.deviceId===job.deviceIds[0]&&(command.platform===undefined||command.platform==='win');
    }catch{return false;}
  }
  private qualifiedMacGuestArchive(job:PipelineJob,caller:NativeDesktopQualification|undefined):boolean {
    if(!caller||caller.platform!=='mac'||caller.producer!=='managed-shell-v1'||Date.now()<caller.checkedAt||Date.now()-caller.checkedAt>=150000||
      !this.nativeMacDesktopQualified||!this.runnerSockets.matchesQualifiedMacBuild(caller)||job.action!=='build'||job.listenerUpdateOnly||job.listenerInspectionOnly||
      job.deploymentTarget!=='guest-desktop'||job.buildMode!=='native'||typeof job.sha!=='string'||!/^[a-f0-9]{40}$/.test(job.sha)||
      job.deviceIds.length!==1||!nativeCommandScopeMatches(job.deviceIds,'mac',pipelineTargets().flatMap(team=>team.devices)))return false;
    try{
      const command=parsePipelineCommand((job as PipelineJob & {command?:PipelineCommand}).command);
      return command.action==='build'&&command.deploymentTarget==='guest-desktop'&&command.buildMode===job.buildMode&&command.sha===job.sha&&
        command.deviceId===job.deviceIds[0]&&(command.platform===undefined||command.platform==='mac');
    }catch{return false;}
  }
  private listenerFence(owner?:'mac'|'win'):boolean {
    // Historical no-ticket preparation failures never hide a later admitted
    // handoff. This authoritative existence check has no result-page cutoff.
    const conflicts=(job:PipelineJob)=>{const other=owner&&this.listenerOwner(job);return !owner||!other||other===owner;};
    for(const row of this.ctx.storage.sql.exec<{data:string}>("SELECT jobs.data FROM jobs WHERE NOT EXISTS (SELECT 1 FROM listener_continuations c JOIN jobs successor ON successor.id=c.successor_job_id WHERE c.parent_job_id=jobs.id AND json_extract(successor.data,'$.listenerUpdate.state')='verified') AND json_extract(jobs.data,'$.listenerUpdateOnly')=1 AND json_extract(jobs.data,'$.listenerHandoffInspection.kind') IS NULL AND jobs.state NOT IN ('queued','cancelled') AND COALESCE(json_extract(jobs.data,'$.listenerUpdate.state'),'unknown')!='verified' AND (jobs.state IN ('running','dispatching') OR COALESCE(json_extract(jobs.data,'$.listenerUpdate.state'),'unknown')!='waiting-idle' OR EXISTS(SELECT 1 FROM listener_handoffs WHERE job_id=jobs.id) OR EXISTS(SELECT 1 FROM listener_stage_handoffs WHERE job_id=jobs.id))"))if(conflicts(JSON.parse(row.data) as PipelineJob))return true;
    for(const row of this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE state='queued' AND json_extract(data,'$.listenerUpdateOnly')=1 AND COALESCE(json_extract(data,'$.listenerUpdate.state'),'unknown')!='verified'")){
      const job=JSON.parse(row.data) as PipelineJob;if(!this.policies.blocking(job)&&conflicts(job))return true;
    }
    return false;
  }
  private listenerContinuation(command:PipelineCommand):PipelineJob['listenerContinuation'] {
    if(command.action!=='resource-release'||!command.continueListenerJobId)return undefined;
    const parent=this.read(command.continueListenerJobId),u=parent?.listenerUpdate;
    const detached=command.listenerPlatform==='win'&&parent?.listenerPlatform==='win'&&u?.version===3&&parent.state==='failed'&&parent.listenerHandoffInspection?.kind==='aglit-windows-listener-handoff-detached-v1';
    if(!parent||parent.action!=='resource-release'||parent.resourceId!=='public-worker'||!parent.listenerUpdateOnly||parent.listenerContinuation||parent.updatedAt!==command.expectedListenerUpdatedAt||(parent.leaseExpiresAt??0)>=Date.now()||parent.sha===command.sha||u?.oldPid!==null||u.newPid!==null||u.newBirthDigest!==null||!(detached?u.state==='handoff-build'&&u.revision===2&&u.buildOldPid===parent.listenerHandoffInspection!.oldPid&&u.buildNewPid===null&&u.buildBirthDigest===null:command.listenerPlatform===undefined&&parent.listenerPlatform===undefined&&parent.state==='uncertain'&&u.version===2&&u.state==='build-ready'&&u.revision===3&&u.buildNewPid&&u.buildBirthDigest))throw new Conflict('Exact expired listener predecessor checkpoint required');
    const stages=[...this.ctx.storage.sql.exec<{kind:string;plan_digest:string}>('SELECT kind,plan_digest FROM listener_stage_handoffs WHERE job_id=?',parent.id)];
    if(stages.length!==1||stages[0].kind!=='build'||!/^[a-f0-9]{64}$/.test(stages[0].plan_digest)||[...this.ctx.storage.sql.exec('SELECT 1 FROM listener_handoffs WHERE job_id=? UNION ALL SELECT 1 FROM listener_continuations WHERE parent_job_id=? OR successor_job_id=? LIMIT 1',parent.id,parent.id,parent.id)].length)throw new Conflict('Partial listener checkpoint already continued or commands stage has an owner');
    const master=[...this.ctx.storage.sql.exec<{head_sha:string;checked_at:number}>('SELECT head_sha,checked_at FROM host_producer_master WHERE id=1')][0];
    if(!master||master.head_sha!==command.sha||Date.now()<master.checked_at||Date.now()-master.checked_at>120000)throw new Conflict('Fresh exact master source required for listener continuation');
    return {parentJobId:parent.id,parentUpdatedAt:parent.updatedAt,parentSource:parent.sha!,parentBuildPid:detached?parent.listenerHandoffInspection!.oldPid:u.buildNewPid!,parentBuildBirthDigest:detached?parent.listenerHandoffInspection!.oldBirthDigest:u.buildBirthDigest!,parentBuildPlanDigest:stages[0].plan_digest,continuedAt:Date.now(),...(detached?{kind:'windows-detached-original-v1' as const,parentInspection:parent.listenerHandoffInspection!}:{})};
  }
  private assertContinuationParent(job:PipelineJob):void {
    const c=job.listenerContinuation;if(!c)return;
    const parent=this.read(c.parentJobId),u=parent?.listenerUpdate;
    const link=[...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM listener_continuations WHERE parent_job_id=? AND successor_job_id=?',c.parentJobId,job.id)][0];
    const stages=[...this.ctx.storage.sql.exec<{kind:string;plan_digest:string}>('SELECT kind,plan_digest FROM listener_stage_handoffs WHERE job_id=?',c.parentJobId)];
    const detached=c.kind==='windows-detached-original-v1';
    if(!link||link.data!==JSON.stringify(c)||!parent||parent.updatedAt!==c.parentUpdatedAt||parent.sha!==c.parentSource||stages.length!==1||stages[0].kind!=='build'||stages[0].plan_digest!==c.parentBuildPlanDigest||!(detached?job.listenerPlatform==='win'&&parent.listenerPlatform==='win'&&parent.state==='failed'&&u?.version===3&&u.state==='handoff-build'&&u.revision===2&&u.buildOldPid===c.parentBuildPid&&u.buildNewPid===null&&u.buildBirthDigest===null&&parent.listenerHandoffInspection?.kind==='aglit-windows-listener-handoff-detached-v1'&&JSON.stringify(parent.listenerHandoffInspection)===JSON.stringify(c.parentInspection)&&c.parentInspection?.oldPid===c.parentBuildPid&&c.parentInspection?.oldBirthDigest===c.parentBuildBirthDigest:parent.state==='uncertain'&&u?.version===2&&u.state==='build-ready'&&u.revision===3&&u.buildNewPid===c.parentBuildPid&&u.buildBirthDigest===c.parentBuildBirthDigest))throw new Conflict('Original listener predecessor checkpoint changed');
  }
  private continuedListenerVerified(parentJobId:string):boolean {
    return [...this.ctx.storage.sql.exec("SELECT 1 FROM listener_continuations c JOIN jobs successor ON successor.id=c.successor_job_id WHERE c.parent_job_id=? AND json_extract(successor.data,'$.listenerUpdate.state')='verified' LIMIT 1",parentJobId)].length>0;
  }
  private unresolvedListenerHandoff(excludeJobId:string,continuationParentId='',owner?:'mac'|'win'):boolean {
    for(const row of this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE jobs.id!=? AND jobs.id!=? AND json_extract(jobs.data,'$.listenerHandoffInspection.kind') IS NULL AND COALESCE(json_extract(jobs.data,'$.listenerUpdate.state'),'unknown')!='verified' AND NOT EXISTS (SELECT 1 FROM listener_continuations c JOIN jobs successor ON successor.id=c.successor_job_id WHERE c.parent_job_id=jobs.id AND json_extract(successor.data,'$.listenerUpdate.state')='verified') AND (EXISTS(SELECT 1 FROM listener_handoffs h WHERE h.job_id=jobs.id) OR EXISTS(SELECT 1 FROM listener_stage_handoffs h WHERE h.job_id=jobs.id))",excludeJobId,continuationParentId)){
      const other=this.listenerOwner(JSON.parse(row.data) as PipelineJob);if(!owner||!other||other===owner)return true;
    }
    return false;
  }
  private listenerInspectionStage(target:PipelineJob|undefined,expectedUpdatedAt:number):{ticket:string;plan_digest:string} {
    if(!unmutatedListenerTarget(target,expectedUpdatedAt))throw new Conflict('Exact expired unchanged-candidate listener attempt required');
    const stages=[...this.ctx.storage.sql.exec<{kind:string;ticket:string;plan_digest:string}>('SELECT kind,ticket,plan_digest FROM listener_stage_handoffs WHERE job_id=?',target.id)];
    if(stages.length!==1||stages[0].kind!=='build'||!/^[a-f0-9]{64}$/.test(stages[0].plan_digest)||[...this.ctx.storage.sql.exec('SELECT 1 FROM listener_handoffs WHERE job_id=? UNION ALL SELECT 1 FROM listener_continuations WHERE parent_job_id=? OR successor_job_id=? LIMIT 1',target.id,target.id,target.id)].length)throw new Conflict('Original listener stage acquired another owner');
    return stages[0];
  }
  private listenerBusy(listener:PipelineJob):string|null {
    // Uncertain device deployments stay quarantined; they are not live listener work.
    // Native handoff separately proves both original listeners are childless.
    const update=listener.listenerUpdate;
    const platform=listener.listenerPlatform==='win'&&update?.version===3&&update.deviceId===windowsDesktopDevice&&update.physicalHost===windowsDesktopHost?'win':listener.listenerPlatform===undefined&&update?.version===2&&update.deviceId==='6274c588cc041450'&&update.physicalHost==='allens-macbook-pro.tailnet.ts.net'?'mac':null;
    const other=platform==='mac'?'win':'mac',targets=platform?pipelineTargets().flatMap(team=>team.devices):[];
    const independentBuild=(job:PipelineJob)=>{
      if(!platform||job.action!=='build'||job.listenerUpdateOnly||typeof job.sha!=='string'||!/^[a-f0-9]{40}$/.test(job.sha)||new Set(job.deviceIds).size!==job.deviceIds.length||!nativeCommandScopeMatches(job.deviceIds,other,targets))return false;
      if(job.hostProducerAdmission===undefined)return job.deploymentTarget===undefined||job.deploymentTarget==='guest-desktop';
      if(job.deploymentTarget!=='host-controller')return false;
      try{
        const admission=parseHostProducerAdmission(job.hostProducerAdmission);
        return admission.platform===other&&admission.sourceCommit===job.sha&&job.deviceIds.every(id=>admission.deviceIds.includes(id));
      }catch{return false;}
    };
    for(const j of this.executing()){
      if(['running','dispatching'].includes(j.state)&&!['build','resource-release'].includes(j.action)&&!(j.action==='reconcile'&&j.reconciliationTargetAction==='resource-release'))return 'original-command-busy';
      // Opposite-platform artifacts use the other original native listener. Local
      // PID/childless handoff proofs still protect the listener being replaced.
      if(!j.listenerUpdateOnly&&['running','dispatching'].includes(j.state)&&['build','resource-release'].includes(j.action)&&!independentBuild(j))return 'original-command-busy';
    }
    if([...this.ctx.storage.sql.exec('SELECT 1 FROM feature_holds LIMIT 1')].length||[...this.ctx.storage.sql.exec('SELECT 1 FROM feature_leases WHERE expires_at>? LIMIT 1',Date.now())].length)return 'original-feature-busy';
    return null;
  }
  private freezeHostProducer(command:PipelineCommand,deviceIds:string[]):Pick<PipelineJob,'hostProducerAdmission'|'hostProducerObservedAt'>{
    if(command.action!=='build'||command.hostProducerRecipeId===undefined)return {};
    if(command.deploymentTarget!=='host-controller'||!this.env.PIPELINE_BUILD_TOKEN)throw new Conflict('Native host recipe build credential required');
    const target=pipelineTargets().flatMap(t=>t.devices).find(d=>d.deviceId===command.deviceId);
    if(!target||(target.platform!=='mac'&&target.platform!=='win'))throw new Conflict('Original native host target required');
    const row=[...this.ctx.storage.sql.exec<{observed_at:number;head_sha:string;data:string}>('SELECT observed_at,head_sha,data FROM host_producer_observations WHERE platform=?',target.platform)][0];
    const master=[...this.ctx.storage.sql.exec<{head_sha:string;checked_at:number}>('SELECT head_sha,checked_at FROM host_producer_master WHERE id=1')][0];
    if(!master||master.head_sha!==command.sha&&this.hostCd.desired(target.platform)!==command.sha||Date.now()<master.checked_at||Date.now()-master.checked_at>120000||!row||row.head_sha!==master.head_sha||Date.now()<row.observed_at||Date.now()-row.observed_at>120000)throw new Conflict('Fresh exact master host admission required');
    const summary=JSON.parse(row.data) as components['schemas']['PipelineHostProducerSummary'];
    const matches=summary.producers.filter(p=>p.admission?.recipeId===command.hostProducerRecipeId&&p.sourceCommit===command.sha&&p.platform===target.platform&&deviceIds.every(id=>p.deviceIds.includes(id)));
    if(matches.length!==1)throw new Conflict('One explicit original-target native host admission required');
    const admission=parseHostProducerAdmission(matches[0].admission);
    return {hostProducerAdmission:admission,hostProducerObservedAt:row.observed_at};
  }
  private command(command: PipelineCommand, actor: string, inTransaction = false): { job: PipelineJob; created: boolean } {
    const apply = () => {
      const existing = [...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM jobs WHERE request_id = ?', command.requestId)][0];
      if (existing) {
        const job = JSON.parse(existing.data) as PipelineJob;
        if (job.actor !== actor) throw new Conflict('Idempotency key belongs to another operator');
        if (JSON.stringify((job as PipelineJob & { command: PipelineCommand }).command) !== JSON.stringify(command)) throw new Conflict('Idempotency key belongs to different inputs');
        return { job, created:false };
      }
      if(command.action==='resource-release'){
        const downloadProducer=isDownloadResource(command.resourceId)?this.downloadProducer(command.resourceId,command.sha):undefined;
        if(isDownloadResource(command.resourceId)&&!downloadProducer)throw new Conflict('Fresh original native customer download producer required');
        const listenerContinuation=this.listenerContinuation(command);
        const listenerOwner=command.listenerUpdateOnly&&command.listenerPlatform===undefined&&this.nativeMacDesktopQualified?'mac':undefined;
        const policy=this.policies.read(command.flowId,command.channel);
        if(!policy.deployEnabled)throw new Conflict('Deploys disabled for this transition');
        if(command.automaticPublication){const production=this.policies.read('mobile','production');if(!production.deployEnabled||!production.autoDeployEnabled||production.steps.length||production.appStorePublication==='manual')throw new Conflict('Automatic App Store production publication is disabled or gated');}
        if(command.submitForReview&&!this.policies.read('mobile','production').deployEnabled)throw new Conflict('App Store review submission requires enabled mobile Production');
        if(command.pairedMobileRelease&&!this.policies.read('mobile',command.channel==='canary'?'production':'canary').deployEnabled)throw new Conflict('Deploys disabled for a mobile release target');
        if(this.hasActiveJob(j=>{
          if(j.action!=='resource-release'||j.resourceId!==command.resourceId||j.id===listenerContinuation?.parentJobId)return false;
          // A listener handoff owns the command listener, not Worker publication.
          // Keep both outcomes exclusive within their own operation without
          // releasing or reinterpreting the original publication quarantine.
          if(Boolean(j.listenerUpdateOnly)!==Boolean(command.listenerUpdateOnly))return false;
          if(command.listenerUpdateOnly){
            if(j.listenerUpdate?.state==='verified'||this.continuedListenerVerified(j.id))return false;
            // An expired preparation with no native ticket never obtained
            // selector authority. Keep its failed/unknown history, as the
            // listener fence already does, without blocking a fresh attempt.
            const update=j.listenerUpdate;
            if(j.state==='uncertain'&&Number.isSafeInteger(j.leaseExpiresAt)&&j.leaseExpiresAt!<Date.now()&&
              update?.state==='waiting-idle'&&update.revision===0&&
              [update.oldPid,update.newPid,update.buildOldPid,update.buildNewPid].every(pid=>pid===null)&&
              ![...this.ctx.storage.sql.exec('SELECT 1 FROM listener_handoffs WHERE job_id=? UNION ALL SELECT 1 FROM listener_stage_handoffs WHERE job_id=? LIMIT 1',j.id,j.id)].length)return false;
            const other=this.listenerOwner(j);if(listenerOwner&&other&&listenerOwner!==other)return false;
          }
          if(command.resourceId==='public-worker'&&!command.listenerUpdateOnly){
            const row=[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE json_extract(data, '$.action')='reconcile' AND json_extract(data, '$.targetJobId')=? ORDER BY created_at DESC LIMIT 1",j.id)][0];
            return !priorWebPublicationIsQuarantined(j,command.sha,row&&JSON.parse(row.data) as PipelineJob);
          }
          if(command.resourceId!=='testflight'||command.compileOnly||command.resumeFromJobId)return true;
          const row=[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE json_extract(data, '$.action')='reconcile' AND json_extract(data, '$.targetJobId')=? ORDER BY created_at DESC LIMIT 1",j.id)][0];
          return !priorTestFlightUploadIsQuarantined(j,command.sha,row&&JSON.parse(row.data) as PipelineJob);
        },'resource-release'))throw new Conflict('A release already owns this resource');
        if(command.resourceId==='testflight'&&!command.resumeFromJobId&&[...this.ctx.storage.sql.exec<{id:string}>("SELECT id FROM jobs WHERE state='failed' AND json_extract(data, '$.resourceId')='testflight' AND json_extract(data, '$.reconciliation.resource.preparationState')='unsigned' AND NOT EXISTS (SELECT 1 FROM jobs resumed WHERE (json_extract(resumed.data, '$.resourceResume.targetJobId')=jobs.id OR json_extract(resumed.data, '$.resourceResume.archiveOwnerJobId')=jobs.id) AND resumed.state='succeeded') LIMIT 1")].length)throw new Conflict('Resume the retained unsigned artifact before requesting another native build');
        let resourceResume:PipelineJob['resourceResume'];
        if(command.resumeFromJobId){
          const target=this.read(command.resumeFromJobId), receipt=target?.reconciliation, r=receipt?.resource;
          if(!target||target.compileOnly||target.state!=='failed'||target.updatedAt!==command.expectedUpdatedAt||target.resourceId!==command.resourceId||target.flowId!==command.flowId||target.channel!==command.channel||receipt?.outcome!=='failed'||receipt.runnerState!=='idle'||r?.preparationState!=='unsigned'||r.storeState!=='absent'||!r.archiveSha256||!(r.compiler==='local-xcode'&&!r.cloudBuildId||!r.compiler&&r.cloudBuildId)||typeof r.version!=='string'||typeof r.build!=='string'||Date.now()-receipt.checkedAt>600000)throw new Conflict('A fresh verified retained unsigned archive is required');
          if([...this.ctx.storage.sql.exec<{id:string}>("SELECT id FROM jobs WHERE json_extract(data, '$.resourceResume.targetJobId') = ? LIMIT 1",target.id)].length)throw new Conflict('Retained archive already has a resume owner');
          resourceResume={targetJobId:target.id,archiveOwnerJobId:target.resourceResume?.archiveOwnerJobId||target.resourceResume?.targetJobId||target.id,source:target.resourceResume?.source||r.sha,archiveSha256:r.archiveSha256,...(r.compiler?{compiler:r.compiler}:{cloudBuildId:r.cloudBuildId}),version:r.version,build:r.build,checkedAt:receipt.checkedAt};
        }
        const id=crypto.randomUUID();
        const job:PipelineJob & {command:PipelineCommand}={...command,command,...(downloadProducer?{customerDownloadProducer:downloadProducer}:{}),...(resourceResume?{resourceResume}:{}),...(listenerContinuation?{listenerContinuation}:{}),id,actor,releaseId:id,deviceIds:[],createdAt:Date.now(),updatedAt:Date.now(),state:'queued'};
        if(command.listenerUpdateOnly&&this.unresolvedListenerHandoff(id,listenerContinuation?.parentJobId,listenerOwner))throw new Conflict('Original prepared listener handoff remains unresolved');
        if(listenerContinuation)this.ctx.storage.sql.exec('INSERT INTO listener_continuations VALUES (?,?,?)',listenerContinuation.parentJobId,id,JSON.stringify(listenerContinuation));
        if(command.listenerUpdateOnly){
          const initial={buildOldPid:null,buildNewPid:null,buildBirthDigest:null,newBirthDigest:null,state:'waiting-idle' as const,source:command.sha,revision:0,requestedAt:Date.now(),updatedAt:Date.now(),oldPid:null,newPid:null,reason:'none' as const};
          job.listenerUpdate=command.listenerPlatform==='win'?{...initial,version:3,deviceId:windowsDesktopDevice,physicalHost:windowsDesktopHost}:{...initial,version:2,deviceId:'6274c588cc041450',physicalHost:'allens-macbook-pro.tailnet.ts.net'};
        }
        this.save(job);return {job,created:true};
      }
      if(command.action==='cancel'){
        const target=this.read(command.targetJobId);
        if(!target||target.listenerContinuation||target.state!=='queued'||target.updatedAt!==command.expectedUpdatedAt||target.workflowForDeploy)throw new Conflict('Refresh the exact queued command before cancelling');
        const children=this.workflows(target);
        if(children.some(child=>['running','dispatching','uncertain'].includes(child.state)))throw new Conflict('A workflow is active; preserve its execution');
        target.state='cancelled';target.error='Queued command cancelled by '+actor;this.save(target);
        for(const child of children){if(child.state==='queued'){child.state='cancelled';child.error='Parent queued deployment cancelled';this.save(child);}}
        const job:PipelineJob & {command:PipelineCommand}={...command,command,id:crypto.randomUUID(),actor,deviceIds:[],createdAt:Date.now(),updatedAt:Date.now(),state:'succeeded'};
        this.save(job);return {job,created:true};
      }
      if(command.action==='reconcile'){
        const target=this.read(command.targetJobId);
        if(!target||!(target.state==='uncertain'||target.state==='failed'&&target.reconciliation?.resource?.preparationState==='unsigned')||target.updatedAt!==command.expectedUpdatedAt||(target.leaseExpiresAt??0)>=Date.now()||!['build','canary','promote','rollback','permission-reset','resource-release'].includes(target.action))throw new Conflict('Refresh the exact expired device command before reconciling');
        if(command.listenerInspectionOnly){
          this.listenerInspectionStage(target,command.expectedUpdatedAt);
          const master=[...this.ctx.storage.sql.exec<{head_sha:string;checked_at:number}>('SELECT head_sha,checked_at FROM host_producer_master WHERE id=1')][0];
          if(!master||master.head_sha!==command.sha||Date.now()<master.checked_at||Date.now()-master.checked_at>120000||command.sha===target.sha)throw new Conflict('Refresh the reviewed current inspector source');
          if([...this.ctx.storage.sql.exec("SELECT 1 FROM jobs WHERE state IN ('queued','running','dispatching','uncertain') AND json_extract(data, '$.action')='reconcile' AND json_extract(data, '$.targetJobId')=? LIMIT 1",target.id)].length)throw new Conflict('Reconciliation already owns this command');
          const job:PipelineJob & {command:PipelineCommand}={...command,command,id:crypto.randomUUID(),actor,deviceIds:[],...(target.listenerPlatform?{listenerPlatform:target.listenerPlatform}:{}),reconciliationTargetAction:'resource-release',flowId:'public-api',resourceId:'public-worker',channel:'production',createdAt:Date.now(),updatedAt:Date.now(),state:'queued'};
          this.save(job);return {job,created:true};
        }
        if(target.listenerUpdateOnly)throw new Conflict('Listener attempts require their explicit read-only inspection');
        if(target.action==='resource-release'&&(!['testflight','google-play','public-worker','website','web-app','customer-download-mac','customer-download-win'].includes(target.resourceId??'')||target.resourceReceipt||!this.env.PIPELINE_BUILD_TOKEN))throw new Conflict('Only unconfirmed supported resource releases can be reconciled');
        if(this.hasActiveJob(j=>j.targetJobId===target.id,'reconcile'))throw new Conflict('Reconciliation already owns this command');
        const hostInstallTarget=target.deploymentTarget==='host-controller'&&['canary','promote'].includes(target.action);
        if(hostInstallTarget&&(target.state!=='uncertain'||command.verifyLegacyController||!target.releaseId||!target.receiptDigest||!target.deviceIds.length||target.deviceIds.some(id=>pipelineTargets().flatMap(t=>t.devices).find(d=>d.deviceId===id)?.platform!=='mac')))throw new Conflict('Original uncertain Mac host installation and sealed release required');
        const hostBuildPlatform=target.deploymentTarget==='host-controller'&&!hostInstallTarget?this.hostBuildInspectionPlatform(target):null;
        if(target.deploymentTarget==='host-controller'&&!hostInstallTarget&&(command.verifyLegacyController||!hostBuildPlatform))throw new Conflict('Only an original unsealed uncertain host build with its qualified native listener can be inspected');
        const job:PipelineJob & {command:PipelineCommand}={...command,command,id:crypto.randomUUID(),actor,deviceIds:target.action==='build'||target.action==='resource-release'?[]:pipelineOwnedDeviceIds(target),releaseId:target.releaseId,reconciliationTargetAction:target.action as NonNullable<PipelineJob['reconciliationTargetAction']>,sha:target.sha,...(hostBuildPlatform==='win'?{listenerPlatform:'win' as const}:{}),...(target.deploymentTarget==='host-controller'?{deploymentTarget:'host-controller' as const,...(hostInstallTarget?{flowId:target.flowId,receiptDigest:target.receiptDigest,hostProducerAdmission:target.hostProducerAdmission,reconciliationTargetCreatedAt:target.createdAt}:{})}:{}),...(target.action==='resource-release'?{flowId:target.flowId,resourceId:target.resourceId,channel:target.channel,...(target.customerDownloadProducer?{customerDownloadProducer:target.customerDownloadProducer}:{}),...(target.resourceResume?{resourceResume:target.resourceResume}:{})}:{}),createdAt:Date.now(),updatedAt:Date.now(),state:'queued'};
        if(command.verifyLegacyController){
          const squad=pipelineTargets().find(t=>t.channel==='canary')!.devices.map(d=>d.deviceId);
          if(target.action==='build'||target.action==='resource-release'||!job.deviceIds.length||job.deviceIds.some(id=>!squad.includes(id)))throw new Conflict('Legacy controller verification is restricted to quarantined Squad devices');
          const blocked=this.policies.blocking(job);if(blocked)throw new Conflict(blocked);
        }
        this.save(job);return {job,created:true};
      }
      const teams = pipelineTargets();
      const ids = (channel: string) => teams.filter(team => team.channel === channel).flatMap(team => team.devices.map(device => device.deviceId));
      let deviceIds = command.action === 'canary' || command.action === 'build' ? ids('canary') : command.action === 'promote' ? ids('production') : teams.flatMap(team => team.devices.map(device => device.deviceId));
      if(command.action==='build') {
        const target=(command.deploymentTarget==='host-controller'?teams.flatMap(team=>team.devices):teams.find(team=>team.channel==='canary')!.devices).find(device=>device.deviceId===command.deviceId);
        if(!target||command.platform!==undefined&&command.platform!==target.platform)throw new Conflict('Build target must match a registered Staging platform');
        deviceIds=[target.deviceId];
        if(!deviceIds.length)throw new Conflict('No configured devices for the selected build platform');
      }
      if (command.action==='sanity' || command.action==='maintenance' || command.action==='inventory'&&command.channel) deviceIds = ids(command.channel!);
      if (['build','canary','promote','sanity','maintenance'].includes(command.action) && 'deviceId' in command && command.deviceId !== undefined) {
        if (!deviceIds.includes(command.deviceId)) throw new Conflict('Device is outside the selected pipeline stage');
        deviceIds = [command.deviceId];
      }
      let runtimeBaseline: PipelineJob | undefined;
      if(command.action==='build'&&command.buildMode==='managed-runtime') {
        const baseline=this.read(command.baselineReleaseId!);
        const platform=teams.flatMap(t=>t.devices).find(d=>d.deviceId===command.deviceId)!.platform;
        if(!baseline||baseline.action!=='build'||baseline.state!=='succeeded'||!baseline.sha||!baseline.build?.receiptDigest||baseline.buildMode==='managed-runtime'||baseline.deploymentTarget==='host-controller'||baseline.build.modes[platform]!=='full')throw new Conflict('A successful native shell build is required');
        runtimeBaseline=baseline;
      }
      let sha: string | undefined;
      if (command.action === 'build') sha = command.sha;
      if (command.action === 'canary' || command.action === 'promote') {
        const release = this.read(command.releaseId);
        if (!release || release.action !== 'build' || release.state !== 'succeeded' || !release.build?.receiptDigest) throw new Conflict('A successful candidate build is required');
        sha = release.sha;
        if(release.buildMode==='managed-runtime')runtimeBaseline=release;
        if((command.deploymentTarget??'guest-desktop')!==(release.deploymentTarget??'guest-desktop'))throw new Conflict('Candidate deployment target mismatch');
        const platforms=Object.keys(command.deploymentTarget==='host-controller'?release.build.hostControllerInstallers??{}:release.build.modes);
        if(!platforms.length||platforms.some(p=>!['mac','win'].includes(p)))throw new Conflict('Candidate has no supported native platform');
        const compatible=(id:string)=>teams.flatMap(team=>team.devices).some(device=>device.deviceId===id&&platforms.includes(device.platform));
        if(command.deviceId&&!compatible(command.deviceId))throw new Conflict('Candidate does not contain this device platform');
        deviceIds=deviceIds.filter(compatible);
        if(!deviceIds.length)throw new Conflict('Candidate has no devices in this environment');
        if (command.action === 'promote') {
          if(command.deploymentTarget==='host-controller'){
            const blocked=this.hostPromotionBlocking(release,deviceIds);if(blocked)throw new Conflict(blocked);
          }
          const desktopCdRelease=release.deploymentTarget==='guest-desktop'&&release.desktopCdRolloutId!==undefined;
          const history=desktopCdRelease?[]:[...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM jobs ORDER BY created_at DESC LIMIT 100')].map(r=>JSON.parse(r.data) as PipelineJob);
          for(const id of ids('canary').filter(compatible)){
            if(desktopCdRelease){
              const canary=this.desktopCd.originalCanary(release,id);
              if(!canary)throw new Conflict('Original frozen desktop CD canary required before promotion');
              // Feature observations update job.updatedAt. The CD acceptance
              // path instead binds sanity to its immutable native install time
              // and original deployment ID, outside the recent-history page.
              const blocked=this.desktopDeploymentBlocking(canary,release,id);if(blocked)throw new Conflict(blocked);
              const reset=[...this.ctx.storage.sql.exec("SELECT 1 FROM jobs WHERE json_extract(data,'$.action')='permission-reset' AND created_at>=? AND state!='cancelled' AND EXISTS (SELECT 1 FROM json_each(jobs.data,'$.deviceIds') WHERE value=?) LIMIT 1",canary.createdAt,id)];
              if(reset.length)throw new Conflict('Rerun Squad canary after OS permissions are reapproved');
              continue;
            }
            const canary=history.find(j=>j.action==='canary'&&j.deviceIds.includes(id)&&(j.deploymentTarget??'guest-desktop')===(command.deploymentTarget??'guest-desktop'));
            if(command.deploymentTarget==='host-controller'){
              const receipt=canary?.hostControllerReceipts?.[id],device=teams.flatMap(team=>team.devices).find(device=>device.deviceId===id)!;
              const expected=release.build.hostControllerInstallers?.[device.platform as 'mac'|'win'];
              if(!canary||canary.releaseId!==release.id||canary.state!=='succeeded'||!receipt||receipt.sourceCommit!==expected?.sourceCommit||receipt.installerSha256!==expected?.installerSha256||receipt.installedVersion!==expected?.installedVersion||receipt.physicalHost!==device.host)throw new Conflict('Verified host installer Squad canary required before promotion');
              if(history.some(j=>j.action==='permission-reset'&&j.createdAt>=canary.createdAt&&j.deviceIds.includes(id)&&j.state!=='cancelled'))throw new Conflict('Rerun Squad canary after OS permissions are reapproved');
              continue;
            }
            const result=canary?.results?.[id];
            if(!canary||canary.releaseId!==release.id||canary.state!=='succeeded'||!result||!result.generations.some(g=>g.id===result.activeGenerationId&&g.live&&g.gitCommit===sha))throw new Conflict('Verified Squad canary required for every device before Demo promotion');
            if(history.some(j=>j.action==='permission-reset'&&j.createdAt>=canary.createdAt&&j.deviceIds.includes(id)&&j.state!=='cancelled'))throw new Conflict('Rerun Squad canary after OS permissions are reapproved');
            if(!history.some(j=>j.action==='sanity'&&j.channel==='canary'&&j.state==='succeeded'&&j.createdAt>=canary.updatedAt&&j.results?.[id]?.activeGenerationId===result.activeGenerationId&&j.results[id].generations.some(g=>g.id===result.activeGenerationId&&g.live&&g.gitCommit===sha)))throw new Conflict('Post-deploy Squad sanity checks must pass for every device before promotion');
          }
        }
      }
      if (command.action === 'permission-reset') {
        const device=teams.flatMap(t=>t.devices).find(d=>d.deviceId===command.deviceId);
        const current=this.inventory(command.deviceId);
        if(!device||device.platform!=='mac'||!current||Date.now()-current.observedAt>120000||current.activeGenerationId!==command.expectedActiveGenerationId) throw new Conflict('Permission reset requires fresh managed Mac inventory');
        deviceIds=[command.deviceId];
      }
      if (command.action === 'rollback') {
        if (!deviceIds.includes(command.deviceId)) throw new Conflict('Device is outside configured pipeline teams');
        deviceIds = [command.deviceId];
        const current = this.inventory(command.deviceId);
        if (!current || Date.now() - current.observedAt > 120_000 || current.activeGenerationId !== command.expectedActiveGenerationId ||
            !current.generations.some(g => g.id === command.generationId && g.rollbackAvailable && g.id !== current.activeGenerationId)) throw new Conflict('Refresh inventory and select an available prior generation');
      }
      const blocked=this.policies.blocking({action:command.action,deviceIds,releaseId:'releaseId' in command?command.releaseId:undefined});
      if(blocked && !inTransaction && (blocked.includes('disabled')||blocked==='Unknown transition target'))throw new Conflict(blocked);
      if(!['inventory','sanity','build'].includes(command.action)&&deviceIds.some(id=>[...this.ctx.storage.sql.exec('SELECT 1 FROM feature_holds WHERE device_id=? UNION ALL SELECT 1 FROM feature_leases WHERE device_id=? AND expires_at>? LIMIT 1',id,id,Date.now())].length))throw new Conflict('An audited feature worker owns this original device; inspect its original outcome');
      // Freeze and validate the fresh exact-source native admission before it
      // can relax artifact-only concurrency. Existing jobs remain untouched.
      const hostProducer=this.freezeHostProducer(command,deviceIds);
      const nativeBuild={...command,...hostProducer,deviceIds};
      const cancelled:PipelineJob[]=[];
      for (const other of this.activeJobs(undefined,deviceIds)) {
        if (['inventory','sanity'].includes(other.action)||other.action==='reconcile'&&!other.verifyLegacyController) continue;
        if (!pipelineOwnedDeviceIds(other).some(id => deviceIds.includes(id))) continue;
        if (['inventory','sanity'].includes(command.action)) continue;
        // Quarantine protects deployment state, not unrelated scratch cleanup.
        // The device's supported collectors independently preserve all release
        // pins, native approvals and active/unknown owners.
        if(command.action==='maintenance'&&other.state==='uncertain'&&other.action!=='maintenance')continue;
        if (command.action === 'rollback' && other.state === 'queued') { cancelled.push(other); continue; }
        if(command.action==='build'&&other.action==='build'&&hostProducer.hostProducerAdmission&&other.deploymentTarget==='host-controller'&&other.sha===command.sha)throw new Conflict('An original host build already owns this source; inspect its existing outcome');
        if(command.action==='build'&&other.action==='build'&&other.state==='uncertain'&&!pipelineIndependentNativeHostBuild(nativeBuild,other))throw new Conflict('Reconcile the unconfirmed build before requesting this source');
        if (command.action !== 'build' && other.action !== 'build') throw new Conflict('A command already owns these devices; reconcile it before rollback or promotion');
      }
      for(const other of cancelled){other.state='cancelled';this.save(other);}
      const job: PipelineJob & { command: PipelineCommand } = { ...command, command, id: crypto.randomUUID(), actor,
        ...hostProducer,
        ...('releaseId' in command?{buildMode:this.read(command.releaseId)?.buildMode,...(this.read(command.releaseId)?.hostProducerAdmission?{hostProducerAdmission:this.read(command.releaseId)!.hostProducerAdmission,hostProducerRecipeId:this.read(command.releaseId)!.hostProducerRecipeId,hostProducerObservedAt:this.read(command.releaseId)!.hostProducerObservedAt}:{})}:{}),
        ...(runtimeBaseline ? {buildMode:'managed-runtime' as const,
          baselineReleaseId:runtimeBaseline.buildMode==='managed-runtime'?runtimeBaseline.baselineReleaseId:runtimeBaseline.id,
          baselineBuildMode:runtimeBaseline.buildMode==='managed-runtime'?runtimeBaseline.baselineBuildMode:runtimeBaseline.buildMode==='managed-shell'?'managed-shell' as const:'native' as const,
          baselineSource:runtimeBaseline.buildMode==='managed-runtime'?runtimeBaseline.baselineSource:runtimeBaseline.sha,
          baselineReceiptDigest:runtimeBaseline.buildMode==='managed-runtime'?runtimeBaseline.baselineReceiptDigest:runtimeBaseline.build!.receiptDigest}:{}),
        deviceIds, sha, receiptDigest: 'releaseId' in command ? this.read(command.releaseId)?.build?.receiptDigest : undefined, createdAt: Date.now(), updatedAt: Date.now(), state: 'queued' };
      this.save(job);
      this.prepareWorkflows(job);
      return { job, created:true };
    };
    return inTransaction ? apply() : this.ctx.storage.transactionSync(apply);
  }
  async acceptRunnerSocket(request: Request, socket: import('@cloudflare/workers-types').WebSocket): Promise<Response | undefined> {
    this.initialize();
    return this.runnerSockets.accept(request,socket);
  }
  async fetch(request: Request): Promise<Response> {
    if (request.method === 'GET' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      this.initialize(); return this.runnerSockets.connect(request);
    }
    return this.dispatchPayload(await request.json().catch(() => null));
  }
  private dispatchPayload(value: unknown,nativeBuild?:NativeDesktopQualification): Promise<Response> {
    return this.sqlCost.run(value,()=>this.dispatchMeasuredPayload(value,nativeBuild));
  }
  private async dispatchMeasuredPayload(value: unknown,nativeBuild?:NativeDesktopQualification): Promise<Response> {
    const historical=value as {operation?:string;body?:{packageName?:unknown}} | null;
    if (historical?.operation === 'archived-history') {
      try {
        const body = historical.body as {packageName?: unknown; cursor?: unknown} | undefined;
        if (!body || Object.keys(body).some(key => !['packageName', 'cursor'].includes(key))) return Response.json({error: 'Invalid archive scope'}, {status: 400});
        pipelineArchiveScope(body.packageName); validatePipelineArchiveCursor(body.cursor);
        return Response.json(readPipelineArchive(this.ctx.storage, body.packageName, body.cursor as string | undefined));
      } catch { return Response.json({error: 'Pipeline archive unavailable'}, {status: 503}); }
    }
    if(historical?.operation==='workflow-history') {
      const name=historical.body?.packageName;
      if(name!=='desktop-app'&&name!=='host-app'&&name!=='mobile-app')return Response.json({error:'Invalid package scope'},{status:400});
      try{
        const stores=name==='mobile-app'?await readMobileStoreObservations(this.env.SCOPED_REMOTE_DEVICES,async()=>(await this.ctx.storage.get<components['schemas']['PipelineSource']>('github-source'))?.mobileStores):undefined;
        const notes=name==='mobile-app'?(await Promise.all(['app-store','google-play'].map(store=>this.ctx.storage.get<StoreReviewNote>('mobile-store-review-note-'+store)))).filter((note):note is StoreReviewNote=>Boolean(note)):[];
        return Response.json(readPipelineWorkflowHistory(this.ctx.storage,name,withStoreReviewNotes(stores,notes)));
      }
      catch{return Response.json({error:'Saved workflows unavailable'},{status:503});}
    }
    this.initialize();
    this.nativeMacDesktopQualified=await this.runnerSockets.nativeMacQualified();
    this.nativeWindowsDesktopQualified=await this.runnerSockets.nativeWindowsQualified();
    const payload = value as {operation?:string;body?:{action?:string;results?:{deviceId:string}[];observations?:{deviceId:string}[]}} | null;
    const result = await this.handleRequest(value,nativeBuild);
    if(result.ok&&payload&&(payload.operation==='control'||['complete','observe','maintenance-observe','host-feature-observe','feature-observe'].includes(payload.body?.action??'')))await this.scheduleCd();
    if(result.ok && ['claim','claim-build','heartbeat','authorize'].includes(payload?.body?.action ?? '')) await this.scheduleRunnerWake();
    if (result.ok && payload && (['command','control'].includes(payload.operation ?? '') ||
        ['complete','maintenance-observe'].includes(payload.body?.action ?? '') ||
        payload.body?.action === 'observe' && this.hasQueued())) {
      const observedIds = payload.body?.action === 'observe'
        ? new Set([...(payload.body.results ?? []), ...(payload.body.observations ?? [])].map(value => value.deviceId))
        : undefined;
      await this.notifyQueuedRunners(observedIds);
      await this.scheduleRunnerWake();
    }
    return result;
  }
  async webSocketMessage(socket: import('@cloudflare/workers-types').WebSocket, message: string | ArrayBuffer): Promise<void> {
    // The socket boundary has already parsed and authorized this exact frame.
    this.initialize();
    await this.runnerSockets.message(socket, message, (operation, body,nativeBuild) => this.dispatchPayload({operation,body},nativeBuild));
  }
  webSocketClose(socket: import('@cloudflare/workers-types').WebSocket, code:number): void { socket.close(code===1000?1000:1001); }
  webSocketError(socket: import('@cloudflare/workers-types').WebSocket): void { socket.close(1011, 'Reconnect runner'); }
  private async scheduleRunnerWake(): Promise<void> {
    const now=Date.now();
    const times=[...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM policies LIMIT 20')]
      .flatMap(row => (JSON.parse(row.data).steps ?? []) as Array<{type:string;notBefore?:number}>)
      .filter(step => step.type==='not-before' && Number.isSafeInteger(step.notBefore) && step.notBefore!>now)
      .map(step => step.notBefore!);
    const lease=[...this.ctx.storage.sql.exec<{expires_at:number|null}>("SELECT MIN(json_extract(data,'$.leaseExpiresAt')) AS expires_at FROM jobs WHERE state='running' AND json_extract(data,'$.leaseExpiresAt')>?",now)][0]?.expires_at;
    if(lease!==null&&lease!==undefined)times.push(lease);
    const next=times.length?Math.min(...times):null;
    if (await this.ctx.storage.getAlarm() !== next) {
      if (next) await this.ctx.storage.setAlarm(next); else await this.ctx.storage.deleteAlarm();
    }
  }
  private expireRunnerLeases(): void {
    // Snapshot only expired IDs before writes move rows out of the state index.
    const expired=[...this.ctx.storage.sql.exec<{id:string}>("SELECT id FROM jobs WHERE state='running' AND COALESCE(json_extract(data,'$.leaseExpiresAt'),0)<=?",Date.now())];
    for(const {id} of expired){const active=this.read(id);if(active?.state==='running'&&(active.leaseExpiresAt??0)<=Date.now()){const readOnly=['inventory','sanity','reconcile'].includes(active.action);active.state=readOnly?'failed':'uncertain';active.error=active.action==='reconcile'?'Read-only inspection expired; device ownership retained':readOnly?'Read-only device check expired; rerun verification':'Runner lease expired; inspect actual device state';this.save(active);}}
  }
  private async notifyQueuedRunners(observedDeviceIds?: Set<string>): Promise<void> {
    await this.runnerSockets.notify(pipelineWakeChannels(this.queued(), Boolean(this.env.PIPELINE_GITHUB_TOKEN), observedDeviceIds));
  }
  private cdCursor(){return [...this.ctx.storage.sql.exec<{head_sha:string;unsupported:string}>('SELECT head_sha,unsupported FROM cd_cursor WHERE id=1')][0];}
  private cdTargets(){return [...this.ctx.storage.sql.exec<{resource_id:CdResourceId;desired_sha:string;reported_at:number}>('SELECT resource_id,desired_sha,reported_at FROM cd_targets')];}
  private deliveryBaselines():{scope:string;sourceCommit:string}[]{
    const baselines:{scope:string;sourceCommit:string}[]=[];
    for(const resourceId of cdResourceIds){
      const row=[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE json_extract(data,'$.resourceId')=? AND json_extract(data,'$.action')='resource-release' AND state='succeeded' AND json_extract(data,'$.resourceReceipt') IS NOT NULL ORDER BY created_at DESC,id DESC LIMIT 1",resourceId)][0];
      const job=row?JSON.parse(row.data) as PipelineJob:undefined;
      if(job?.sha&&!job.compileOnly&&!job.listenerUpdateOnly&&job.resourceReceipt?.sha===job.sha&&job.resourceReceipt.jobId===job.id&&job.resourceReceipt.resourceId===resourceId)baselines.push({scope:resourceId,sourceCommit:job.sha});
    }
    for(const platform of ['mac','win'] as const)for(const [kind,source] of [['host',this.hostCd.baseline(platform)],['desktop',this.desktopCd.baseline(platform)]] as const)if(source)baselines.push({scope:kind+'-'+platform,sourceCommit:source});
    return baselines;
  }
  private deliveryPins():string[]{return [...new Set([...this.cdTargets().map(t=>t.desired_sha),...(['mac','win'] as const).flatMap(p=>[this.hostCd.desired(p),this.desktopCd.desired(p)]).filter((sha):sha is string=>Boolean(sha))])];}
  private cdPolicy(resourceId:CdResourceId){
    const target:Record<CdResourceId,['mobile'|'public-api'|'web'|'model-proxy'|'downloads','canary'|'production']>={
      'public-worker':['public-api','production'],testflight:['mobile','canary'],'google-play':['mobile','production'],website:['web','production'],'web-app':['web','production'],'model-proxy':['model-proxy','production'],'customer-download-mac':['downloads','production'],'customer-download-win':['downloads','production']};
    const [flowId,channel]=target[resourceId];return {flowId,channel,policy:this.policies.read(flowId,channel)};
  }
  private async scheduleCd():Promise<void>{
    this.nativeMacDesktopQualified=await this.runnerSockets.nativeMacQualified();
    this.nativeWindowsDesktopQualified=await this.runnerSockets.nativeWindowsQualified();
    const source=await this.ctx.storage.get<components['schemas']['PipelineSource']>('github-source');
    this.coalesceQueuedCd();
    if(this.env.PIPELINE_BUILD_TOKEN&&this.env.PIPELINE_RUNNER_TOKEN){await this.hostCd.schedule(source);this.desktopCd.schedule(source);}
    if(!source||Date.now()-source.checkedAt>180000||!this.env.PIPELINE_BUILD_TOKEN)return;
    const deployed=this.deliveryBaselines();
    for(const target of this.cdTargets()){
      const resourceId=target.resource_id,sha=target.desired_sha;
      const {flowId,channel,policy}=this.cdPolicy(resourceId);
      // A policy switch grants no authority to bypass release windows or QA.
      if(!policy.deployEnabled||!policy.autoDeployEnabled||policy.steps.length||!(isDownloadResource(resourceId)?this.downloadProducer(resourceId,sha):source.resourceAdapters?.includes(resourceId))||!source.commits?.some(c=>c.sha===sha))continue;
      if(deployed.some(b=>b.scope===resourceId&&b.sourceCommit===sha))continue;
      if(isDownloadResource(resourceId)&&(!this.downloadProducer(resourceId,sha)||(downloadPlatform(resourceId)==='mac'?!this.nativeMacDesktopQualified:!this.nativeWindowsDesktopQualified)))continue;
      if(resourceId==='google-play'&&(!this.policies.read('mobile','canary').deployEnabled||!source.commits.some(c=>c.sha===sha&&(c as {pairedMobileRelease?:boolean}).pairedMobileRelease===true)))continue;
      const rootRequestId='cd-'+resourceId+'-'+sha;
      const previousRow=latestCdJob(this.ctx.storage.sql,rootRequestId);
      const previous=previousRow?JSON.parse(previousRow.data) as PipelineJob:undefined;
      if(previous&&!mobileCdRetryAllowed(previous)&&!queuedCdSupersessionRetryAllowed(previous))continue;
      const requestId=previous?rootRequestId+'-retry-'+previous.id:rootRequestId;
      // Refresh only an unchanged web attempt already inspected as idle/unknown.
      // The ordinary read-only runner must produce fresh proof; no old outcome
      // or publication is reclassified and uninspected attempts remain held.
      if(resourceId==='public-worker')for(const prior of this.activeJobs('resource-release')){
        if(prior.action!=='resource-release'||prior.resourceId!=='public-worker'||prior.listenerUpdateOnly||prior.state!=='uncertain'||prior.sha===sha||prior.resourceReceipt)continue;
        const row=[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE json_extract(data, '$.action')='reconcile' AND json_extract(data, '$.targetJobId')=? ORDER BY created_at DESC LIMIT 1",prior.id)][0];
        const check=row?JSON.parse(row.data) as PipelineJob:undefined;
        if(!priorWebPublicationInspectionMatches(prior,sha,check)||priorWebPublicationIsQuarantined(prior,sha,check))continue;
        // A fresh GitHub observation must not append another inspection just
        // because the previous read-only proof aged out. Retry only for a new
        // source head or changed original publication; manual inspection remains available.
        const requestId='cd-web-inspection-'+sha+'-'+prior.id+'-'+prior.updatedAt;
        try{this.command({action:'reconcile',targetJobId:prior.id,expectedUpdatedAt:prior.updatedAt,verifyLegacyController:false,requestId},'pipeline-cd');}catch(error){if(!(error instanceof Conflict))throw error;}
      }
      // Canonical atomic admission still requires fresh quarantine proof and
      // every release-window, ownership and workflow gate.
      const production=this.policies.read('mobile','production'),commit=source.commits.find(c=>c.sha===sha);
      const reviewIntent=resourceId==='testflight'?mobileReviewIntent(production,commit):{};
      const command:PipelineCommand={action:'resource-release',requestId,flowId,resourceId,channel,sha,...(resourceId==='google-play'?{pairedMobileRelease:true}:{}),...reviewIntent};
      try{this.command(command,'pipeline-cd');}catch(error){if(!(error instanceof Conflict))throw error;}
    }
  }
  private cdStatus(source?:{headSha?:string;checkedAt:number;resourceAdapters?:string[]}){
    const cursor=this.cdCursor(),targets=this.cdTargets(),unsupported=cursor?(JSON.parse(cursor.unsupported) as string[]).filter(name=>!['host-app','host-setup-shared','desktop-app','model-proxy-service'].includes(name)):[];
    const reasons:string[]=[];
    if(!cursor)reasons.push('No verified GitHub change baseline');
    if(!source||Date.now()-source.checkedAt>180000||source.headSha!==cursor?.head_sha)reasons.push('The verified package change report is behind the current master head');
    if(unsupported.length)reasons.push('Packages or source areas without release adapters: '+unsupported.join(', '));
    // Public downloads qualify only through their independently verified resource receipts below.
    const desktop=this.desktopCd.status();
    for(const platform of desktop.platforms){const rollout=desktop.rollouts.find(r=>r.platform===platform.platform);if(platform.reason)reasons.push(platform.reason);else if(!rollout||rollout.source!==desktop.desiredSource||rollout.channel!=='production'||rollout.state!=='verified')reasons.push(platform.platform+' guest desktop has no verified automatic production rollout for its latest change');}
    if(this.policies.read('desktop','canary').steps.length||this.policies.read('desktop','production').steps.length)reasons.push('Guest desktop automatic releases retain manual QA or release-window gates');
    reasons.push('App Store and Google Play production publication still require external review or manual release');
    const projected=cdResourceIds.map(resourceId=>{
      const desired=targets.find(t=>t.resource_id===resourceId),{policy}=this.cdPolicy(resourceId);
      const requestId=desired?'cd-'+resourceId+'-'+desired.desired_sha:'';
      const job=desired&&latestCdJob(this.ctx.storage.sql,requestId);
      const release=job?JSON.parse(job.data) as PipelineJob:undefined;
      const policyReady=policy.deployEnabled&&policy.autoDeployEnabled&&policy.steps.length===0;
      const nativeDownloadReady=downloadPlatform(resourceId)==='mac'?this.nativeMacDesktopQualified:this.nativeWindowsDesktopQualified;
      const downloadBlocker=!isDownloadResource(resourceId)?null:!nativeDownloadReady?'Original native customer download builder is not qualified':!desired?'Customer download source adoption is pending':!this.downloadProducer(resourceId,desired.desired_sha)?'Fresh customer download producer for the selected source is unavailable':null;
      const configured=policyReady&&(isDownloadResource(resourceId)?!downloadBlocker:source?.resourceAdapters?.includes(resourceId)===true);
      const priorUncertain=desired&&!release&&[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE state='uncertain' AND json_extract(data,'$.resourceId')=? ORDER BY created_at DESC LIMIT 1",resourceId)][0];
      const state=!configured?'unconfigured':!desired?'pending':release?.state==='succeeded'&&release.resourceReceipt?'verified':release?.state==='queued'?'queued':release&&['running','dispatching'].includes(release.state)?'running':release||priorUncertain?'blocked':'pending';
      if(!configured)reasons.push(policyReady&&downloadBlocker?resourceId+': '+downloadBlocker:resourceId+' automatic release policy is disabled or gated');
      else if(state!=='verified')reasons.push(resourceId+' has no verified automatic release for its latest change');
      return {resourceId,state,desiredSha:desired?.desired_sha??null,...(release?{jobId:release.id}:{}),...(release?.error?{reason:release.error}:priorUncertain?{reason:'An uncertain previous publication requires reconciliation'}:policyReady&&downloadBlocker?{reason:downloadBlocker}:{})};
    });
    return {full:reasons.length===0,headSha:cursor?.head_sha??null,reasons,targets:projected};
  }
  async alarm(): Promise<void> { this.initialize(); return this.sqlCost.run({operation:'alarm'},async()=>{this.expireRunnerLeases(); await this.scheduleCd(); await this.notifyQueuedRunners(); await this.scheduleRunnerWake();}); }
  private async handleRequest(payload: unknown,nativeBuild?:NativeDesktopQualification): Promise<Response> {
    try {
      const { operation, body, actor } = payload as { operation: string; body: unknown; actor?: string };
      if(operation==='mac-package-publisher')return coordinatePackagePublication(this.ctx.storage,operation,body);
      if((operation==='runner'||operation==='build-runner')&&typeof (body as {action?:unknown})?.action==='string'&&(body as {action:string}).action.startsWith('package-publication-'))return coordinatePackagePublication(this.ctx.storage,operation,body);
      if (['command','control','store-review-note'].includes(operation) && !isPipelineOperator(actor)) throw new Error('Verified pipeline operator required');
      if(operation==='recovery-capabilities')return Response.json({version:1,listenerCapability:'guarded-listeners-v2'});
      if (operation === 'snapshot') {
        // Alarm delivery may be delayed. Preserve expired command ownership as
        // uncertain before presenting it; a current runner lease remains live.
        this.expireRunnerLeases();
        await this.scheduleRunnerWake();
        const history=[...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM jobs ORDER BY created_at DESC LIMIT 50')].map(r=>JSON.parse(r.data) as PipelineJob);
        const active=this.activeSnapshot();
        const resourceChecks=active.filter(j=>j.action==='resource-release'&&['testflight','google-play','public-worker'].includes(j.resourceId??'')&&j.state==='uncertain').flatMap(j=>
          [...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE json_extract(data, '$.action')='reconcile' AND json_extract(data, '$.targetJobId')=? ORDER BY created_at DESC LIMIT 1",j.id)].map(r=>JSON.parse(r.data) as PipelineJob));
        const visible=new Map([...history,...active,...resourceChecks,...active.flatMap(j=>['canary','promote'].includes(j.action)?this.workflows(j):[])].map(j=>[j.id,j]));
        // Current listener receipts must remain visible after routine jobs fill
        // recent history; older uncertain attempts remain separate records.
        for(const platform of ['mac','win']){
          const row=[...this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM jobs WHERE json_extract(data,'$.listenerUpdateOnly')=1 AND COALESCE(json_extract(data,'$.listenerPlatform'),'mac')=? ORDER BY created_at DESC,id DESC LIMIT 1",platform)][0];
          if(row){const job=JSON.parse(row.data) as PipelineJob;visible.set(job.id,job);}
        }
        const hostVisible=new Map<string,PipelineJob>();
        // Rollout references must outlive the recent-history window so the
        // operator can inspect and cancel exact unstarted original attempts.
        for(const rollout of this.hostCd.status().rollouts){
          for(const id of [rollout.buildJobId,...rollout.canaryJobIds,...rollout.productionJobIds]){
            const job=this.read(id);if(!job)continue;
            hostVisible.set(job.id,job);visible.set(job.id,job);
            for(const child of this.workflows(job))visible.set(child.id,child);
          }
        }
        for(const device of pipelineTargets().flatMap(team=>team.devices)){
          // Keep the latest original guest deployment and its reusable release
          // visible after routine workflow jobs move it outside recent history.
          const guestRow=[...this.ctx.storage.sql.exec<{data:string}>('SELECT jobs.data FROM desktop_cd_deployment_devices d JOIN jobs ON jobs.id=d.job_id WHERE d.device_id=? ORDER BY d.created_at DESC,d.job_id DESC LIMIT 1',device.deviceId)][0];
          if(guestRow){
            const guest=JSON.parse(guestRow.data) as PipelineJob;visible.set(guest.id,guest);
            const release=guest.releaseId?this.read(guest.releaseId):undefined;
            if(release?.action==='build'&&release.deploymentTarget!=='host-controller'){
              visible.set(release.id,release);
              const baseline=release.baselineReleaseId?this.read(release.baselineReleaseId):undefined;
              if(baseline?.action==='build'&&baseline.deploymentTarget!=='host-controller')visible.set(baseline.id,baseline);
            }
          }
        }
        for(const row of readHostSnapshotJobs(this.ctx.storage,pipelineTargets().flatMap(team=>team.devices.map(device=>device.deviceId)))){
          const job=JSON.parse(row.data) as PipelineJob;hostVisible.set(job.id,job);
          if(job.releaseId&&!hostVisible.has(job.releaseId)){const release=this.read(job.releaseId);if(release?.deploymentTarget==='host-controller')hostVisible.set(release.id,release);}
        }
        const featureWorkers=new Set([...this.ctx.storage.sql.exec<{job_id:string;device_id:string}>('SELECT job_id,device_id FROM feature_leases WHERE expires_at>? LIMIT 100',Date.now())].map(row=>row.job_id+':'+row.device_id));
        const projectJob=(value:PipelineJob)=>{const {lease,leaseExpiresAt,command,...job}=value as PipelineJob & {command?:PipelineCommand};if(job.hostAcceptance)job.hostAcceptance=Object.fromEntries(Object.entries(job.hostAcceptance).map(([id,check])=>[id,{...check,workerActive:featureWorkers.has(job.id+':'+id)}]));if(job.featureAcceptance)job.featureAcceptance=Object.fromEntries(Object.entries(job.featureAcceptance).map(([id,check])=>[id,{...check,workerActive:featureWorkers.has(job.id+':'+id)}]));for(const result of Object.values(job.results??{}))if(result.health&&!result.health.sdk)result.health={...result.health,sdk:sdkReadinessUnknown(result.health.checkedAt)};const successor=[...this.ctx.storage.sql.exec<{data:string}>("SELECT successor.data FROM listener_continuations c JOIN jobs successor ON successor.id=c.successor_job_id WHERE c.parent_job_id=? AND json_extract(successor.data,'$.listenerUpdate.state')='verified'",job.id)][0];const continued=successor?JSON.parse(successor.data) as PipelineJob:undefined;return {...job,...(continued?{listenerContinuedBy:{jobId:continued.id,source:continued.sha!,verifiedAt:continued.listenerUpdate!.updatedAt}}:{}),...(['queued','running'].includes(job.state)?{blockingReason:this.policies.blocking(job)??this.workflowBlocking(job)??undefined}:{})};};
        const jobs=[...visible.values()].sort((a,b)=>b.createdAt-a.createdAt).map(projectJob);
        const hostRolloutJobs=[...hostVisible.values()].sort((a,b)=>b.createdAt-a.createdAt).map(projectJob);
        const resourceSource=await this.ctx.storage.get<{headSha:string;checkedAt:number;resourceAdapters?:string[]}>('github-source');
        const connected=resourceSource&&(await this.runnerSockets.hasBuildRunner()||Date.now()-resourceSource.checkedAt<=180000)?resourceSource.resourceAdapters??[]:[];
        const flows=pipelineFlows.map(flow=>({...flow,resources:flow.resources.map(resource=>({...resource,integration:resource.integration==='resource-runner'&&!connected.includes(resource.id)?'pending' as const:resource.integration}))}));
        const currentGuestDeployments=Object.fromEntries(pipelineTargets().flatMap(team=>team.devices).flatMap(device=>{const job=this.currentGuestDeployment(device.deviceId);return job?[[device.deviceId,projectJob(job)]]:[];}));
        return Response.json({ flows, currentGuestDeployments, policies:this.policies.all(), cd:this.cdStatus(resourceSource), hostCd:this.hostCd.status(), desktopCd:this.desktopCd.status(), teams: pipelineTargets(), jobs, hostRolloutJobs, desktopRolloutJobs:this.desktopCd.rolloutJobs().map(projectJob), observations:[...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM observations LIMIT 20')].map(r=>{const value=JSON.parse(r.data) as PipelineObservation;if(value.health&&!value.health.sdk)value.health={...value.health,sdk:sdkReadinessUnknown(value.health.checkedAt)};return value;}), inventory: pipelineTargets().flatMap(t => t.devices.map(d => this.inventory(d.deviceId) ?? { deviceId: d.deviceId, observedAt: null, liveRuntimeCount: null })), localCanaryUrl: 'https://console.aglit.app' });
      }
      if(operation==='store-review-note'){
        const note=parseStoreReviewNote(body);
        await this.ctx.storage.transaction(async tx=>{
          const stores=await readMobileStoreObservations(this.env.SCOPED_REMOTE_DEVICES,async()=>(await tx.get<components['schemas']['PipelineSource']>('github-source'))?.mobileStores);
          const store=stores?.find(s=>s.store===note.store);
          if(!store||store.checkedAt!==note.expectedCheckedAt||Date.now()-store.checkedAt>180000||store.checkedAt>Date.now()||store.state!=='rejected'||store.version!==note.version||store.build!==note.build)throw new Conflict('Refresh the exact rejected store version before recording its reviewer message');
          await tx.put('mobile-store-review-note-'+note.store,{...note,recordedAt:Date.now(),actor:actor!} satisfies StoreReviewNote);
        });
        return Response.json({recorded:true});
      }
      if(operation==='source') {
        const source=await this.ctx.storage.get<components['schemas']['PipelineSource']>('github-source');
        if(!source||Date.now()-source.checkedAt>180000)return Response.json({error:'GitHub source observation is unavailable or stale'}, {status:503});
        const hostProducers=(await Promise.all(['mac','win'].map(platform=>this.ctx.storage.get<components['schemas']['PipelineHostProducerSummary']>('host-producers-'+platform)))).filter(Boolean);
        const notes=(await Promise.all(['app-store','google-play'].map(store=>this.ctx.storage.get<StoreReviewNote>('mobile-store-review-note-'+store)))).filter((note):note is StoreReviewNote=>Boolean(note));
        return Response.json({...source,hostProducers,mobileStores:withStoreReviewNotes(source.mobileStores,notes)});
      }
      if(operation==='control'&&(body as {action?:string})?.action==='adopt-host-cd-deployment'){
        const rollout=this.hostCd.recover(body,actor!);await this.scheduleCd();await this.notifyQueuedRunners();await this.scheduleRunnerWake();return Response.json({rollout});
      }
      if(operation==='control'&&(body as {action?:string})?.action==='configure-host-cd'){
        const input=parseHostCdControl(body);if(input.enabled&&input.channel==='production'&&!this.policies.read('desktop','production').deployEnabled)throw new Conflict('Enable the normal production transition before production host CD');const policy=this.hostCd.configure(input,actor!);const source=await this.ctx.storage.get<components['schemas']['PipelineSource']>('github-source');if(policy.enabled&&source&&source.checkedAt<=Date.now()&&Date.now()-source.checkedAt<=180000)this.hostCd.report(source.headSha,true,input.platform);await this.scheduleCd();await this.notifyQueuedRunners();await this.scheduleRunnerWake();return Response.json({policy});
      }
      if(operation==='control'&&['verify-host-features','renew-host-features','attempt-host-feature','review-host-features','authorize-host-prompt'].includes(String((body as {action?:string})?.action))){
        const control=parseHostControl(body);
        const result=this.ctx.storage.transactionSync(()=>{
          const prior=[...this.ctx.storage.sql.exec<{inputs:string;actor:string;result:string}>('SELECT inputs,actor,result FROM workflow_decisions WHERE request_id=?',control.requestId)][0];
          if(prior){if(prior.actor!==actor||prior.inputs!==JSON.stringify(control))throw new Conflict('Original host acceptance request changed');return JSON.parse(prior.result);}
          const job=this.read(control.deploymentId),release=job?.releaseId?this.read(job.releaseId):undefined;
          if(!job||!release||job.state!=='succeeded'||job.deploymentTarget!=='host-controller')throw new Conflict('Successful original host installation required');
          const current=job.hostAcceptance?.[control.deviceId];if((current?.revision??0)!==control.expectedRevision)throw new Conflict('Original host workflow changed; refresh');
          if([...this.ctx.storage.sql.exec('SELECT 1 FROM feature_leases WHERE device_id=? AND expires_at>? LIMIT 1',control.deviceId,Date.now())].length)throw new Conflict('Original feature observer still owns this device');
          const held=[...this.ctx.storage.sql.exec<{job_id:string}>('SELECT job_id FROM feature_holds WHERE device_id=?',control.deviceId)][0];if(held&&held.job_id!==job.id)throw new Conflict('Another original execution holds this device');
          if(this.hasActiveJob(other=>!['inventory','sanity','reconcile'].includes(other.action)&&pipelineOwnedDeviceIds(other).includes(control.deviceId),undefined,[control.deviceId]))throw new Conflict('Existing deployment owns the original device');
          let next=current;
          if(control.action==='renew-host-features'){
            if(this.featureHostProof.currentHostDeploymentId(control.deviceId)!==job.id||this.listenerFence()||!current||current.ownershipHeld||hostSteps.some(step=>current.steps[step].phase==='attempted')||current.promptAuthorization&&current.gates['native-security-prompt'].state!=='verified')throw new Conflict('Resolve the original host work and native security operation before renewal');
            const guest=this.currentGuestDeployment(control.deviceId);
            if(!guest||guest.id!==control.guestDeploymentId||guest.id===current.guestDeploymentId)throw new Conflict('Fresh newly installed original guest deployment required');
            const renewed=createHostAcceptance(job,release,guest,control.deviceId);
            this.ctx.storage.sql.exec('INSERT INTO host_feature_archive VALUES (?,?,?,?,?,?,?)',job.id,control.deviceId,current.guestDeploymentId,current.revision,Date.now(),actor!,JSON.stringify(current));
            next={...renewed,revision:current.revision+1};
          }else if(control.action==='verify-host-features'){
            if(this.listenerFence()&&!current?.ownershipHeld)throw new Conflict('Listener handoff fences new acceptance');
            const guest=this.currentGuestDeployment(control.deviceId);
            if(!guest)throw new Conflict('Successful original guest deployment required');
            next=current?{...current,requested:true,revision:current.revision+1,updatedAt:Date.now()}:createHostAcceptance(job,release,guest,control.deviceId);
          }else{
            if(!current||!current.requested)throw new Conflict('Original host acceptance plan required');
            if(control.action==='authorize-host-prompt'){
              if((control.kind==='windows-uac')!==(pipelineTargets().flatMap(t=>t.devices).find(d=>d.deviceId===current.deviceId)?.platform==='win'))throw Error('Native prompt kind differs from original guest platform');
              if(current.promptAuthorization||current.steps['native-prompt-before'].phase!=='prepared'||!current.scope)throw new Conflict('Preserve the original native prompt authorization');
              if(Object.values(current.steps).some(s=>s.executionId===control.originatingExecutionId))throw Error('Prompt origin must be the actual requested operation, not the diagnostic');
              next=structuredClone(current);next.promptAuthorization={originatingExecutionId:control.originatingExecutionId,kind:control.kind,operationDescription:control.operationDescription,authorization:control.authorization,actor:actor!,createdAt:Date.now()};next.updatedAt=Date.now();next.revision++;
            }else if(control.action==='review-host-features')next=reviewHostOutcome(current,control,actor!);
            else{
              if(this.featureHostProof.currentHostDeploymentId(control.deviceId)!==job.id||this.currentGuestDeployment(control.deviceId)?.id!==current.guestDeploymentId)throw new Conflict('Start a fresh original host check for the currently installed guest before new native actions');
              if(this.listenerFence()||current.gates['original-guest'].state!=='verified'||!current.scope)throw new Conflict('Authenticated original task and idle listener required');
              const step=control.step,index=hostSteps.indexOf(step);if(step==='native-prompt-resolve'&&!hasNativePromptTarget(current))throw new Conflict('The actual OS prompt has no verified canonical native target; preserve native controls and tool approvals');if(step.startsWith('native-prompt-')&&(!current.promptAuthorization||!current.evidence?.guest.originatingAudit||current.evidence.guest.originatingAudit.executionId!==current.promptAuthorization.originatingExecutionId||current.evidence.guest.originatingAudit.approvalPending))throw new Conflict('Actual originating operation and native authorization required; tool approvals remain pending');if(current.steps[step].phase!=='prepared'||hostSteps.slice(0,index).some(s=>current.steps[s].phase!=='observed'))throw new Conflict('Inspect earlier original execution; never replay');
              next=structuredClone(current);next.steps[step]={...next.steps[step],phase:'attempted',attemptedAt:Date.now(),codeSha256:control.codeSha256};next.ownershipHeld=true;next.updatedAt=Date.now();next.revision++;
              this.ctx.storage.sql.exec('INSERT INTO feature_holds VALUES (?,?) ON CONFLICT(device_id) DO UPDATE SET job_id=excluded.job_id',control.deviceId,job.id);
            }
          }
          job.hostAcceptance={...job.hostAcceptance,[control.deviceId]:next!};this.save(job);this.ctx.storage.sql.exec('INSERT OR IGNORE INTO host_feature_waiters VALUES (?,?,?)',job.id,control.deviceId,job.createdAt);
          const response={job};this.ctx.storage.sql.exec('INSERT INTO workflow_decisions VALUES (?,?,?,?)',control.requestId,JSON.stringify(control),actor!,JSON.stringify(response));return response;
        });await this.runnerSockets.notify(new Set(['commands']));return Response.json(result);
      }
      if(operation==='runner'&&['host-feature-pending','host-feature-claim','host-feature-observe','host-feature-block'].includes(String((body as {action?:string})?.action))){
        const input=body as Record<string,unknown>,action=input.action;strictObject(input,action==='host-feature-pending'?['action','platform','nativeDeviceId']:action==='host-feature-claim'?['action','deploymentId','deviceId','expectedRevision']:action==='host-feature-block'?['action','deploymentId','deviceId','expectedRevision','lease','reason']:['action','deploymentId','deviceId','expectedRevision','lease','observation']);
        return this.ctx.storage.transactionSync(()=>{
          if(action==='host-feature-pending'){
            const cursor=[...this.ctx.storage.sql.exec<{created_at:number;job_id:string;device_id:string}>('SELECT created_at,job_id,device_id FROM host_feature_cursor WHERE id=1')][0]??{created_at:0,job_id:'',device_id:''};
            type Row={created_at:number;job_id:string;device_id:string;data:string};
            const ids=nativeCommandDeviceIds(input.platform,input.nativeDeviceId,pipelineTargets().flatMap(team=>team.devices));
            const read=(direction:'after'|'through',limit:number)=>{const query=nativePendingQuery('host',ids,cursor,direction,limit);return query?[...this.ctx.storage.sql.exec<Row>(query.sql,...query.params)]:[];};
            const rows=read('after',4);if(rows.length<4)rows.push(...read('through',4-rows.length));const last=rows.at(-1);if(last)this.ctx.storage.sql.exec('INSERT INTO host_feature_cursor VALUES (1,?,?,?) ON CONFLICT(id) DO UPDATE SET created_at=excluded.created_at,job_id=excluded.job_id,device_id=excluded.device_id',last.created_at,last.job_id,last.device_id);return Response.json({checks:rows.flatMap(r=>{const check=(JSON.parse(r.data) as PipelineJob).hostAcceptance?.[r.device_id];return check?.requested?[check]:[];})});
          }
          if(typeof input.deploymentId!=='string'||!idPattern.test(input.deploymentId)||typeof input.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(input.deviceId)||!Number.isSafeInteger(input.expectedRevision))throw Error('Closed original host outcome required');
          const job=this.read(input.deploymentId),current=job?.hostAcceptance?.[input.deviceId];if(!job||job.state!=='succeeded'||!current?.requested||current.revision!==input.expectedRevision)throw new Conflict('Host workflow changed');
          const owner=[...this.ctx.storage.sql.exec<{lease:string;expires_at:number}>('SELECT lease,expires_at FROM feature_leases WHERE job_id=? AND device_id=?',job.id,current.deviceId)][0];
          if(action==='host-feature-claim'){
            if(this.listenerFence()&&!current.ownershipHeld||this.hasActiveJob(j=>!['inventory','sanity','reconcile'].includes(j.action)&&pipelineOwnedDeviceIds(j).includes(current.deviceId),undefined,[current.deviceId]))throw new Conflict('Existing operation owns device');
            const held=[...this.ctx.storage.sql.exec<{job_id:string}>('SELECT job_id FROM feature_holds WHERE device_id=?',current.deviceId)][0];if(held&&held.job_id!==job.id||[...this.ctx.storage.sql.exec('SELECT 1 FROM feature_leases WHERE device_id=? AND expires_at>? LIMIT 1',current.deviceId,Date.now())].length)throw new Conflict('Original device already has an observer');const lease=crypto.randomUUID(),leaseExpiresAt=Date.now()+600000;this.ctx.storage.sql.exec('INSERT INTO feature_leases VALUES (?,?,?,?) ON CONFLICT(job_id,device_id) DO UPDATE SET lease=excluded.lease,expires_at=excluded.expires_at',job.id,current.deviceId,lease,leaseExpiresAt);return Response.json({check:{...current,lease,leaseExpiresAt}});
          }
          if(!owner||owner.lease!==input.lease||owner.expires_at<=Date.now())throw new Conflict('Original host observer lease expired');
          let next=current;
          if(action==='host-feature-observe')next=applyHostObservation(current,input.observation);
          else{if(!['ownership-uncertain','scope-unavailable','host-unavailable','source-mismatch','sdk-unavailable'].includes(String(input.reason)))throw Error('Closed host blocker required');next=structuredClone(current);next.updatedAt=Date.now();next.revision++;for(const g of Object.values(next.gates)){g.state='blocked';g.reason=input.reason as 'ownership-uncertain';g.checkedAt=Date.now();}this.ctx.storage.sql.exec('DELETE FROM host_feature_waiters WHERE job_id=? AND device_id=?',job.id,current.deviceId);}
          // Observer never dispatches; release only its short worker lease. Durable
          // original-execution hold remains until real outcomes and owned close exist.
          this.ctx.storage.sql.exec('DELETE FROM feature_leases WHERE job_id=? AND device_id=?',job.id,current.deviceId);if(!next.ownershipHeld)this.ctx.storage.sql.exec('DELETE FROM feature_holds WHERE device_id=? AND job_id=?',current.deviceId,job.id);
          if(!next.ownershipHeld||hostSteps.some(s=>next.steps[s].phase==='attempted'&&Date.now()-next.steps[s].attemptedAt>300000))this.ctx.storage.sql.exec('DELETE FROM host_feature_waiters WHERE job_id=? AND device_id=?',job.id,current.deviceId);
          job.hostAcceptance={...job.hostAcceptance,[current.deviceId]:next};this.save(job);return Response.json({check:next});
        });
      }
      if(operation==='control'&&(body as {action?:string})?.action==='review-guest-ui'){
        const control=parseGuestUiReview(body);
        const result=this.ctx.storage.transactionSync(()=>{
          const prior=[...this.ctx.storage.sql.exec<{inputs:string;actor:string;result:string}>('SELECT inputs,actor,result FROM workflow_decisions WHERE request_id=?',control.requestId)][0];
          if(prior){if(prior.actor!==actor||prior.inputs!==JSON.stringify(control))throw new Conflict('Original product review identity changed');return JSON.parse(prior.result);}
          const job=this.currentGuestDeployment(control.deviceId),current=job?.featureAcceptance?.[control.deviceId],host=this.read(control.hostDeploymentId),release=host?.releaseId?this.read(host.releaseId):undefined;
          if(!job||job.id!==control.deploymentId||!current||this.featureHostProof.currentHostDeploymentId(control.deviceId)!==control.hostDeploymentId||[...this.ctx.storage.sql.exec('SELECT 1 FROM feature_leases WHERE device_id=? AND expires_at>? LIMIT 1',control.deviceId,Date.now())].length||this.hasActiveJob(other=>!['inventory','sanity','reconcile'].includes(other.action)&&pipelineOwnedDeviceIds(other).includes(control.deviceId),undefined,[control.deviceId]))throw new Conflict('Fresh original product deployment must be available and unowned');
          const next=reviewGuestUi(current,job,host,release,this.inventory(control.deviceId),control,actor!);
          job.featureAcceptance={...job.featureAcceptance,[control.deviceId]:next};this.save(job);
          const result={job};this.ctx.storage.sql.exec('INSERT INTO workflow_decisions VALUES (?,?,?,?)',control.requestId,JSON.stringify(control),actor!,JSON.stringify(result));return result;
        });
        await this.scheduleCd();await this.notifyQueuedRunners();return Response.json(result);
      }
      if(operation==='control'&&(body as {action?:string})?.action==='verify-features'){
        const control=parseVerifyFeatures(body);
        const result=this.ctx.storage.transactionSync(()=>{
          const prior=[...this.ctx.storage.sql.exec<{inputs:string;actor:string;result:string}>('SELECT inputs,actor,result FROM workflow_decisions WHERE request_id=?',control.requestId)][0];
          if(prior){if(prior.actor!==actor||prior.inputs!==JSON.stringify(control))throw new Conflict('Feature request identity changed');return JSON.parse(prior.result);}
          const job=this.read(control.deploymentId),release=job?.releaseId?this.read(job.releaseId):undefined;
          if(!job||!release)throw new Conflict('Original deployment and sealed release required');
          const current=job.featureAcceptance?.[control.deviceId];
          if((current?.revision??0)!==control.expectedRevision)throw new Conflict('Feature workflow changed; refresh original outcome');
          const activeLease=[...this.ctx.storage.sql.exec<{expires_at:number}>('SELECT expires_at FROM feature_leases WHERE job_id=? AND device_id=?',job.id,control.deviceId)][0];
          if(activeLease&&activeLease.expires_at>Date.now())throw new Conflict('Original feature worker still owns this outcome');
          this.requestGuestAcceptance(job,release,control.deviceId,true);
          const result={job};this.ctx.storage.sql.exec('INSERT INTO workflow_decisions VALUES (?,?,?,?)',control.requestId,JSON.stringify(control),actor!,JSON.stringify(result));return result;
        });
        await this.runnerSockets.notify(new Set(['commands']));return Response.json(result);
      }
      if(operation==='runner'&&['feature-pending','feature-claim','feature-attempt','feature-observe','feature-block'].includes(String((body as {action?:string})?.action))){
        const input=body as Record<string,unknown>,action=input.action;
        strictObject(input,action==='feature-pending'?['action','platform','nativeDeviceId']:action==='feature-claim'?['action','deploymentId','deviceId','expectedRevision']:action==='feature-attempt'?['action','deploymentId','deviceId','expectedRevision','lease','step']:action==='feature-block'?['action','deploymentId','deviceId','expectedRevision','lease','reason']:['action','deploymentId','deviceId','expectedRevision','lease','observation']);
        if(action==='feature-pending'){
          return this.ctx.storage.transactionSync(()=>{
            const cursor=[...this.ctx.storage.sql.exec<{created_at:number;job_id:string;device_id:string}>('SELECT created_at,job_id,device_id FROM feature_poll_cursor WHERE id=1')][0]??{created_at:0,job_id:'',device_id:''};
            type Row={created_at:number;job_id:string;device_id:string;data:string};
            const ids=nativeCommandDeviceIds(input.platform,input.nativeDeviceId,pipelineTargets().flatMap(team=>team.devices));
            const read=(direction:'after'|'through',limit:number)=>{const query=nativePendingQuery('guest',ids,cursor,direction,limit);return query?[...this.ctx.storage.sql.exec<Row>(query.sql,...query.params)]:[];};
            const rows=read('after',4);if(rows.length<4)rows.push(...read('through',4-rows.length));
            const last=rows.at(-1);if(last)this.ctx.storage.sql.exec('INSERT INTO feature_poll_cursor VALUES (1,?,?,?) ON CONFLICT(id) DO UPDATE SET created_at=excluded.created_at,job_id=excluded.job_id,device_id=excluded.device_id',last.created_at,last.job_id,last.device_id);
            return Response.json({checks:rows.flatMap(row=>{const job=JSON.parse(row.data) as PipelineJob,prior=job.featureAcceptance?.[row.device_id],value=prior?extendAcceptancePlan(prior):undefined;if(value&&value!==prior){job.featureAcceptance={...job.featureAcceptance,[row.device_id]:value};this.save(job);}return value&&value.requested?[value]:[];})});
          });
        }
        if(typeof input.deploymentId!=='string'||!idPattern.test(input.deploymentId)||typeof input.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(input.deviceId)||!Number.isSafeInteger(input.expectedRevision))throw Error('Closed original feature owner required');
        const binding=action==='feature-observe'?this.read(input.deploymentId as string)?.featureAcceptance?.[input.deviceId as string]:undefined;
        const workGoalSha256=binding?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(featureWorkGoal(binding.deploymentId,binding.deviceId,binding.sourceCommit))))).map(value=>value.toString(16).padStart(2,'0')).join(''):null;
        const delegationVerified=binding?await verifyDelegationEvidence(binding,parseFeatureObservation(input.observation)):false;
        return this.ctx.storage.transactionSync(()=>{
          const job=this.read(input.deploymentId as string),current=job?.featureAcceptance?.[input.deviceId as string];
          if(!job||job.state!=='succeeded'||!['canary','promote'].includes(job.action)||!current||!current.requested||current.revision!==input.expectedRevision)throw new Conflict('Feature workflow revision changed');
          if(this.hasActiveJob(other=>!['inventory','sanity','reconcile'].includes(other.action)&&pipelineOwnedDeviceIds(other).includes(current.deviceId),undefined,[current.deviceId]))throw new Conflict('Existing deployment owns this original device');
          const owner=[...this.ctx.storage.sql.exec<{lease:string;expires_at:number}>('SELECT lease,expires_at FROM feature_leases WHERE job_id=? AND device_id=?',job.id,current.deviceId)][0];
          if(action==='feature-claim'){
            if(this.listenerFence()&&!current.ownershipHeld)throw new Conflict('Command listener handoff fences new feature ownership');
            const hold=[...this.ctx.storage.sql.exec<{job_id:string}>('SELECT job_id FROM feature_holds WHERE device_id=?',current.deviceId)][0];if(hold&&hold.job_id!==job.id)throw new Conflict('Original unresolved audit owns this device');
            if([...this.ctx.storage.sql.exec('SELECT 1 FROM feature_leases WHERE device_id=? AND expires_at>? LIMIT 1',current.deviceId,Date.now())].length)throw new Conflict('An original device feature outcome already has a worker');
            const lease=crypto.randomUUID(),leaseExpiresAt=Date.now()+300000;
            this.ctx.storage.sql.exec('INSERT INTO feature_leases VALUES (?,?,?,?) ON CONFLICT(job_id,device_id) DO UPDATE SET lease=excluded.lease,expires_at=excluded.expires_at',job.id,current.deviceId,lease,leaseExpiresAt);
            return Response.json({check:{...current,lease,leaseExpiresAt}});
          }
          if(!owner||owner.lease!==input.lease||owner.expires_at<=Date.now())throw new Conflict('Original feature lease expired; inspect original execution IDs');
          let next=current;
          if(action==='feature-block'){
            if(!["ownership-uncertain","sdk-unavailable","source-mismatch","identity-mismatch","scope-unavailable","sdk-auth-denied","sdk-endpoint-unavailable","sdk-timeout","sdk-protocol-invalid","sdk-configuration-invalid"].includes(String(input.reason)))throw Error('Closed feature blocker required');
            next=structuredClone(current);next.revision++;next.updatedAt=Date.now();
            if(input.reason==='source-mismatch'||input.reason==='identity-mismatch'){
              for(const gate of Object.values(next.gates))if(gate.state==='verified'){gate.state='blocked';gate.reason=input.reason;gate.checkedAt=Date.now();}
              next.gates.identity={...next.gates.identity,state:'blocked',reason:input.reason,checkedAt:Date.now()};
            }
            for(const name of ['sdk','audited-terminal','file-search'] as const)if(name==='sdk'||next.gates[name].state!=='verified')next.gates[name]={...next.gates[name],state:'blocked',reason:input.reason as 'ownership-uncertain',checkedAt:Date.now()};
            this.ctx.storage.sql.exec('DELETE FROM feature_leases WHERE job_id=? AND device_id=?',job.id,current.deviceId);
            this.ctx.storage.sql.exec('DELETE FROM feature_waiters WHERE job_id=? AND device_id=?',job.id,current.deviceId);
          }else if(action==='feature-attempt'){
            if(typeof input.step!=='string'||!featureSteps.includes(input.step as typeof featureSteps[number]))throw Error('Unknown feature step');
            const step=input.step as typeof featureSteps[number];if(featureSteps.slice(0,featureSteps.indexOf(step)).some(previous=>current.steps[previous].phase!=='observed'))throw new Conflict('Earlier original execution remains unresolved');if(current.steps[step].phase!=='prepared')throw new Conflict('Original feature execution was already attempted; inspect it');
            next=structuredClone(current);next.steps[step].phase='attempted';next.steps[step].attemptedAt=Date.now();next.ownershipHeld=true;next.revision++;next.updatedAt=Date.now();
            this.ctx.storage.sql.exec('INSERT INTO feature_holds VALUES (?,?) ON CONFLICT(device_id) DO UPDATE SET job_id=excluded.job_id',current.deviceId,job.id);
            this.ctx.storage.sql.exec('UPDATE feature_leases SET expires_at=? WHERE job_id=? AND device_id=?',Date.now()+300000,job.id,current.deviceId);
          }else{
            next=this.featureHostProof.apply(acceptanceProjection(applyFeatureObservation({...current,lease:owner.lease,leaseExpiresAt:owner.expires_at},input.observation,Date.now(),workGoalSha256,delegationVerified)),job,this.inventory(current.deviceId));
            if(next.ownershipHeld)this.ctx.storage.sql.exec('UPDATE feature_leases SET expires_at=? WHERE job_id=? AND device_id=?',Date.now()+300000,job.id,current.deviceId);
            else{this.ctx.storage.sql.exec('DELETE FROM feature_leases WHERE job_id=? AND device_id=?',job.id,current.deviceId);this.ctx.storage.sql.exec('DELETE FROM feature_holds WHERE device_id=? AND job_id=?',current.deviceId,job.id);}
            if(featureSteps.some(step=>next.steps[step].phase==='attempted'&&Date.now()-next.steps[step].attemptedAt>300000)&&next.gates['audited-terminal'].reason==='record-missing'||featureSteps.every(step=>next.steps[step].phase==='observed')||next.gates['audited-terminal'].reason==='scope-paused'&&!next.ownershipHeld||next.gates['audited-terminal'].reason==='scope-unavailable'&&!next.ownershipHeld)this.ctx.storage.sql.exec('DELETE FROM feature_waiters WHERE job_id=? AND device_id=?',job.id,current.deviceId);
          }
          job.featureAcceptance={...job.featureAcceptance,[current.deviceId]:next};this.save(job);return Response.json({check:{...next,lease:action==='feature-attempt'||action==='feature-observe'&&next.ownershipHeld?owner.lease:null,leaseExpiresAt:action==='feature-attempt'||action==='feature-observe'&&next.ownershipHeld?Date.now()+300000:0}});
        });
      }
      if(operation==='control'){
        const control=parseControl(body);
        if(control.action==='renew-host-features'||control.action==='verify-host-features'||control.action==='attempt-host-feature'||control.action==='review-host-features'||control.action==='authorize-host-prompt')throw Error('Host acceptance uses its dedicated transaction');
        if(control.action==='review-guest-ui')throw Error('Product image review uses its dedicated transaction');
        if(control.action==='verify-features')throw Error('Feature controls use their dedicated acceptance transaction');
        if(control.action==='configure-host-cd'||control.action==='adopt-host-cd-deployment')throw Error('Host CD uses its dedicated policy transaction');
        if(control.action==='bypass-workflow'||control.action==='retry-workflow'||control.action==='bypass-capacity')return this.ctx.storage.transactionSync(()=>{
          const prior=[...this.ctx.storage.sql.exec<{inputs:string;actor:string;result:string}>('SELECT inputs,actor,result FROM workflow_decisions WHERE request_id = ?',control.requestId)][0];
          if(prior){if(prior.actor!==actor||prior.inputs!==JSON.stringify(control))throw new Conflict('Workflow decision key belongs to different inputs or operator');return Response.json(JSON.parse(prior.result));}
          const job=this.read(control.deploymentId),step=this.read(control.workflowId),policy=this.policies.read('desktop',control.channel);
          if(!job||job.state!=='queued'||job.action!==(control.channel==='canary'?'canary':'promote')||job.workflowPolicyRevision!==control.expectedRevision||policy.revision!==control.expectedRevision||!step||step.workflowForDeploy!==job.id||!this.workflows(job).some(s=>s.id===step.id))throw new Conflict('Refresh the exact failed workflow before bypassing');
          if(control.action==='bypass-capacity'){
            if(step.action!=='maintenance'||step.deviceIds.length!==1)throw new Conflict('Capacity exception requires one cleanup workflow');
            const id=step.deviceIds[0],stored=this.inventory(id)?.computerMetrics;
            const row=[...this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM observations WHERE device_id = ?',id)][0];
            const observed=row?(JSON.parse(row.data) as PipelineObservation).computerMetrics:undefined;
            const metrics=observed&&(!stored||observed.sampledAt>stored.sampledAt)?observed:stored;
            if(!metrics||metrics.sampledAt>Date.now()||Date.now()-metrics.sampledAt>120000||metrics.diskFreeBytes===null||metrics.diskFreeBytes<0||metrics.diskFreeBytes>=50e9)throw new Conflict('Fresh below-target disk capacity is required');
            const sanity=this.workflows(job).find(child=>child.action==='sanity'&&child.deviceIds.length===1&&child.deviceIds[0]===id);
            if(!sanity||sanity.state!=='succeeded')throw new Conflict('Device sanity must pass before a capacity exception');
          }else if(!(step.state==='failed'||Object.values(step.maintenanceCompletion??{}).some(c=>c.state==='failed')))throw new Conflict('Refresh the exact failed workflow before bypassing');
          if(control.action==='retry-workflow'){
            if(!['sanity','maintenance'].includes(step.action)||step.deviceIds.length!==1||(step.workflowAttempt??1)>=10)throw new Conflict('Workflow retry limit reached');
            const command:PipelineCommand={action:step.action as 'sanity'|'maintenance',requestId:control.requestId,channel:control.channel,deviceId:step.deviceIds[0]};
            const retry:PipelineJob & {command:PipelineCommand}={...command,command,id:crypto.randomUUID(),actor:actor!,deviceIds:step.deviceIds,createdAt:Date.now(),updatedAt:Date.now(),state:'queued',workflowForDeploy:job.id,workflowAttempt:(step.workflowAttempt??1)+1};this.save(retry);
            this.ctx.storage.sql.exec('INSERT INTO workflow_decisions VALUES (?,?,?,?)',control.requestId,JSON.stringify(control),actor!,JSON.stringify({job:retry}));return Response.json({job:retry});
          }
          if(!job.workflowBypasses?.some(b=>b.workflowId===step.id)){Object.assign(job,{workflowBypasses:[...(job.workflowBypasses??[]),{workflowId:step.id,actor:actor!,reason:control.reason.trim(),createdAt:Date.now(),...(control.action==='bypass-capacity'?{kind:'capacity' as const}:{})}]});this.save(job);}
          this.ctx.storage.sql.exec('INSERT INTO workflow_decisions VALUES (?,?,?,?)',control.requestId,JSON.stringify(control),actor!,JSON.stringify({job}));
          return Response.json({job});
        });
        let downloadAdoptionSource:components['schemas']['PipelineSource']|undefined;
        if(control.action==='configure'&&control.flowId==='downloads'&&control.channel==='production'&&control.deployEnabled&&control.autoDeployEnabled){
          downloadAdoptionSource=await this.ctx.storage.get<components['schemas']['PipelineSource']>('github-source');
          if(!downloadAdoptionSource||downloadAdoptionSource.checkedAt>Date.now()||Date.now()-downloadAdoptionSource.checkedAt>180000)throw new Conflict('Fresh verified master observation required before enabling customer download automation');
        }
        const updated=this.policies.update(control,control.action==='complete-step'?this.read(control.releaseId):undefined,actor!);
        if(control.action==='configure'){
          if(control.flowId==='downloads'&&control.channel==='production'&&control.deployEnabled&&control.autoDeployEnabled){
            const source=downloadAdoptionSource!;
            for(const resource of ['customer-download-mac','customer-download-win'] as const)this.ctx.storage.sql.exec('INSERT OR IGNORE INTO cd_targets(resource_id,desired_sha,reported_at) VALUES(?,?,?)',resource,source.headSha,source.checkedAt);
          }
          if(control.flowId==='desktop'&&control.autoDeployEnabled){const source=await this.ctx.storage.get<components['schemas']['PipelineSource']>('github-source');if(source&&source.checkedAt<=Date.now()&&Date.now()-source.checkedAt<=180000)this.desktopCd.report(source.headSha,true);}await this.scheduleCd();await this.notifyQueuedRunners();await this.scheduleRunnerWake();}
        return Response.json(updated);
      }
      if (operation === 'command') {
        const command = body as PipelineCommand;
        if(command.action==='build'&&command.sourceBranch)throw new Conflict('GitHub code-only builds are retired');
        if((command.action==='canary'||command.action==='promote')&&command.releaseId&&Object.values(this.read(command.releaseId)?.build?.modes??{}).includes('runtime'))throw new Conflict('GitHub runtime candidates are retired; select a native installer');
        if (!['build','resource-release'].includes(command.action) && !(command.action==='reconcile'&&this.read(command.targetJobId)?.action==='resource-release') && !this.env.PIPELINE_RUNNER_TOKEN) throw new Conflict('Device runner credential is not configured');
        if (command.action === 'build'||command.action==='resource-release') {
          if (!this.env.PIPELINE_BUILD_TOKEN) throw new Conflict('Runner credential is not configured');
          if(this.env.PIPELINE_GITHUB_TOKEN){
            const commit = await (await github(this.env, '/commits/' + command.sha)).json() as { sha: string };
            if (commit.sha !== command.sha) throw new Conflict('GitHub revision mismatch');
          }else{
            const source=await this.ctx.storage.get<{checkedAt:number;commits:{sha:string}[];runtimeBranches?:{name:string;sha:string}[]}>('github-source');
            if(!source||Date.now()-source.checkedAt>180000||!source.commits.some(c=>c.sha===command.sha))throw new Conflict('Select a fresh observed GitHub master revision');
          }
        }
        if(command.action==='resource-release'){const source=await this.ctx.storage.get<{checkedAt:number;resourceAdapters?:string[]}>('github-source');if(!source||Date.now()-source.checkedAt>180000||!(isDownloadResource(command.resourceId)?this.downloadProducer(command.resourceId,command.sha):source.resourceAdapters?.includes(command.resourceId)))throw new Conflict('A fresh managed resource adapter observation is required');}
        if(command.action==='resource-release'&&command.pairedMobileRelease){
          const source=await this.ctx.storage.get<{checkedAt:number;commits:{sha:string;pairedMobileRelease?:boolean}[]}>('github-source');
          if(!source||Date.now()-source.checkedAt>180000||!source.commits.some(c=>c.sha===command.sha&&c.pairedMobileRelease===true))throw new Conflict('Selected source has no verified paired mobile release adapter');
        }
        if(command.action==='resource-release'&&command.compileOnly){
          const source=await this.ctx.storage.get<{checkedAt:number;commits:{sha:string;iosCompileOnly?:boolean}[]}>('github-source');
          if(!source||Date.now()-source.checkedAt>180000||!source.commits.some(c=>c.sha===command.sha&&c.iosCompileOnly===true))throw new Conflict('Selected source has no verified compilation-only adapter');
        }
        if(command.action==='resource-release'&&command.automaticPublication){
          const source=await this.ctx.storage.get<components['schemas']['PipelineSource']>('github-source');
          if(!source||Date.now()-source.checkedAt>180000||!source.commits.some(c=>c.sha===command.sha&&c.iosAutomaticPublication===true))throw new Conflict('Selected source has no verified automatic App Store publication adapter');
        }
        if(command.action==='resource-release'&&command.submitForReview){
          const source=await this.ctx.storage.get<{checkedAt:number;commits:{sha:string;iosReviewSubmission?:boolean;iosCompileOnly?:boolean}[]}>('github-source');
          if(!source||Date.now()-source.checkedAt>180000||!source.commits.some(c=>c.sha===command.sha&&c.iosReviewSubmission===true))throw new Conflict('Selected source has no verified manual iOS review adapter');
        }
        const { job } = this.command(command,actor!);
        return Response.json({ job });
      }
      // Future API operations travel through the device bridge unchanged.
      // An unrecognized operation must never inherit a runner action's scope.
      if(operation!=='runner'&&operation!=='build-runner')throw Error('Unknown Pipeline operation');
      if(operation==='build-runner'&&(body as {action?:string}).action==='cd-cursor'){
        strictObject(body,['action']);return Response.json({version:1,platformHostSourceObservationSupported:true,customerDownloadProducerSupported:true,deliverySourcePinsSupported:true,deliverySourceShas:this.deliveryPins(),deliveryBaselines:this.deliveryBaselines(),hostSources:(['mac','win'] as const).flatMap(platform=>{const sourceCommit=this.hostCd.desired(platform);return sourceCommit?[{platform,sourceCommit}]:[];}),headSha:this.cdCursor()?.head_sha??null,mobileSourceShas:[...new Set(this.cdTargets().filter(t=>isMobileCdResource(t.resource_id)).map(t=>t.desired_sha))],downloadSourceShas:[...new Set(this.cdTargets().filter(t=>isDownloadResource(t.resource_id)).map(t=>t.desired_sha))],downloadSources:this.cdTargets().filter(t=>isDownloadResource(t.resource_id)).map(t=>({platform:downloadPlatform(t.resource_id),sourceCommit:t.desired_sha}))});
      }
      if(operation==='build-runner'&&(body as {action?:string}).action==='cd-report'){
        strictObject(body,['action','baseSha','headSha','checkedAt','paths','truncated','comparisons']);
        const report=body as {baseSha:string|null;headSha:string;checkedAt:number;paths:string[];truncated:boolean;comparisons?:{baseSha:string;paths:string[]}[]};
        const validPaths=(paths:unknown):paths is string[]=>Array.isArray(paths)&&paths.length<=2000&&new Set(paths).size===paths.length&&paths.every(path=>typeof path==='string'&&path.length>=1&&path.length<=300&&!path.startsWith('/')&&!path.includes('..')&&!path.includes('\\'));
        if(report.baseSha!==null&&!/^[a-f0-9]{40}$/.test(report.baseSha)||!/^[a-f0-9]{40}$/.test(report.headSha)||
          !Number.isSafeInteger(report.checkedAt)||Math.abs(Date.now()-report.checkedAt)>60000||typeof report.truncated!=='boolean'||
          !Array.isArray(report.paths)||report.paths.length>2000||new Set(report.paths).size!==report.paths.length||
          report.paths.some(path=>typeof path!=='string'||path.length<1||path.length>300||path.startsWith('/')||path.includes('..')||path.includes('\\'))||
          report.baseSha===null&&report.paths.length!==0||report.truncated)throw Error('Invalid or incomplete GitHub change report');
        if(report.comparisons!==undefined){if(!Array.isArray(report.comparisons)||report.comparisons.length>12||new Set(report.comparisons.map(c=>c?.baseSha)).size!==report.comparisons.length)throw Error('Invalid delivery comparisons');for(const comparison of report.comparisons){strictObject(comparison,['baseSha','paths']);if(!/^[a-f0-9]{40}$/.test(comparison.baseSha)||!validPaths(comparison.paths))throw Error('Incomplete delivery comparison');}}
        const source=await this.ctx.storage.get<{headSha:string;checkedAt:number}>('github-source');
        if(!source||source.headSha!==report.headSha||Date.now()-source.checkedAt>180000)throw new Conflict('Exact fresh observed master head required');
        const result=this.ctx.storage.transactionSync(()=>{
          const cursor=this.cdCursor();
          if((cursor?.head_sha??null)!==report.baseSha)throw new Conflict('GitHub change cursor moved; compare again');
          const previousUnsupported=cursor?JSON.parse(cursor.unsupported) as string[]:[],advanced=report.baseSha!==report.headSha;
          // A repeated head may reconcile an added adapter, but its supplied
          // paths cannot claim a new source change or restart native rollouts.
          const changes=changedCdResources(advanced?report.paths:[],previousUnsupported);
          if(!advanced&&JSON.stringify(previousUnsupported)===JSON.stringify(changes.unsupportedPackages))return {observed:true,resources:[]};
          const baselines=this.deliveryBaselines(),comparisonFor=(scope:string)=>{const base=baselines.find(b=>b.scope===scope);const comparison=base&&report.comparisons?.find(c=>c.baseSha===base.sourceCommit);return comparison?{source:base!.sourceCommit,paths:comparison.paths}:undefined;};
          if(report.comparisons?.some(c=>!baselines.some(b=>b.sourceCommit===c.baseSha)))throw new Conflict('Verified delivery baseline moved; compare again');
          if(report.baseSha!==null&&advanced){
            const unchangedDesktop:Partial<Record<'mac'|'win',string>>={};
            for(const platform of ['mac','win'] as const){const host=comparisonFor('host-'+platform),desktop=comparisonFor('desktop-'+platform);this.hostCd.report(report.headSha,changesHostDelivery(report.paths),platform,host&&!changesHostDelivery(host.paths)?host.source:undefined);if(desktop&&!changesDesktopDelivery(desktop.paths))unchangedDesktop[platform]=desktop.source;}
            this.desktopCd.report(report.headSha,changesDesktopDelivery(report.paths),{...report,action:'cd-report'},unchangedDesktop);
          }
          const unsupported=changes.unsupportedPackages;
          this.ctx.storage.sql.exec('INSERT INTO cd_cursor VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET head_sha=excluded.head_sha,unsupported=excluded.unsupported',report.headSha,JSON.stringify(unsupported));
          if(report.baseSha!==null){
            // Net equality is tied to the original verified receipt. An unrelated
            // head retains its relevant pin; a revert can return to the deployed pin.
            for(const resourceId of cdResourceIds){const comparison=comparisonFor(resourceId),unchanged=comparison&&!changedCdResources(comparison.paths).resources.includes(resourceId);if(changes.resources.includes(resourceId)||unchanged)this.ctx.storage.sql.exec('INSERT INTO cd_targets VALUES (?,?,?) ON CONFLICT(resource_id) DO UPDATE SET desired_sha=excluded.desired_sha,reported_at=excluded.reported_at',resourceId,unchanged?comparison!.source:report.headSha,report.checkedAt);}
          }
          return {observed:true,resources:changes.resources,unsupportedPackages:unsupported};
        });
        await this.scheduleCd();await this.notifyQueuedRunners();await this.scheduleRunnerWake();return Response.json(result);
      }
      if(operation==='build-runner' && (body as {action?:string}).action==='source') {
        strictObject(body,['action','source']);const value=(body as {source:unknown}).source;
        strictObject(value,['branch','headSha','checkedAt','commits','resourceAdapters','runtimeBranches','hostProducers','downloadProducers','modelProxy','mobileStores']);const source=value as components['schemas']['PipelineSource'];
        if(source.branch!=='master'||!Array.isArray(source.commits)||!source.commits.length||source.commits.length>20||!Number.isFinite(source.checkedAt)||Math.abs(Date.now()-source.checkedAt)>60000)throw Error('Invalid source observation');
        for(const c of source.commits){strictObject(c,['sha','message','committedAt','url','pairedMobileRelease','iosReviewSubmission','iosAutomaticPublication','iosCompileOnly']);if(!/^[a-f0-9]{40}$/.test(c.sha)||c.pairedMobileRelease!==undefined&&typeof c.pairedMobileRelease!=='boolean'||c.iosReviewSubmission!==undefined&&typeof c.iosReviewSubmission!=='boolean'||c.iosAutomaticPublication!==undefined&&typeof c.iosAutomaticPublication!=='boolean'||c.iosCompileOnly!==undefined&&typeof c.iosCompileOnly!=='boolean'||typeof c.message!=='string'||c.message.length>500||!Number.isFinite(Date.parse(c.committedAt))||c.url!=='https://github.com/Aglit-AI/monorepo/commit/'+c.sha)throw Error('Invalid GitHub commit');}
        if(source.resourceAdapters!==undefined&&(!Array.isArray(source.resourceAdapters)||source.resourceAdapters.length>8||new Set(source.resourceAdapters).size!==source.resourceAdapters.length||source.resourceAdapters.some(id=>!['public-worker','testflight','google-play','website','web-app','model-proxy','customer-download-mac','customer-download-win'].includes(id))))throw Error('Invalid resource adapter observation');
        if(source.downloadProducers!==undefined){
          if(!nativeBuild||!this.qualifiedDownloadCaller('customer-download-'+nativeBuild.platform,nativeBuild))throw Error('Qualified original platform required for download producer replacement');
          if(!Array.isArray(source.downloadProducers)||source.downloadProducers.length>2||new Set(source.downloadProducers.map(p=>p?.platform)).size!==source.downloadProducers.length)throw Error('Bounded platform download producers required');
          for(const raw of source.downloadProducers){const p=parseDownloadProducer(raw,source.checkedAt);if(!source.commits.some(c=>c.sha===p.sourceCommit)||!this.qualifiedDownloadCaller('customer-download-'+p.platform,nativeBuild))throw Error('Original qualified native download producer socket required');}
        }
        if(source.modelProxy!==undefined)parseModelProxyStatus(source.modelProxy);
        if(source.mobileStores!==undefined)parseMobileStores(source.mobileStores);
        if(source.hostProducers!==undefined){
          if(!Array.isArray(source.hostProducers)||source.hostProducers.length>2||new Set(source.hostProducers.map(s=>s?.platform)).size!==source.hostProducers.length)throw Error('Invalid platform host producer observation');
          const targets=pipelineTargets().flatMap(team=>team.devices);
          for(const summary of source.hostProducers){
            strictObject(summary,['platform','observedAt','count','producers']);
            if(Object.keys(summary).length!==4||!['mac','win'].includes(summary.platform)||summary.observedAt!==source.checkedAt||!Number.isSafeInteger(summary.observedAt)||!Number.isSafeInteger(summary.count)||summary.count<0||summary.count>100||!Array.isArray(summary.producers)||summary.count!==summary.producers.length)throw Error('Invalid host producer observation');
            for(const producer of summary.producers){
              strictObject(producer,['platform','sourceCommit','deviceIds','buildFlavor','admission']);
              if(Object.keys(producer).length!==(producer.admission?5:4)||producer.platform!==summary.platform||!['customer-full','managed-existing-vm'].includes(producer.buildFlavor)||typeof producer.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(producer.sourceCommit)||!Array.isArray(producer.deviceIds)||producer.deviceIds.length<1||producer.deviceIds.length>32||new Set(producer.deviceIds).size!==producer.deviceIds.length||producer.deviceIds.some(id=>typeof id!=='string'||!/^[a-f0-9]{16}$/.test(id)||!targets.some(target=>target.deviceId===id&&target.platform===producer.platform)))throw Error('Closed original host producer targets required');
              if(producer.admission){const ref=await verifyHostProducerAdmission(producer.admission);if((ref.sourceCommit!==source.headSha&&ref.sourceCommit!==this.hostCd.desired(producer.platform))||!source.commits.some(c=>c.sha===ref.sourceCommit)||ref.sourceCommit!==producer.sourceCommit||ref.platform!==producer.platform||ref.buildFlavor!==producer.buildFlavor||JSON.stringify(ref.deviceIds)!==JSON.stringify(producer.deviceIds))throw Error('Host producer summary differs from immutable admission');}
            }
          }
        }
        if(source.runtimeBranches!==undefined){
          if(!Array.isArray(source.runtimeBranches)||source.runtimeBranches.length>20||new Set(source.runtimeBranches.map(b=>b?.name)).size!==source.runtimeBranches.length)throw Error('Invalid runtime branch observation');
          for(const b of source.runtimeBranches){strictObject(b,['name','sha']);if(typeof b.name!=='string'||!/^codex\/runtime-[A-Za-z0-9_-]{1,100}$/.test(b.name)||!/^([a-f0-9]{40})$/.test(b.sha))throw Error('Invalid runtime branch head');}
        }
        if(source.headSha!==source.commits[0].sha)throw Error('Source head mismatch');
        // A native Windows producer summary is independent of Mac release
        // adapters. It must not replace or refresh their source observation.
        const platformHostOnly=source.hostProducers?.length===1&&source.hostProducers[0].platform==='win'||nativeBuild?.platform==='win'&&source.downloadProducers!==undefined;
        if(platformHostOnly&&(source.resourceAdapters?.some(id=>id!=='customer-download-win')||source.runtimeBranches?.length||source.modelProxy!==undefined||source.mobileStores!==undefined||source.commits.some(c=>c.pairedMobileRelease!==undefined||c.iosReviewSubmission!==undefined||c.iosCompileOnly!==undefined)))throw Error('Windows host summaries cannot advertise Mac release capabilities');
        if(platformHostOnly&&source.downloadProducers?.some(p=>p.platform!=='win'))throw Error('Windows summary cannot advertise another native download platform');
        await this.ctx.storage.transaction(async tx=>{
          const prior=await tx.get<components['schemas']['PipelineSource']>('github-source'),updates:Record<string,unknown>={};
          if(!platformHostOnly&&(!prior||prior.checkedAt<=source.checkedAt))updates['github-source']={...source,...(!source.modelProxy&&prior?.modelProxy?{modelProxy:prior.modelProxy}:{}),...(!source.mobileStores&&prior?.mobileStores?{mobileStores:prior.mobileStores}:{}),commits:retainMobileCapabilities(retainPinnedMobileSources(source.commits,prior?.commits??[],this.deliveryPins(),prior?.headSha),prior?.commits??[])};
          for(const summary of source.hostProducers??[]){const key='host-producers-'+summary.platform,previous=await tx.get<{observedAt:number}>(key);if(!previous||previous.observedAt<=summary.observedAt)updates[key]=summary;}
          if(Object.keys(updates).length)await tx.put(updates);
        });
        this.ctx.storage.transactionSync(()=>{
          this.ctx.storage.sql.exec('INSERT INTO host_producer_master(id,head_sha,checked_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET head_sha=excluded.head_sha,checked_at=excluded.checked_at WHERE host_producer_master.checked_at<=excluded.checked_at',source.headSha,source.checkedAt);
          if(source.downloadProducers!==undefined&&nativeBuild&&!source.downloadProducers.some(p=>p.platform===nativeBuild.platform))this.ctx.storage.sql.exec('UPDATE download_producer_observations SET observed_at=?,adapter_enabled=0 WHERE platform=? AND observed_at<=?',source.checkedAt,nativeBuild.platform,source.checkedAt);
          for(const producer of source.downloadProducers??[])this.ctx.storage.sql.exec('INSERT INTO download_producer_observations(platform,observed_at,adapter_enabled,data) VALUES(?,?,?,?) ON CONFLICT(platform) DO UPDATE SET observed_at=excluded.observed_at,adapter_enabled=excluded.adapter_enabled,data=excluded.data WHERE download_producer_observations.observed_at<=excluded.observed_at',producer.platform,producer.observedAt,source.resourceAdapters?.includes(('customer-download-'+producer.platform) as CdResourceId)?1:0,JSON.stringify(producer));
          for(const summary of source.hostProducers??[])this.ctx.storage.sql.exec('INSERT INTO host_producer_observations(platform,observed_at,head_sha,data) VALUES(?,?,?,?) ON CONFLICT(platform) DO UPDATE SET observed_at=excluded.observed_at,head_sha=excluded.head_sha,data=excluded.data WHERE host_producer_observations.observed_at<=excluded.observed_at',summary.platform,summary.observedAt,source.headSha,JSON.stringify(summary));
        });
        await this.scheduleCd();await this.notifyQueuedRunners();await this.scheduleRunnerWake();
        return Response.json({observed:true,pairedMobileReleaseSupported:true,iosReviewSubmissionSupported:true,iosAutomaticPublicationSupported:true,iosCompileOnlySupported:true,hostProducerSummarySupported:true,hostProducerAdmissionSupported:true,customerDownloadProducerSupported:true,modelProxyServiceSupported:true,mobileStoreReviewsSupported:true});
      }
      if(operation==='runner'&&(body as {action?:string}).action==='observe'){
        strictObject(body,['action','results','observations']);const values=(body as {results:unknown[]}).results;
        const raw=(body as {observations?:unknown[]}).observations??[];if(!Array.isArray(raw)||raw.length>20)throw Error('Invalid observations');const observations=raw.map(parseObservation);
        if(!Array.isArray(values)||values.length>20)throw Error('Invalid observations');const parsed=values.map(parseInventory),ids=pipelineTargets().flatMap(t=>t.devices.map(d=>d.deviceId));
        if(new Set(parsed.map(r=>r.deviceId)).size!==parsed.length||parsed.some(r=>!ids.includes(r.deviceId))||new Set(observations.map(r=>r.deviceId)).size!==observations.length||observations.some(r=>!ids.includes(r.deviceId)))throw Error('Observation device mismatch');
        if(observations.some(r=>r.status==='available'&&!parsed.some(i=>i.deviceId===r.deviceId))||observations.some(r=>r.status!=='available'&&parsed.some(i=>i.deviceId===r.deviceId)))throw Error('Inconsistent observation');
        this.ctx.storage.transactionSync(()=>{for(const r of parsed){if((this.inventory(r.deviceId)?.observedAt??0)>r.observedAt)continue;this.ctx.storage.sql.exec('INSERT INTO inventory VALUES (?,?) ON CONFLICT(device_id) DO UPDATE SET data=excluded.data',r.deviceId,JSON.stringify(r));}for(const r of observations)this.ctx.storage.sql.exec('INSERT INTO observations VALUES (?,?,?) ON CONFLICT(device_id) DO UPDATE SET checked_at=excluded.checked_at,data=excluded.data WHERE excluded.checked_at>=observations.checked_at',r.deviceId,r.checkedAt,JSON.stringify(r));for(const r of parsed)if(this.inventory(r.deviceId)?.observedAt===r.observedAt)this.considerHealthRollback(r);});return Response.json({observed:true});
      }
      if(operation==='runner'&&(body as {action?:string}).action==='maintenance-pending'){
        strictObject(body,['action']);
        return this.ctx.storage.transactionSync(()=>{
        // SQL triggers retain launch receipts and reconcile all writers atomically.
        const cursor=[...this.ctx.storage.sql.exec<{created_at:number;job_id:string}>('SELECT created_at,job_id FROM maintenance_poll_cursor WHERE id=1')][0]??{created_at:0,job_id:''};
        type Waiter={created_at:number;id:string;data:string};
        // Keep the pending queue as the outer loop. An ordinary JOIN can
        // scan all historical jobs twice to sort even an empty queue.
        const selected=[...this.ctx.storage.sql.exec<Waiter>('SELECT jobs.created_at,jobs.id,jobs.data FROM maintenance_waiters CROSS JOIN jobs ON jobs.id=maintenance_waiters.job_id WHERE jobs.created_at>? OR (jobs.created_at=? AND jobs.id>?) ORDER BY jobs.created_at,jobs.id LIMIT 20',cursor.created_at,cursor.created_at,cursor.job_id)];
        if(selected.length<20)selected.push(...this.ctx.storage.sql.exec<Waiter>('SELECT jobs.created_at,jobs.id,jobs.data FROM maintenance_waiters CROSS JOIN jobs ON jobs.id=maintenance_waiters.job_id WHERE jobs.created_at<? OR (jobs.created_at=? AND jobs.id<=?) ORDER BY jobs.created_at,jobs.id LIMIT ?',cursor.created_at,cursor.created_at,cursor.job_id,20-selected.length));
        // Advance when work is handed out, including receipts whose guest remains unreachable.
        const last=selected.at(-1);if(last)this.ctx.storage.sql.exec('INSERT INTO maintenance_poll_cursor VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET created_at=excluded.created_at,job_id=excluded.job_id',last.created_at,last.id);
        const jobs=selected.map(r=>JSON.parse(r.data) as PipelineJob).map(j=>({id:j.id,deviceIds:j.deviceIds,maintenance:j.maintenance}));return Response.json({jobs});
        });
      }
      if(operation==='runner'&&(body as {action?:string}).action==='maintenance-observe'){
        strictObject(body,['action','jobId','completions']);const input=body as {jobId:string;completions:unknown[]};
        if(typeof input.jobId!=='string'||!idPattern.test(input.jobId)||!Array.isArray(input.completions)||input.completions.length>20)throw Error('Invalid maintenance observation');
        const job=this.read(input.jobId);if(!job||job.action!=='maintenance'||job.state!=='succeeded'||!job.maintenance)throw new Conflict('Confirmed cleanup task launch required');
        const completions=input.completions.map(parseMaintenanceCompletion);
        if(new Set(completions.map(c=>c.deviceId)).size!==completions.length||completions.some(c=>job.maintenance?.[c.deviceId]?.taskId!==c.taskId||job.maintenance?.[c.deviceId]?.runId!==c.runId||c.checkedAt<job.createdAt))throw Error('Cleanup completion receipt mismatch');
        this.ctx.storage.transactionSync(()=>{for(const c of completions){const old=job.maintenanceCompletion?.[c.deviceId];if(old&&old.checkedAt>=c.checkedAt)continue;if(old&&old.state!=='pending'&&c.state!==old.state)throw new Conflict('Terminal cleanup outcome cannot be overwritten');job.maintenanceCompletion={...(job.maintenanceCompletion??{}),[c.deviceId]:c};}this.save(job);if(job.deviceIds.every(id=>job.maintenanceCompletion?.[id]&&job.maintenanceCompletion[id].state!=='pending'))this.ctx.storage.sql.exec('DELETE FROM maintenance_waiters WHERE job_id = ?',job.id);});return Response.json({observed:true});
      }
      const retentionAction = body !== null && typeof body === 'object'
        ? (body as Record<string, unknown>).action : undefined;
      if (retentionAction === 'retention-inputs') {
        if (operation !== 'build-runner') throw new Conflict('Retention requires the build credential');
        strictObject(body, ['action']);
        return Response.json(await readPipelineRetentionInputs(this.ctx.storage, pipelineTargets().flatMap(team => team.devices.map(device => device.deviceId))));
      }
      if (retentionAction === 'retention-candidates' || retentionAction === 'retention-authorize') {
        if (operation !== 'build-runner') throw new Conflict('Retention requires the build credential');
        strictObject(body, retentionAction === 'retention-candidates' ? ['action','scope'] : ['action','jobId','expectedUpdatedAt','scope']);
        if(body.scope!==undefined&&body.scope!=='host-intermediates')throw Error('Unknown retention scope');
        const hostIntermediates=body.scope==='host-intermediates';
        if (body.action === 'retention-candidates') {
          return this.ctx.storage.transactionSync(() => {
            const table=hostIntermediates?'host_retention_poll_cursor':'retention_poll_cursor';
            if(hostIntermediates)this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS host_retention_poll_cursor(id INTEGER PRIMARY KEY CHECK(id=1),created_at INTEGER NOT NULL,job_id TEXT NOT NULL)');
            const cursor = [...this.ctx.storage.sql.exec<{created_at:number;job_id:string}>(`SELECT created_at,job_id FROM ${table} WHERE id = 1`)][0] ?? {created_at:0,job_id:''};
            const limit=hostIntermediates?4:100;
            const rows = [...this.ctx.storage.sql.exec<{id:string;created_at:number;data:string}>(
              `SELECT id,created_at,data FROM jobs WHERE state = 'failed' AND json_extract(data, '$.action') = 'build' ${hostIntermediates?"AND json_extract(data, '$.deploymentTarget') = 'host-controller'":''} AND (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at,id LIMIT ?`,cursor.created_at,cursor.created_at,cursor.job_id,limit)];
            const last = rows.at(-1);
            if (rows.length === limit && last) this.ctx.storage.sql.exec(`INSERT INTO ${table} VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET created_at=excluded.created_at,job_id=excluded.job_id`,last.created_at,last.id);
            else this.ctx.storage.sql.exec(`DELETE FROM ${table} WHERE id = 1`);
            const candidates = rows.map(row => JSON.parse(row.data) as PipelineJob).filter(job => this.retentionCandidate(job,hostIntermediates));
            // Keep small pages on their cheap early-exit queries. Larger pages
            // share bounded pin groups inside this same selection transaction.
            const pins = candidates.length > 4 ? readRetentionPins(this.ctx.storage,candidates) : null;
            const jobs = candidates.filter(job => pins ? !pins.has(job.id) : this.retentionEligible(job,hostIntermediates));
            return Response.json({jobs:jobs.map(job => ({jobId:job.id,sha:job.sha,updatedAt:job.updatedAt}))});
          });
        }
        if (typeof body.jobId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(body.jobId) || !Number.isSafeInteger(body.expectedUpdatedAt)) throw Error('Invalid retention owner');
        const job = this.read(body.jobId);
        if (!job || job.updatedAt !== body.expectedUpdatedAt || !this.retentionEligible(job,hostIntermediates)) throw new Conflict('Retention owner is protected or changed');
        return Response.json({jobId:job.id,action:'build',status:'failed',sha:job.sha,observedAt:Date.now()/1000,
          ...(hostIntermediates?{scope:'host-intermediates'}:{}),
          evidence:'https://pipelines.aglit.ai/api/pipeline/runner#'+job.id,authority:'authenticated-pipeline-runner'});
      }
      if(['listener-prepare','listener-attempt','listener-status','listener-ready'].includes(String((body as {action?:string})?.action))){
        const input=body as Record<string,unknown>,action=input.action,kind=input.listenerKind;
        strictObject(input,action==='listener-prepare'?['action','jobId','lease','planDigest','oldPid','listenerKind','profile','initialCommandListener']:action==='listener-ready'?['action','jobId','ticket','planDigest','source','pid','birthDigest','listenerKind']:['action','jobId','lease','ticket','planDigest','listenerKind']);
        if(!['build','commands'].includes(String(kind))||typeof input.jobId!=='string'||!idPattern.test(input.jobId)||typeof input.planDigest!=='string'||!/^[a-f0-9]{64}$/.test(input.planDigest))throw Error('Original listener plan required');
        return this.ctx.storage.transactionSync(()=>{
          const job=this.read(input.jobId as string),update=job?.listenerUpdate;
          if(!job||job.listenerHandoffInspection||job.action!=='resource-release'||job.resourceId!=='public-worker'||!job.listenerUpdateOnly||!(update?.version===2&&job.listenerPlatform===undefined||update?.version===3&&job.listenerPlatform==='win'))throw new Conflict('Original versioned listener-only workflow required');
          this.assertContinuationParent(job);
          if(input.profile!==undefined&&(action!=='listener-prepare'||update.version!==3))throw Error('Windows profile is preparation-only');
          const build=kind==='build',staging=build?'staging-build':'staging',attempted=build?'handoff-build':'handoff',ready=build?'build-ready':'verified';
          const handoff=[...this.ctx.storage.sql.exec<{ticket:string;plan_digest:string}>('SELECT ticket,plan_digest FROM listener_stage_handoffs WHERE job_id=? AND kind=?',job.id,kind)][0];
          if(action==='listener-ready'){
            if(operation!==(build?'build-runner':'runner')||!handoff||input.ticket!==handoff.ticket||input.planDigest!==handoff.plan_digest||input.source!==job.sha||!Number.isSafeInteger(input.pid)||Number(input.pid)<1||input.pid===(build?update.buildOldPid:update.oldPid)||typeof input.birthDigest!=='string'||!/^[a-f0-9]{64}$/.test(input.birthDigest))throw new Conflict('Authenticated original successor receipt required');
            if(update.state===ready){if(input.pid!==(build?update.buildNewPid:update.newPid)||input.birthDigest!==(build?update.buildBirthDigest:update.newBirthDigest))throw new Conflict('Original successor identity changed');return Response.json({listenerUpdate:update});}
            if(update.state!==attempted)throw new Conflict('Original native handoff was not attempted');
            update.state=ready;if(build){update.buildNewPid=Number(input.pid);update.buildBirthDigest=String(input.birthDigest);}else{update.newPid=Number(input.pid);update.newBirthDigest=String(input.birthDigest);}update.reason='none';update.revision++;update.updatedAt=Date.now();this.save(job);
            return Response.json({listenerUpdate:update});
          }
          if(operation!=='build-runner'||job.state!=='running'||job.lease!==input.lease||(job.leaseExpiresAt??0)<Date.now())throw new Conflict('Original native resource lease required');
          if(action!=='listener-status'&&this.policies.blocking(job))throw new Conflict('Original listener workflow is paused or awaiting approval');
          if(action==='listener-prepare'){
            this.assertContinuationParent(job);
            if(!validNativeListenerPredecessor(update.version,kind,input.oldPid,input.initialCommandListener)||update.state!==(build?'waiting-idle':'build-ready')||handoff)throw new Conflict('Listener stage already has an owner or predecessor is unverified');
            if(this.unresolvedListenerHandoff(job.id,job.listenerContinuation?.parentJobId,this.listenerOwner(job)))throw new Conflict('Another original handoff remains unresolved');
            const busy=this.listenerBusy(job);if(busy)throw new Conflict(busy);
            if(update.version===3){
              const profile=parseWindowsDesktopProfile(input.profile);
              if(build){if(update.profile)throw new Conflict('Original Windows publisher profile already has an owner');update.profile=profile;}
              else if(!update.profile||!sameWindowsDesktopProfile(update.profile,profile))throw new Conflict('Original Windows publisher or native configuration changed');
            }
            const ticket=crypto.randomUUID();this.ctx.storage.sql.exec('INSERT INTO listener_stage_handoffs VALUES (?,?,?,?)',job.id,kind,ticket,input.planDigest);
            update.state=staging;recordNativeListenerPredecessor(update,kind as 'build'|'commands',input.oldPid,input.initialCommandListener);update.revision++;update.updatedAt=Date.now();this.save(job);return Response.json({ticket,listenerUpdate:update});
          }
          if(!handoff||input.ticket!==handoff.ticket||input.planDigest!==handoff.plan_digest)throw new Conflict('Original private handoff changed');
          if(action==='listener-status')return Response.json({listenerUpdate:update});
          if(update.state!==staging)throw new Conflict('Native handoff already attempted; inspect original outcome');
          const busy=this.listenerBusy(job);if(busy)throw new Conflict(busy);
          update.state=attempted;update.reason='native-outcome-unconfirmed';update.revision++;update.updatedAt=Date.now();this.save(job);return Response.json({listenerUpdate:update});
        });
      }
      strictObject(body, ['action', 'jobId', 'platform', 'listenerCapability','listenerSource', 'lease', 'success', 'error', 'results', 'build', 'reconciliation', 'maintenance', 'maintenanceCapacity', 'resourceReceipt', 'hostControllerReceipts','listenerHandoffInspection']);
      if(body.action==='claim-resource-inspection'){
        strictObject(body,['action','platform']);
        if(operation!=='build-runner'||!['mac','win'].includes(String(body.platform)))throw new Conflict('Resource inspection requires its native build credential');
        if(this.listenerFence())return Response.json({job:null});
        this.expireRunnerLeases();
        const job=this.firstQueued(j=>j.action==='reconcile'&&j.reconciliationTargetAction==='resource-release'&&!j.listenerInspectionOnly&&j.state==='queued'&&(isDownloadResource(j.resourceId)?body.platform===downloadPlatform(j.resourceId)&&this.qualifiedDownloadCaller(j.resourceId,nativeBuild):body.platform==='mac'));
        if(!job)return Response.json({job:null});
        job.state='running';job.lease=crypto.randomUUID();job.leaseExpiresAt=Date.now()+90000;this.save(job);
        return Response.json({job});
      }
      if (operation === 'build-runner' && body.action === 'claim') throw new Conflict('Build credential cannot claim device commands');
      if (operation === 'runner' && body.action === 'claim-build') throw new Conflict('Use the separate build credential');
      if (body.action === 'claim' || body.action === 'claim-build') {
        strictObject(body, body.action === 'claim' ? ['action','platform','nativeDeviceId'] : ['action', 'jobId', 'platform','listenerCapability','listenerSource']);
        if(body.platform!==undefined&&(typeof body.platform!=='string'||!['mac','win'].includes(body.platform)))throw Error('Invalid native build platform');
        const windowsListenerClaim=body.listenerCapability==='guarded-windows-listeners-v1';
        const listenerClaim=body.listenerCapability==='guarded-listeners-v2'||windowsListenerClaim;
        if(body.listenerCapability!==undefined&&(!listenerClaim||body.action!=='claim-build'||typeof body.jobId!=='string'||body.platform!==(windowsListenerClaim?'win':'mac')||typeof body.listenerSource!=='string'||!/^[a-f0-9]{40}$/.test(body.listenerSource)))throw Error('Exact original listener updater capability required');
        if(body.listenerSource!==undefined&&!listenerClaim)throw Error('Listener source requires exact updater capability');
        const nativePlatform=body.platform??'mac';
        const allCommandTargets=body.action==='claim'?pipelineTargets().flatMap(team=>team.devices):[];
        const commandDeviceIds=body.action==='claim'?nativeCommandDeviceIds(body.platform,body.nativeDeviceId,allCommandTargets):undefined;
        const commandTargets=commandDeviceIds===undefined?allCommandTargets:allCommandTargets.filter(t=>commandDeviceIds.includes(t.deviceId));
        const matchesCommandPlatform=(candidate:PipelineJob)=>nativeCommandScopeMatches(candidate.deviceIds,body.platform,commandTargets)&&(body.platform!=='win'||nativeLocalWindowsCommandSupported(candidate));
        const isResourceReconciliation=(candidate:PipelineJob)=>candidate.action==='reconcile'&&(candidate.reconciliationTargetAction==='resource-release'||candidate.reconciliationTargetAction==='build'&&candidate.deploymentTarget==='host-controller');
        const isBuildJob=(candidate:PipelineJob)=>['build','resource-release'].includes(candidate.action)||isResourceReconciliation(candidate);
        const matchesPlatform=(candidate:PipelineJob)=>candidate.listenerUpdateOnly||candidate.listenerInspectionOnly?nativePlatform===(candidate.listenerPlatform??'mac'):candidate.action==='reconcile'&&candidate.reconciliationTargetAction==='build'&&candidate.deploymentTarget==='host-controller'?nativePlatform===(candidate.listenerPlatform??'mac'):candidate.action==='resource-release'||isResourceReconciliation(candidate)?nativePlatform===(downloadPlatform(candidate.resourceId)??'mac')&&(!isDownloadResource(candidate.resourceId)||this.qualifiedDownloadCaller(candidate.resourceId,nativeBuild)):candidate.deviceIds.length>0&&candidate.deviceIds.every(id=>pipelineTargets().flatMap(team=>team.devices).find(device=>device.deviceId===id)?.platform===nativePlatform);
        // Lease expiry requires reconciliation; never automatically replay ambiguous deployment.
        this.expireRunnerLeases();
        const globalBuildFence=body.action==='claim-build'&&!listenerClaim&&this.listenerFence();let nativeMacFence:boolean|undefined;
        // No await or ownership write occurs between selection and lease claim.
        // Read each complete fence once, not once per queued candidate.
        const buildFenced=(candidate:PipelineJob)=>globalBuildFence&&(!this.independentMacArtifact(candidate,nativeBuild)||(nativeMacFence??=this.listenerFence('mac')));
        let job: PipelineJob | undefined;
        if (body.action === 'claim-build') {
          if(body.jobId!==undefined){
            if (typeof body.jobId !== 'string' || !idPattern.test(body.jobId)) throw new Error('Invalid build job');
            job = this.read(body.jobId);
            if (!job || !isBuildJob(job) || !['queued','dispatching'].includes(job.state)) throw new Conflict('Build job is not claimable');
            if(!matchesPlatform(job))throw new Conflict('Build requires a different native platform');
            const hostCdBlocked=this.cdBlocking(job);if(hostCdBlocked)throw new Conflict(hostCdBlocked);
            if(Boolean(job.listenerUpdateOnly||job.listenerInspectionOnly)!==listenerClaim||listenerClaim&&(job.sha!==body.listenerSource||(job.listenerInspectionOnly?windowsListenerClaim!==(job.listenerPlatform==='win'):job.listenerUpdate?.version!==(windowsListenerClaim?3:2))))throw new Conflict('Original one-shot listener updater required');
            if(!listenerClaim&&buildFenced(job))return Response.json({job:null});
          }else{
            // Read each priority through the complete queued-state index;
            // retained publications and running leases are never candidates.
            // Public customer downloads retain their qualified native platform; other resources remain on Mac.
            // Public archives require the existing original qualified native
            // producer. Missing qualification holds; it never dispatches CI.
            job=this.firstQueued(j=>j.action==='reconcile'&&!j.listenerInspectionOnly&&j.reconciliationTargetAction==='build'&&j.deploymentTarget==='host-controller'&&j.state==='queued'&&matchesPlatform(j)&&(nativePlatform==='win'?this.nativeWindowsDesktopQualified:this.nativeMacDesktopQualified)&&!buildFenced(j));
            if(!job)job=this.firstQueued(j=>j.action==='reconcile'&&j.reconciliationTargetAction==='resource-release'&&isDownloadResource(j.resourceId)&&j.state==='queued'&&matchesPlatform(j)&&!buildFenced(j));
            if(!job)job=this.firstQueued(j=>j.action==='resource-release'&&!j.listenerUpdateOnly&&j.state==='queued'&&matchesPlatform(j)&&!this.cdBlocking(j)&&!this.policies.blocking(j)&&(!j.listenerUpdateOnly||!this.listenerBusy(j))&&!buildFenced(j));
            if(!job){
              job=this.firstQueued(j=>j.action==='build'&&j.state==='queued'&&matchesPlatform(j)&&!this.cdBlocking(j)&&!buildFenced(j)&&
                (this.independentMacArtifact(j,nativeBuild)||this.qualifiedMacGuestArchive(j,nativeBuild)||this.qualifiedWindowsGuestShell(j,nativeBuild)||
                j.actor==='pipeline-cd'&&j.deploymentTarget==='guest-desktop'&&['managed-shell','managed-runtime'].includes(j.buildMode??'')||
                j.deploymentTarget==='host-controller'&&j.hostProducerAdmission!==undefined&&j.hostProducerRecipeId!==undefined));
            }
          }
        } else {
          if(this.listenerFence())return Response.json({job:null});
          for(const queued of this.queued())if(queued.state==='queued'&&matchesCommandPlatform(queued)&&['canary','promote'].includes(queued.action)&&!this.cdBlocking(queued))this.ctx.storage.transactionSync(()=>this.prepareWorkflows(queued));
          job=this.firstQueued(j=>j.state==='queued'&&matchesCommandPlatform(j)&&!isBuildJob(j)&&!this.policies.blocking(j)&&!this.workflowBlocking(j),true);
        }
        if (!job) return Response.json({ job: null });
        this.assertContinuationParent(job);
        if(job.listenerInspectionOnly)this.listenerInspectionStage(this.read(job.targetJobId!),job.expectedUpdatedAt!);
        if(job.listenerUpdateOnly&&this.listenerBusy(job))return Response.json({job:null});
        if(job.action==='resource-release'){if(isDownloadResource(job.resourceId)&&!this.qualifiedDownloadCaller(job.resourceId,nativeBuild))throw new Conflict('Original qualified native download build socket required');const blocked=this.policies.blocking(job)??this.cdBlocking(job);if(blocked)throw new Conflict(blocked);}
        job.state = 'running'; job.lease = crypto.randomUUID(); job.leaseExpiresAt = Date.now() + 90_000; this.save(job);
        return Response.json({ job });
      }
      strictObject(body, body.action === 'complete' ? ['action','jobId','lease','success','error','results','build','reconciliation','maintenance','maintenanceCapacity','resourceReceipt','hostControllerReceipts','listenerHandoffInspection'] : ['action','jobId','lease']);
      if (!['heartbeat','authorize','complete'].includes(String(body.action)) || typeof body.jobId !== 'string') throw new Error('Invalid runner operation');
      const job = this.read(body.jobId);
      const resourceReconciliation=job?.action==='reconcile'&&(job.reconciliationTargetAction==='resource-release'||job.reconciliationTargetAction==='build'&&job.deploymentTarget==='host-controller');
      if (operation === 'build-runner' && !(['build','resource-release'].includes(job?.action??'')||resourceReconciliation)) throw new Conflict('Build credential is scoped to candidate builds');
      if (operation === 'runner' && (['build','resource-release'].includes(job?.action??'')||resourceReconciliation)) throw new Conflict('Device credential cannot complete builds');
      if (body.action==='complete' && job?.action==='reconcile' && job.state==='succeeded' && job.lease===body.lease && job.reconciliation) return Response.json({job,reconciliation:job.reconciliation,replayed:true});
      if (!job || job.state !== 'running' || job.lease !== body.lease || (job.leaseExpiresAt ?? 0) < Date.now()) throw new Conflict('Stale runner lease');
      if(body.action==='authorize'){const blocked=this.policies.blocking(job)??this.workflowBlocking(job);if(blocked)throw new Conflict(blocked);}
      this.assertContinuationParent(job);
      if (body.action !== 'complete') { job.leaseExpiresAt = Date.now() + 90_000; this.save(job); return Response.json({ authorized: true,...(body.action==='authorize'?{authorized:!job.listenerUpdateOnly&&!job.listenerInspectionOnly,listenerInspectionOnly:job.listenerInspectionOnly===true,listenerUpdateOnly:job.listenerUpdateOnly===true,...(job.listenerUpdateOnly?{listenerPreparationAuthorized:!this.policies.blocking(job),listenerUpdate:job.listenerUpdate,...(job.listenerContinuation?{listenerContinuation:job.listenerContinuation,continuationParentVerified:true}:{})}:{}),pairedMobileRelease:job.pairedMobileRelease===true,submitForReview:job.submitForReview===true,automaticPublication:job.automaticPublication===true,compileOnly:job.compileOnly===true,sourceSha:job.sha,flowId:job.flowId,resourceId:job.resourceId,...(isDownloadResource(job.resourceId)?{customerDownloadProducer:job.customerDownloadProducer}: {})}:{}),...(body.action==='authorize'&&job.resourceResume?{resume:job.resourceResume}:{}) }); }
      if(job.action==='reconcile' && body.success===false){
        if(typeof body.error!=='string'||body.error.length>500)throw Error('Invalid reconciliation failure');
        job.state='failed';job.error=body.error;this.save(job);return Response.json({job,ownershipRetained:true});
      }
      if(job.listenerInspectionOnly){
        if(job.action!=='reconcile'||body.success!==true||!Array.isArray(body.results)||body.results.length||Object.keys(body).some(k=>!['action','jobId','lease','success','results','listenerHandoffInspection'].includes(k)))throw Error('Closed read-only listener completion required');
        const proof=parseListenerInspection(body.listenerHandoffInspection),target=this.read(job.targetJobId!);
        const original=this.listenerInspectionStage(target,job.expectedUpdatedAt!);
        const ticketSha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(original.ticket)))).map(v=>v.toString(16).padStart(2,'0')).join('');
        return this.ctx.storage.transactionSync(()=>{
          const current=this.read(job.id),fresh=this.read(job.targetJobId!);
          if(!fresh)throw new Conflict('Original listener inspection target unavailable');
          const stage=this.listenerInspectionStage(fresh,job.expectedUpdatedAt!);
          if(['aglit-windows-listener-handoff-stopped-v1','aglit-windows-listener-handoff-detached-v1'].includes(proof.kind)&&!(fresh?.listenerPlatform==='win'&&fresh.listenerUpdate?.version===3))throw new Conflict('Stopped original listener proof requires the Windows versioned owner');
          if(proof.kind==='aglit-mac-listener-handoff-rebooted-v1'&&!(fresh?.listenerPlatform===undefined&&fresh.listenerUpdate?.version===2&&fresh.listenerUpdate.state==='staging-build'&&fresh.listenerUpdate.revision===1&&Number(proof.kernelBootAt)>fresh.createdAt&&Number(proof.kernelBootAt)<=job.createdAt))throw new Conflict('Reboot inspection requires the exact preboot prepared Mac owner');
          if(proof.kind==='aglit-windows-listener-handoff-detached-v1'){
            const exit=Number((BigInt(proof.oldEngineExitFileTime!)-116444736000000000n)/10000n);
            if(exit<fresh.createdAt||exit>proof.checkedAt||proof.commandsPid===proof.oldPid||proof.oldEnginePid===proof.commandsPid)throw new Conflict('Detached original listener stop chronology or pair differs');
          }
          if(fresh!.listenerUpdate!.version===3&&proof.configurationSha256!==fresh!.listenerUpdate!.profile!.configurationDigest)throw new Conflict('Original Windows listener configuration changed');
          if(current?.state!=='running'||current.lease!==job.lease||(current.leaseExpiresAt??0)<Date.now()||stage.ticket!==original.ticket||stage.plan_digest!==original.plan_digest||proof.ticketSha256!==ticketSha256||proof.planDigest!==stage.plan_digest||proof.targetJobId!==fresh!.id||proof.targetUpdatedAt!==fresh!.updatedAt||proof.source!==fresh!.sha||proof.oldPid!==fresh!.listenerUpdate!.buildOldPid||proof.checkedAt<job.createdAt||Date.now()-proof.checkedAt>120000)throw new Conflict('Original listener inspection ownership changed');
          const retired:PipelineJob={...fresh!,state:'failed',listenerHandoffInspection:proof,error:proof.kind==='aglit-windows-listener-handoff-detached-v1'?'Reconciled: original task was stopped and its engine exited; the exact original listener remains live, selectors and command listener are unchanged, and no successor was started. Preserved attempt and ticket are retired; a fresh guarded job is required.':proof.kind==='aglit-mac-listener-handoff-rebooted-v1'?'Reconciled: preboot prepared owner is closed; original selector/source restarted unchanged after the verified kernel boot; no proposed successor was started. Original ticket and evidence are retained.':proof.kind==='aglit-windows-listener-handoff-stopped-v1'?'Reconciled: original selector remains unchanged; original listener and task engine are closed; no successor was started. Preserved attempt and ticket are retired.':'Reconciled: original selector and listener remain unchanged; no successor was started. Preserved attempt and ticket are retired.'};this.save(retired);
          const inspected:PipelineJob={...job,state:'succeeded',listenerHandoffInspection:proof,results:{}};this.save(inspected);
          return Response.json({job:inspected,listenerHandoffInspection:proof,ownershipRetained:false});
        });
      }
      if(body.listenerHandoffInspection!==undefined)throw Error('Listener proof requires its exact inspection job');
      if(job.action==='reconcile'){
        if(body.success!==true||!Array.isArray(body.results)||body.results.length>20)throw Error('Invalid reconciliation completion');
        const results=body.results.map(parseInventory);
        if(new Set(results.map(r=>r.deviceId)).size!==results.length||results.some(r=>!job.deviceIds.includes(r.deviceId)))throw Error('Unexpected reconciliation device');
        return this.ctx.storage.transactionSync(()=>{
          const originalTarget=this.read(job.targetJobId!);
          if(!originalTarget||!(originalTarget.state==='uncertain'||originalTarget.state==='failed'&&originalTarget.reconciliation?.resource?.preparationState==='unsigned')||originalTarget.updatedAt!==job.expectedUpdatedAt||(originalTarget.leaseExpiresAt??0)>=Date.now())throw new Conflict('Stale command ownership changed; evidence was not applied');
          let target:PipelineJob=originalTarget;
          const hostInstallTarget=target.deploymentTarget==='host-controller'&&['canary','promote'].includes(target.action);
          const hostBuildPlatform=target.deploymentTarget==='host-controller'&&!hostInstallTarget?this.hostBuildInspectionPlatform(target):null;
          if(target.deploymentTarget==='host-controller'&&!hostInstallTarget&&(!hostBuildPlatform||job.deploymentTarget!=='host-controller'||job.sha!==target.sha||(job.listenerPlatform??'mac')!==hostBuildPlatform))throw new Conflict('Original unsealed native host build scope changed');
          if(hostInstallTarget&&(job.deploymentTarget!=='host-controller'||job.sha!==target.sha||job.releaseId!==target.releaseId||job.receiptDigest!==target.receiptDigest||job.reconciliationTargetCreatedAt!==target.createdAt||job.verifyLegacyController))throw new Conflict('Original host installation scope changed');
          if(target.action!=='build'&&target.action!=='resource-release'&&this.hasActiveJob(j=>j.id!==job.id&&j.id!==target.id&&!['build','inventory','sanity','reconcile'].includes(j.action)&&pipelineOwnedDeviceIds(j).some(id=>pipelineOwnedDeviceIds(target).includes(id)),undefined,pipelineOwnedDeviceIds(target)))throw new Conflict('Another command owns these devices');
          if(isDownloadResource(target.resourceId)&&!this.qualifiedDownloadCaller(target.resourceId,nativeBuild))throw new Conflict('Original qualified native download inspector socket required');
          const parsedReceipt=parseReconciliation(body.reconciliation,target,results,job.verifyLegacyController===true,n=>{
            const listener=this.read(n.jobId)?.listenerUpdate;
            const stage=[...this.ctx.storage.sql.exec<{ticket:string;plan_digest:string}>('SELECT ticket,plan_digest FROM listener_stage_handoffs WHERE job_id=? AND kind=?',n.jobId,'build')][0];
            if(hostBuildPlatform==='win')return this.nativeWindowsDesktopQualified&&this.runnerSockets.matchesQualifiedWindowsBuildReceipt(n)&&listener?.version===3&&listener.state==='verified'&&listener.deviceId===windowsDesktopDevice&&listener.physicalHost===windowsDesktopHost&&listener.source===n.source&&listener.buildNewPid===n.pid&&listener.buildBirthDigest===n.birthDigest&&stage?.plan_digest===n.planDigest&&stage.ticket===n.ticket;
            return this.nativeMacDesktopQualified&&this.runnerSockets.matchesQualifiedMacBuild(n)&&listener?.state==='verified'&&listener.deviceId==='6274c588cc041450'&&listener.physicalHost==='allens-macbook-pro.tailnet.ts.net'&&listener.source===n.source&&listener.buildNewPid===n.pid&&listener.buildBirthDigest===n.birthDigest&&stage?.plan_digest===n.planDigest&&stage.ticket===n.ticket;
          },hostInstallTarget&&target.releaseId?this.read(target.releaseId):undefined);const receipt={...parsedReceipt,outcome:reconciliationOutcome(target,parsedReceipt,results)};
          if(isDownloadResource(target.resourceId)&&receipt.resource?.downloadInspection?.state==='published')parseDownloadReceipt(receipt.resource.downloadInspection.completionProof,target,nativeBuild,p=>this.qualifiedDownloadCaller(target.resourceId,p));
          job.reconciliation=receipt;job.results=Object.fromEntries(results.map(r=>[r.deviceId,r]));job.state='succeeded';
          for(const r of results){if((this.inventory(r.deviceId)?.observedAt??0)<=r.observedAt)this.ctx.storage.sql.exec('INSERT INTO inventory VALUES (?,?) ON CONFLICT(device_id) DO UPDATE SET data=excluded.data',r.deviceId,JSON.stringify(r));}
          if(target.action==='resource-release'&&isDownloadResource(target.resourceId)&&receipt.outcome==='succeeded'){
            const inspected=receipt.resource!.downloadInspection!;
            target={...target,state:'succeeded',error:undefined,reconciliation:receipt,resourceReceipt:{jobId:target.id,sha:target.sha!,resourceId:target.resourceId,receiptDigest:inspected.completionReceiptSha256!,verifiedAt:receipt.checkedAt,evidence:'Original customer publication reconciled from exact native, independent publisher and serving-path receipts; no publication replay.',customerDownload:inspected.completionProof!}};this.save(target);
          }
          if(target.action==='resource-release' && receipt.outcome==='failed'){
            target={...target,state:'failed',reconciliation:receipt,error:(isDownloadResource(target.resourceId)?'Reconciled original native customer attempt: closed owner, no external publication write; original preparation and receipts preserved.':receipt.resource?.externalCompletion?'Reconciled stopped TestFlight attempt: matching retained native release completed externally and is available in internal TestFlight; original attempt remains failed and artifacts are preserved.':['public-worker','website','web-app'].includes(target.resourceId??'')?(receipt.resource?.retainedPreparation?'Reconciled stopped web release attempt: compiled preparation is retained under its verified manifest; no active runner; prior publication remains unverified.':'Reconciled stopped web release attempt: no built Worker/Pages output or active runner; any verified source-only checkout is retained; prior publication remains unverified.'):((target.error||'Unconfirmed resource release')+(receipt.resource?.preparationState==='unsigned'?'; recovery verified retained unsigned archive, idle runner and no Apple build; signing may resume.':receipt.resource?.preparationState==='source-only'?'; recovery verified source-only preparation and idle runner; '+(receipt.resource.storeState==='present'?'existing Apple build observed; publication remains unverified':'no Apple build observed')+'; no upload was retried.':'; recovery verified no prepared candidate, active runner or Apple build; no upload was retried.'))).slice(0,500)};this.save(target);
          }
          if(target.action==='build' && receipt.outcome==='failed'){
            target.state='failed';target.reconciliation=receipt;target.error='Reconciled: interrupted build has no running process; request a new candidate build';this.save(target);
          }else if(hostInstallTarget&&receipt.outcome==='succeeded'&&receipt.hostInstallations){
            target={...target,state:'succeeded',error:undefined,reconciliation:receipt,hostControllerReceipts:Object.fromEntries(receipt.hostInstallations.receipts.map(r=>[r.deviceId,r]))};this.save(target);
          }else if(['canary','promote','rollback'].includes(target.action)){
            const released=receipt.runnerState==='idle'?receipt.devices.filter(d=>results.some(r=>r.deviceId===d.deviceId&&r.untrackedRuntimeCount===0&&(d.operationState==='idle'||d.reason==='retained-work-only'&&retainedWorkOnly(r)))).map(d=>d.deviceId):[];
            if(released.length){
              target={...target,reconciledDeviceIds:[...new Set([...(target.reconciledDeviceIds||[]),...released])]};
              target.results={...target.results,...job.results};target.reconciliation=receipt;
              if(target.deviceIds.every(id=>target.reconciledDeviceIds!.includes(id))){
                const allResults=target.deviceIds.map(id=>target.results![id]);
                const completeTarget={...target,state:'uncertain' as const,reconciledDeviceIds:[]};
                const outcome=reconciliationOutcome(completeTarget,{...receipt,devices:target.deviceIds.map(deviceId=>retainedWorkOnly(target.results![deviceId])?({deviceId,operationState:'active' as const,reason:'retained-work-only' as const}):({deviceId,operationState:'idle' as const,reason:'verified' as const}))},allResults);
                target.state=outcome==='succeeded'?'succeeded':'failed';target.error=outcome==='succeeded'?undefined:'Reconciled: ended deployment did not serve the requested outcome on every device';
              }
              this.save(target);
            }
          }
          this.save(job);return Response.json({job,reconciliation:receipt,ownershipRetained:target.state==='uncertain'});
        });
      }
      if (typeof body.success !== 'boolean' || body.error !== undefined && (typeof body.error !== 'string' || body.error.length > 500)) throw new Error('Invalid completion');
      if(isDownloadResource(job.resourceId)&&(!this.qualifiedDownloadCaller(job.resourceId,nativeBuild)||body.success!==true&&body.resourceReceipt!==undefined))throw new Conflict('Qualified original publication completion required; failed writes retain uncertain ownership');
      if(body.resourceReceipt!==undefined){
        if(job.action!=='resource-release')throw Error('Only resource releases report resource receipts');
        const receipt=body.resourceReceipt;strictObject(receipt,['jobId','sha','resourceId','receiptDigest','verifiedAt','evidence','customerDownload']);
        if(receipt.jobId!==job.id||receipt.sha!==job.sha||receipt.resourceId!==job.resourceId||typeof receipt.receiptDigest!=='string'||!/^[a-f0-9]{64}$/.test(receipt.receiptDigest)||!Number.isSafeInteger(receipt.verifiedAt)||Number(receipt.verifiedAt)<job.createdAt||Math.abs(Date.now()-Number(receipt.verifiedAt))>120000||typeof receipt.evidence!=='string'||!receipt.evidence.trim()||receipt.evidence.length>500)throw Error('Invalid bound resource receipt');
        if(isDownloadResource(job.resourceId))parseDownloadReceipt(receipt.customerDownload,job,nativeBuild,p=>this.qualifiedDownloadCaller(job.resourceId,p));else if(receipt.customerDownload!==undefined)throw Error('Customer proof belongs to its exact download resource');
        job.resourceReceipt={...receipt,nativeSourceSha:job.resourceResume?.source||job.sha} as PipelineJob['resourceReceipt'];
      }
      if(body.success&&job.listenerUpdateOnly&&job.listenerUpdate?.state!=='verified')throw new Conflict('Loaded original command listener receipt required');
      if(body.success&&job.action==='resource-release'&&!job.resourceReceipt)throw new Conflict('Verified resource receipt required');
      if (body.build !== undefined) {
        if (job.action !== 'build') throw new Error('Only builds report artifacts');
        strictObject(body.build, ['receiptDigest','packages','modes','hostControllerInstallers','hostProducerAdmissionSha256']);
        if(job.hostProducerAdmission?body.build.hostProducerAdmissionSha256!==job.hostProducerAdmission.admissionSha256:body.build.hostProducerAdmissionSha256!==undefined)throw new Conflict('Sealed build must echo its original host admission');
        if (typeof body.build.receiptDigest !== 'string' || !/^[a-f0-9]{64}$/.test(body.build.receiptDigest) ||
            !Array.isArray(body.build.packages) || body.build.packages.length > 100) throw new Error('Invalid build receipt');
        for (const entry of body.build.packages) {
          strictObject(entry, ['name','sourceDigest']);
          if (typeof entry.name !== 'string' || !/^[a-z0-9-]+$/.test(entry.name) || typeof entry.sourceDigest !== 'string' || !/^[a-f0-9]{40}$/.test(entry.sourceDigest)) throw new Error('Invalid package digest');
        }
        strictObject(body.build.modes,['mac','win','linux']);
        if (!Object.values(body.build.modes).every(mode => ['fast-patch','full','runtime'].includes(String(mode)))) throw new Error('Invalid payload modes');
        if(!Object.keys(body.build.modes).length||Object.values(body.build.modes).some(mode=>job.buildMode==='managed-runtime'?mode!=='runtime':mode==='runtime'))throw Error('Build mode and sealed payload disagree');
        if(body.build.hostControllerInstallers!==undefined){
          if(job.deploymentTarget!=='host-controller')throw Error('Host artifacts require explicit host build');
          strictObject(body.build.hostControllerInstallers,['mac','win']);
          const entries=Object.entries(body.build.hostControllerInstallers);
          if(!entries.length||entries.length!==Object.keys(body.build.modes).length)throw Error('Host installer platform binding required');
          for(const [platform,installer]of entries){
            strictObject(installer,['sourceCommit','installerSha256','installedVersion','requestedSourceCommit','hostInputSha256']);
            const reused=installer.requestedSourceCommit!==undefined||installer.hostInputSha256!==undefined;
            if(Object.keys(installer).length!==(reused?5:3)||typeof installer.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(installer.sourceCommit)||(reused?(installer.requestedSourceCommit!==job.sha||typeof installer.hostInputSha256!=='string'||!/^[a-f0-9]{64}$/.test(installer.hostInputSha256)):installer.sourceCommit!==job.sha)||typeof installer.installerSha256!=='string'||!/^[a-f0-9]{64}$/.test(installer.installerSha256)||typeof installer.installedVersion!=='string'||!/^\d+\.\d+\.\d+$/.test(installer.installedVersion)||body.build.modes[platform]!=='full'||!job.deviceIds.every(id=>pipelineTargets().flatMap(team=>team.devices).some(device=>device.deviceId===id&&device.platform===platform)))throw Error('Immutable host installer source/platform binding required');
          }
        }
        if(body.success&&job.deploymentTarget==='host-controller'&&!body.build.hostControllerInstallers)throw new Conflict('Sealed shared host installer required');
        job.build = body.build as PipelineJob['build'];
      }
      if (body.success && job.action === 'build' && !job.build?.receiptDigest) throw new Conflict('A sealed candidate receipt is required');
      if(body.maintenance!==undefined&&job.action!=='maintenance')throw Error('Only maintenance commands report task launches');
      const maintenance=body.maintenance===undefined?[]:body.maintenance;
      if(!Array.isArray(maintenance)||maintenance.length>20)throw Error('Invalid maintenance request count');
      const requests=maintenance.map(parseMaintenanceRequest);
      if(body.maintenanceCapacity!==undefined&&job.action!=='maintenance')throw Error('Only deploy maintenance reports native capacity');
      const rawCapacity=body.maintenanceCapacity===undefined?[]:body.maintenanceCapacity;
      if(!Array.isArray(rawCapacity)||rawCapacity.length>20)throw Error('Invalid native capacity receipt count');
      const capacities=rawCapacity.map(parseMaintenanceCapacity),capacityParent=job.workflowForDeploy?this.read(job.workflowForDeploy):undefined;
      if(capacities.length&&(!body.success||requests.length||job.maintenance||job.maintenanceCompletion||job.deviceIds.length!==1||!capacityParent||!['canary','promote'].includes(capacityParent.action)||capacityParent.state!=='queued'||!job.deviceIds.every(id=>capacityParent.deviceIds.includes(id))))throw Error('Native capacity requires the original queued deploy workflow without a prior task receipt');
      const registeredCapacity=normalizeManagedDeviceRegistry(registry);
      if(new Set(capacities.map(r=>r.deviceId)).size!==capacities.length||capacities.some(receipt=>{
        const matches=registeredCapacity.filter(device=>device.deviceId===receipt.deviceId&&device.rolloutEnabled&&device.runtimeTarget!=='host');
        return !job.deviceIds.includes(receipt.deviceId)||matches.length!==1||receipt.physicalHost!==(matches[0].rolloutHostDns||matches[0].dns)||receipt.deviceFingerprint!==matches[0].deviceIdentity?.publicKeyFingerprint||receipt.checkedAt<job.createdAt-120000;
      }))throw Error('Native capacity differs from the original registered guest');
      if(new Set(requests.map(r=>r.deviceId)).size!==requests.length||requests.some(r=>!job.deviceIds.includes(r.deviceId)||r.requestedAt<job.createdAt-120000))throw Error('Unexpected maintenance request device');
      if(body.success&&job.action==='maintenance'&&!job.deviceIds.every(id=>requests.some(r=>r.deviceId===id)||capacities.some(r=>r.deviceId===id)))throw new Conflict('Accepted task launch required for every maintenance target');
      const hostReceipts=body.hostControllerReceipts===undefined?[]:body.hostControllerReceipts;
      if(!Array.isArray(hostReceipts)||hostReceipts.length>20)throw Error('Invalid host installer result count');
      if(hostReceipts.length&&(job.deploymentTarget!=='host-controller'||!['canary','promote'].includes(job.action)))throw Error('Host receipts require an explicit host deployment');
      const parsedHosts=hostReceipts.map(parseHostControllerReceipt);
      const hostRelease=job.releaseId?this.read(job.releaseId):undefined;
      if(new Set(parsedHosts.map(r=>r.deviceId)).size!==parsedHosts.length||parsedHosts.some(receipt=>{
        const device=pipelineTargets().flatMap(team=>team.devices).find(device=>device.deviceId===receipt.deviceId);
        const expected=device?hostRelease?.build?.hostControllerInstallers?.[device.platform as 'mac'|'win']:undefined;
        return !job.deviceIds.includes(receipt.deviceId)||!device||receipt.physicalHost!==device.host||receipt.platform!==device.platform||receipt.jobId!==job.id||receipt.sourceCommit!==expected?.sourceCommit||receipt.checkedAt<job.createdAt-120000||receipt.installerSha256!==expected?.installerSha256||receipt.installedVersion!==expected?.installedVersion;
      }))throw Error('Host result does not match original target and sealed installer');
      if(body.success&&job.deploymentTarget==='host-controller'&&['canary','promote'].includes(job.action)&&!job.deviceIds.every(id=>parsedHosts.some(receipt=>receipt.deviceId===id)))throw new Conflict('Verified host installer receipt required for every target');
      const results = body.results === undefined ? [] : body.results;
      if (!Array.isArray(results) || results.length > 20) throw new Error('Invalid result count');
      if(job.deploymentTarget==='host-controller'&&results.length)throw Error('Host installation cannot report guest generation results');
      const parsed = results.map(parseInventory);
      if (new Set(parsed.map(r => r.deviceId)).size !== parsed.length || parsed.some(r => !job.deviceIds.includes(r.deviceId))) throw new Error('Unexpected result device');
      if (body.success && job.deploymentTarget!=='host-controller' && ['canary','promote','inventory','rollback','sanity','permission-reset'].includes(job.action) && !job.deviceIds.every(id => parsed.some(r => r.deviceId === id))) throw new Conflict('All target results are required');
      if(body.success&&job.action==='sanity'&&parsed.some(r=>r.health?.state!=='healthy'||r.health.activeGenerationId!==r.activeGenerationId))throw new Conflict('Fresh app health required for sanity success');
      if (body.success && job.deploymentTarget!=='host-controller' && ['canary','promote'].includes(job.action) && parsed.some(r => !r.generations.some(g => g.id === r.activeGenerationId && g.live && g.gitCommit === job.sha))) throw new Conflict('Serving revision does not match candidate');
      if (body.success && job.action === 'rollback' && parsed.some(r => r.activeGenerationId !== job.generationId || !r.generations.some(g => g.id === job.generationId && g.live) || job.force && r.generations.some(g => g.id === job.expectedActiveGenerationId && g.live))) throw new Conflict('Rollback outcome is not verified');
      return this.ctx.storage.transactionSync(()=>{
      for (const inventory of parsed) this.ctx.storage.sql.exec('INSERT INTO inventory VALUES (?,?) ON CONFLICT(device_id) DO UPDATE SET data=excluded.data', inventory.deviceId, JSON.stringify(inventory));
      if(requests.length){job.maintenance=Object.fromEntries(requests.map(r=>[r.deviceId,r]));if(body.success)this.ctx.storage.sql.exec('INSERT OR IGNORE INTO maintenance_waiters VALUES (?)',job.id);}
      if(capacities.length)job.maintenanceCapacity=Object.fromEntries(capacities.map(receipt=>[receipt.deviceId,receipt]));
      if(parsedHosts.length)job.hostControllerReceipts=Object.fromEntries(parsedHosts.map(receipt=>[receipt.deviceId,receipt]));
      // A current authenticated listener-only preparation that never obtained
      // a handoff ticket cannot have changed the installed selector. Keep its
      // evidence, but do not quarantine unrelated command admission forever.
      const listenerPreparationFailed=job.listenerUpdateOnly&&job.listenerUpdate?.state==='waiting-idle'&&![...this.ctx.storage.sql.exec('SELECT 1 FROM listener_handoffs WHERE job_id=? UNION ALL SELECT 1 FROM listener_stage_handoffs WHERE job_id=? LIMIT 1',job.id,job.id)].length;
      job.results = Object.fromEntries(parsed.map(r => [r.deviceId,r])); job.state = body.success ? 'succeeded' : job.action==='resource-release'&&!listenerPreparationFailed?'uncertain':'failed';
      if(body.success&&job.desktopCdRolloutId&&job.deploymentTarget==='guest-desktop'&&['canary','promote'].includes(job.action)&&!job.desktopCdInstalledAt)Object.assign(job,{desktopCdInstalledAt:Date.now()});
      job.error = typeof body.error === 'string' ? body.error : undefined; this.save(job);
      if(body.success && ['canary','promote'].includes(job.action) && job.resetPermissions){
        const macs=pipelineTargets().flatMap(t=>t.devices).filter(d=>d.platform==='mac'&&job.deviceIds.includes(d.deviceId));
        for(const device of macs){const current=job.results?.[device.deviceId];if(current?.activeGenerationId)this.command({action:'permission-reset',requestId:job.id+'-reset-'+device.deviceId,deviceId:device.deviceId,expectedActiveGenerationId:current.activeGenerationId},job.actor,true);}
      }
      if(body.success && ['canary','promote'].includes(job.action) && !job.resetPermissions){
        const channel=job.action==='canary'?'canary':'production';
        if(job.deploymentTarget==='host-controller'){
          for(const deviceId of job.deviceIds){
            const sanity=this.command({action:'sanity',requestId:job.id+'-sanity-'+deviceId,channel,deviceId},job.actor,true).job;
            this.save({...sanity,postDeployForJobId:job.id});
          }
        }else{const sanity=this.command({action:'sanity',requestId:job.id+'-sanity',channel,...(job.deviceIds.length===1?{deviceId:job.deviceIds[0]}:{})},job.actor,true).job;if(job.desktopCdRolloutId)this.save({...sanity,postDeployForJobId:job.id});}
      }
      return Response.json({ job });
      });
    } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Pipeline unavailable' }, { status: error instanceof Conflict || error instanceof PipelinePolicyConflict || error instanceof HostCdConflict || error instanceof DesktopCdConflict ? 409 : 400 }); }
  }
}
