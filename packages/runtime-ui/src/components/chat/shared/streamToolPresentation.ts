import type { ToolExecutionRecord } from '@aglit-ai/types';

import { resolveToolPresentationModel } from '../../../stores/toolPresentationStore';
import { resolveToolPreviewMetadata } from '../utils/toolPreview';
import { resolveToolDetailExecution } from './toolDetailExecution';

/** A thumbnail shares the audited presentation of its exact owning tool call. */
export function resolveStreamToolPresentation(
  streamId: string,
  executions: ToolExecutionRecord[]
) {
  for (let index = executions.length - 1; index >= 0; index -= 1) {
    const execution = executions[index];
    if (resolveToolPreviewMetadata(execution)?.streamId !== streamId) continue;
    return resolveToolPresentationModel({
      execution: resolveToolDetailExecution(execution) ?? execution,
    });
  }
  return null;
}
