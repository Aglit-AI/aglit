import type { ToolExecutionRecord } from '@aglit-ai/types';

import { resolveToolPresentationModel } from '../../../stores/toolPresentationStore';
import { resolveToolPreviewMetadata } from '../utils/toolPreview';
import { resolveToolDetailExecution } from './toolDetailExecution';

/** Read the submitted command, never a terminal snapshot or transport envelope. */
export function resolveStreamTerminalCommand(
  streamId: string,
  executions: ToolExecutionRecord[]
): string | null {
  for (let index = executions.length - 1; index >= 0; index -= 1) {
    const execution = resolveToolDetailExecution(executions[index]) ?? executions[index];
    if (execution.approvalStatus === 'rejected' || execution.approvalStatus === 'pending') continue;
    const args = execution.arguments;
    const metadata = resolveToolPreviewMetadata(execution);
    if (![metadata?.streamId, metadata?.windowId, metadata?.terminalSessionId,
      args.windowId, args.window_id].includes(streamId)) continue;
    // Reads, snapshots and unsubmitted keystrokes must retain the last command.
    if (args.submit_command === false) continue;
    const command = typeof args.command === 'string' ? args.command
      : args.action === 'type' && typeof args.text === 'string' ? args.text
        : typeof args.cmd === 'string' ? args.cmd
          : typeof metadata?.terminal?.command === 'string' ? metadata.terminal.command : null;
    if (command?.trim()) return command;
  }
  return null;
}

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
