import type { DurableObjectStorage } from '@cloudflare/workers-types';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { pipelineFlows, pipelineWorkflowDefinitions } from './pipeline-catalog';
import { pipelineTargets } from './pipeline-targets';

type History = components['schemas']['PipelineWorkflowHistory'];
type Job = components['schemas']['PipelineJob'];
function savedMobileStores(value: unknown): NonNullable<History['mobileStores']> {
  if (!Array.isArray(value) || value.length > 2) return [];
  const urls = {'app-store':'https://appstoreconnect.apple.com/apps/6754395814/distribution/reviewsubmissions','google-play':'https://play.google.com/console'} as const;
  const stores: NonNullable<History['mobileStores']> = [], seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || !Object.hasOwn(urls,item.store) || seen.has(item.store) || !Number.isSafeInteger(item.checkedAt) || item.checkedAt < 0 ||
      !['unknown','draft','waiting-for-review','in-review','rejected','approved','published'].includes(item.state) ||
      [item.version,item.build].some((part,index) => part !== null && (typeof part !== 'string' || !part.length || part.length > (index ? 32 : 64) || /[\u0000-\u001f]/.test(part)))) continue;
    seen.add(item.store);
    const rawState=typeof item.rawState==='string'&&item.rawState.length>0&&item.rawState.length<=96&&!/[\u0000-\u001f]/.test(item.rawState)?item.rawState:null;
    const hasReason=item.state==='rejected'&&typeof item.reason==='string'&&item.reason.trim().length>0&&item.reason.length<=4000&&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(item.reason)&&['store-api','operator'].includes(item.reasonSource);
    stores.push({store:item.store,checkedAt:item.checkedAt,state:item.state,version:item.version,build:item.build,rawState,
      reason:hasReason?item.reason:null,reasonSource:hasReason?item.reasonSource:'unavailable',consoleUrl:urls[item.store as keyof typeof urls]});
  }
  return stores;
}
/** Existing saved data only. Missing storage fails closed without creating or migrating anything. */
export function readPipelineWorkflowHistory(storage: Pick<DurableObjectStorage, 'sql'>, packageName: History['packageName'], mobileStores?: unknown): History {
  const mobile = packageName === 'mobile-app', flow = mobile ? 'mobile' : 'desktop';
  const target = packageName === 'host-app' ? 'host-controller' : 'guest-desktop';
  const parentFlow = mobile ? "json_extract(parent.data,'$.flowId')='mobile'" : "json_extract(parent.data,'$.flowId') IS NULL";
  const children = mobile ? "(json_extract(child.data,'$.flowId')='mobile' OR (json_extract(child.data,'$.flowId') IS NULL AND parent.id IS NOT NULL))" : `json_extract(child.data,'$.flowId') IS NULL AND (
    (json_extract(child.data,'$.workflowForDeploy') IS NULL AND json_extract(child.data,'$.postDeployForJobId') IS NULL
      AND COALESCE(json_extract(child.data,'$.deploymentTarget'),'guest-desktop')=?)
    OR (parent.id IS NOT NULL AND COALESCE(json_extract(parent.data,'$.deploymentTarget'),'guest-desktop')=?))`;
  const jobs = [...storage.sql.exec<{ data: string; parentChannel: 'canary' | 'production' | null }>(`
    SELECT child.data, COALESCE(json_extract(parent.data,'$.channel'),
      CASE json_extract(parent.data,'$.action') WHEN 'canary' THEN 'canary' WHEN 'promote' THEN 'production' END) AS parentChannel
    FROM jobs child LEFT JOIN jobs parent
      ON parent.id=COALESCE(json_extract(child.data,'$.workflowForDeploy'),json_extract(child.data,'$.postDeployForJobId'))
        AND ${parentFlow}
    WHERE ${children}
    ORDER BY child.created_at DESC,child.id DESC LIMIT 100`, ...(mobile ? [] : [target, target]))].map(row => ({ job: JSON.parse(row.data) as Job, parentChannel: row.parentChannel }));
  const policies = [...storage.sql.exec<{ data: string }>(
    "SELECT data FROM policies WHERE policy_key IN (?,?) ORDER BY policy_key", flow+':canary', flow+':production')].map(row => JSON.parse(row.data) as History['policies'][number]);
  return {
    packageName, readAt: new Date().toISOString(),
    resources: pipelineFlows.find(value => value.id === flow)!.resources
      .filter(resource => packageName !== 'host-app' || resource.id !== 'desktop-download')
      .map(({ id, name, stage, provider, url }) => ({ id, name, stage, provider, ...(url ? { url } : {}) })),
    teams: mobile ? [] : pipelineTargets().map(({ name, channel, devices }) => {
      if (channel !== 'canary' && channel !== 'production') throw Error('Unknown saved target channel');
      return { name, channel, devices: devices.map(({ deviceId, name, platform }) => ({ deviceId, name, platform })) };
    }),
    policies, definitions: pipelineWorkflowDefinitions(packageName), ...(mobile ? {mobileStores:savedMobileStores(mobileStores)} : {}),
    jobs: jobs.map(({ job, parentChannel }) => {
      const channel = job.channel ?? parentChannel;
      const outcomes: History['jobs'][number]['outcomes'] = [];
      for (const [workflow, checks] of [['feature', job.featureAcceptance], ['host', job.hostAcceptance]] as const)
        for (const [deviceId, check] of Object.entries(checks ?? {}))
          for (const [name, gate] of Object.entries(check.gates))
            if (gate && typeof gate === 'object' && 'state' in gate && typeof gate.state === 'string')
              outcomes.push({ deviceId, workflow, name, state: gate.state });
      for (const [deviceId, result] of Object.entries(job.maintenanceCompletion ?? {}))
        outcomes.push({ deviceId, workflow: 'maintenance', name: 'Device cleanup', state: result.state });
      return { id: job.id, action: job.action, state: job.state, createdAt: job.createdAt, updatedAt: job.updatedAt,
        deviceIds: job.deviceIds.slice(0, 16), outcomes: outcomes.slice(0, 128),
        ...(channel ? { channel } : {}), ...(job.sha ? { sourceCommit: job.sha } : {}),
        ...(job.releaseId ? { releaseId: job.releaseId } : {}), ...(job.workflowForDeploy ? { workflowForDeploy: job.workflowForDeploy } : {}),
        ...(job.postDeployForJobId ? { postDeployForJobId: job.postDeployForJobId } : {}) };
    }),
  };
}
