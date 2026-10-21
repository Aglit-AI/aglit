import type { DurableObjectStorage } from '@cloudflare/workers-types';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { readPipelineRetentionInputs as readCore } from '../../../../scripts/deploy/package-output-pipeline-inputs.cjs';

type Result = components['schemas']['PipelineRetentionInputs'];

/** Complete bounded input selection only. No expiry, scheduling or job mutation. */
export function readPipelineRetentionInputs(storage: Pick<DurableObjectStorage, 'sql'>, configuredDeviceIds: readonly string[]): Promise<Result> {
  return readCore(storage, configuredDeviceIds) as Promise<Result>;
}
