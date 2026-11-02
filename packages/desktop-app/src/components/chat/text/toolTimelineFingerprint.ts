import type { ToolExecutionRecord } from '@aglit-ai/types';

import {
  taskAssignmentSignature,
  taskMessageSignature,
} from '../../../utils/taskAssignmentSignature';
import { resolveToolPreviewMetadata } from '../utils/toolPreview';

export const fingerprintToolRecord = (tool: ToolExecutionRecord | undefined): string => {
  if (!tool) {
    return '';
  }
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : {};
  const rawArgs =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : {};
  const finalMessage = typeof rawArgs.finalMessage === 'string' ? rawArgs.finalMessage : '';
  return [
    tool.id ?? '',
    tool.isExecuting ? '1' : '0',
    tool.isError ? '1' : '0',
    String(tool.status ?? ''),
    tool.result == null ? '0' : '1',
    String(finalMessage),
    metadata.waitingForUserResolved === true ? '1' : '0',
    metadata.isExecuting === true ? '1' : '0',
    taskAssignmentSignature(resolveToolPreviewMetadata(tool)?.employeeTask),
    taskMessageSignature(
      resolveToolPreviewMetadata(tool)?.taskMessage,
      resolveToolPreviewMetadata(tool)?.navigation
    ),
  ].join(':');
};
