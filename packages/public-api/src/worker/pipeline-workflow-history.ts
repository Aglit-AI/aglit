import type { DurableObjectStorage } from '@cloudflare/workers-types';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { pipelineFlows } from './pipeline-catalog';
import { pipelineTargets } from './pipeline-targets';

type History = components['schemas']['PipelineWorkflowHistory'];
type Job = components['schemas']['PipelineJob'];
/** Titles from the previous native workflow UI; no dispatch or admission authority. */
const definitions = [
  { id: 'feature', name: 'Feature acceptance' }, { id: 'host', name: 'Host to VM control' },
  { id: 'sanity', name: 'Runtime sanity check' }, { id: 'maintenance', name: 'Device cleanup' },
  { id: 'gates', name: 'Release gates' },
];
/** Existing saved data only. Missing storage fails closed without creating or migrating anything. */
export function readPipelineWorkflowHistory(storage: Pick<DurableObjectStorage, 'sql'>, packageName: History['packageName']): History {
  const target = packageName === 'host-app' ? 'host-controller' : 'guest-desktop';
  const jobs = [...storage.sql.exec<{ data: string; parentChannel: 'canary' | 'production' | null }>(`
    SELECT child.data, COALESCE(json_extract(parent.data,'$.channel'),
      CASE json_extract(parent.data,'$.action') WHEN 'canary' THEN 'canary' WHEN 'promote' THEN 'production' END) AS parentChannel
    FROM jobs child LEFT JOIN jobs parent
      ON parent.id=COALESCE(json_extract(child.data,'$.workflowForDeploy'),json_extract(child.data,'$.postDeployForJobId'))
        AND json_extract(parent.data,'$.flowId') IS NULL
    WHERE json_extract(child.data,'$.flowId') IS NULL AND (
      (json_extract(child.data,'$.workflowForDeploy') IS NULL AND json_extract(child.data,'$.postDeployForJobId') IS NULL
        AND COALESCE(json_extract(child.data,'$.deploymentTarget'),'guest-desktop')=?)
      OR (parent.id IS NOT NULL AND COALESCE(json_extract(parent.data,'$.deploymentTarget'),'guest-desktop')=?))
    ORDER BY child.created_at DESC,child.id DESC LIMIT 100`, target, target)].map(row => ({ job: JSON.parse(row.data) as Job, parentChannel: row.parentChannel }));
  const policies = [...storage.sql.exec<{ data: string }>(
    "SELECT data FROM policies WHERE policy_key IN ('desktop:canary','desktop:production') ORDER BY policy_key")].map(row => JSON.parse(row.data) as History['policies'][number]);
  return {
    packageName, readAt: new Date().toISOString(),
    resources: pipelineFlows.find(flow => flow.id === 'desktop')!.resources
      .filter(resource => packageName !== 'host-app' || resource.id !== 'desktop-download')
      .map(({ id, name, stage, provider, url }) => ({ id, name, stage, provider, ...(url ? { url } : {}) })),
    teams: pipelineTargets().map(({ name, channel, devices }) => {
      if (channel !== 'canary' && channel !== 'production') throw Error('Unknown saved target channel');
      return { name, channel, devices: devices.map(({ deviceId, name, platform }) => ({ deviceId, name, platform })) };
    }),
    policies, definitions: definitions.filter(item => packageName !== 'host-app' || item.id !== 'feature'),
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
