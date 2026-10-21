import { createDevicePipelineService } from '@aglit-ai/pipeline-app/device-service';
import { createLegacyPipelineCustody } from '@aglit-ai/pipeline-app/legacy-custody';
import { getLocalSessionDeviceId } from '../chat/session-config-utils';
import { createDevicePipelineAgentAdapter } from './device-pipeline-agent-adapter';

type Service = ReturnType<typeof createDevicePipelineService>;
let runtime: Service | undefined;
let custody: ReturnType<typeof createLegacyPipelineCustody> | undefined;
let closing: Promise<void> | undefined;
let stopped = false;
let startRetry: ReturnType<typeof setTimeout> | undefined;

/** The API runtime, rather than a viewer request, owns one durable scheduler.
 * Existing native package work retains custody until deliberate migration.
 */
export function getDevicePipelineRuntime(): Service {
  if (closing || stopped) throw new Error('Pipeline runtime is shutting down');
  if (runtime) return runtime;
  const fence = createLegacyPipelineCustody({ deviceId: getLocalSessionDeviceId() });
  let agent: ReturnType<typeof createDevicePipelineAgentAdapter> | undefined;
  const agentRuntime = () => agent ??= createDevicePipelineAgentAdapter();
  runtime = createDevicePipelineService({
    admissionPolicy: pipeline => fence.policy(pipeline),
    nodeEnvironment: ({ pipeline, run, node }) => fence.nativeEnvironment({
      repositoryUrl: pipeline.repositoryUrl, packagePath: run.packagePath,
      sourceCommit: run.sourceCommit, node,
    }),
    agentAdapter: {
      start: input => agentRuntime().start(input),
      poll: reference => agentRuntime().poll(reference),
    },
    onError: () => console.warn('[Pipelines] Durable controller is waiting; existing work is preserved.'),
  });
  custody = fence;
  return runtime;
}

export function startDevicePipelineRuntime(): void {
  if (closing || startRetry) return;
  stopped = false;
  try {
    getDevicePipelineRuntime().start();
  } catch {
    // A previous API generation may still hold the durable scheduler lease.
    // Its pipeline ownership must not prevent the rest of the API from starting.
    startRetry = setTimeout(() => {
      startRetry = undefined;
      startDevicePipelineRuntime();
    }, 5000);
    startRetry.unref();
  }
}

/** Called by controlled runtime shutdown; native commands retain their own supervisors. */
export async function closeDevicePipelineRuntime(): Promise<void> {
  if (closing) return closing;
  stopped = true;
  clearTimeout(startRetry);
  startRetry = undefined;
  const service = runtime;
  const owner = custody;
  closing = (async () => {
    try {
      if (service) await service.close();
    } finally {
      owner?.close();
      runtime = undefined;
      custody = undefined;
    }
  })();
  try { await closing; } finally { closing = undefined; }
}
