import type { PipelineJob } from './pipeline-contract';

export type PipelineWakeChannel = 'builds' | 'commands';

/** Wake only consumers of queued work, never idle inventory subscribers. */
export function pipelineWakeChannels(
  jobs: Iterable<PipelineJob>,
  githubBuilds: boolean,
  observedDeviceIds?: Set<string>
): Set<PipelineWakeChannel> {
  const channels = new Set<PipelineWakeChannel>();
  for (const job of jobs) {
    if (job.state !== 'queued') continue;
    if (observedDeviceIds && !job.deviceIds.some(id => observedDeviceIds.has(id))) continue;
    if (job.action === 'build') {
      // GitHub-owned builds are claimed by their exact workflow job ID.
      if (!githubBuilds || job.actor === 'pipeline-cd' && job.deploymentTarget === 'guest-desktop' && job.buildMode === 'managed-shell' || job.deploymentTarget === 'host-controller' && job.hostProducerRecipeId && job.hostProducerAdmission) channels.add('builds');
    } else if (job.action === 'resource-release' ||
      job.action === 'reconcile' && (job.reconciliationTargetAction === 'resource-release' || job.reconciliationTargetAction === 'build' && job.deploymentTarget === 'host-controller')) {
      channels.add('builds');
    } else {
      channels.add('commands');
    }
  }
  return channels;
}
