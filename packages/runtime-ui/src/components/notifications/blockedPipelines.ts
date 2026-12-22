type PipelineSnapshot = {
  id?: string;
  name?: string;
  packagePath?: string;
  status?: string;
  configurationError?: string;
  removedSourceCommit?: string;
  admissionHold?: string;
  currentRunUnavailable?: boolean;
  currentRun?: {
    status?: string;
    waitReason?: string;
    cancelRequestedAt?: string;
    commands?: ReadonlyArray<{ status?: string; waitReason?: string; cancelRequestedAt?: string }>;
  };
};

const deviceWait = /^(?:No eligible |Waiting for (?:an? |the )?(?:eligible |enrolled )?(?:device|runner|Pipeline owner inventory)|(?:Original|Required|Registered) .*runner.*unavailable|Original installed pipeline employee unavailable|The selected Pipeline employee is absent|Set up and authorize a CLI acceptance device|Pipeline controller cannot start on )/i;
const deviceInventoryWaits = new Set([
  'The Pipeline controller cannot read the enrolled device inventory',
  'The Pipeline controller cannot reach every enrolled device',
  'Multiple enrolled devices report the selected Pipeline employee',
]);

function blockedReason(pipeline: PipelineSnapshot) {
  if (pipeline.removedSourceCommit) return;
  if (pipeline.status === 'configuration-error' || pipeline.configurationError) return 'Configuration error';
  if (pipeline.currentRunUnavailable) return;
  const run = pipeline.currentRun;
  if (run?.status === 'failed' || run?.status === 'interrupted') return 'Latest run failed';
  if (!run || run.cancelRequestedAt || ['succeeded', 'cancelled', 'skipped', 'superseded'].includes(run.status ?? '')) return;
  const waits = (run.commands ?? []).flatMap(command => !command.cancelRequestedAt
    && ['pending', 'blocked', 'queued', 'waiting'].includes(command.status ?? '') && command.waitReason
    ? [command.waitReason] : []);
  if (waits.includes('Awaiting manual approval')) return 'Waiting for approval';
  if (waits.includes('Stage paused') || run.waitReason?.startsWith('Waiting at a gate')) return 'Waiting at a gate';
  if (waits.some(reason => deviceInventoryWaits.has(reason) || deviceWait.test(reason))) return 'Waiting for an eligible device';
  // The controller marks a run this way after its runner has refused a step for ten minutes.
  if (run.status === 'waiting' && run.waitReason?.startsWith('Waiting to start ')) return 'Waiting for a device';
}

export function collectBlockedPipelines(pipelines: readonly PipelineSnapshot[]) {
  const current = new Map<string, PipelineSnapshot>();
  for (const pipeline of pipelines) {
    if (!pipeline.id || pipeline.admissionHold || current.has(pipeline.id)) continue;
    current.set(pipeline.id, pipeline);
  }
  return [...current].flatMap(([id, pipeline]) => {
    const reason = blockedReason(pipeline);
    return reason ? [{ id, name: pipeline.name || pipeline.packagePath || id, reason }] : [];
  }).sort((first, second) => first.name.localeCompare(second.name));
}
