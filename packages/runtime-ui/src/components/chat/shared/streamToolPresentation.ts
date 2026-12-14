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

// Tiles in one conversation share an immutable execution snapshot. Walk it
// newest first, only as far as the requested tile needs. A new snapshot gets
// its own index, and releasing the old snapshot releases its index too.
const streamOwners = new WeakMap<
  readonly ToolExecutionRecord[],
  { nextIndex: number; latest: Map<string, ToolExecutionRecord> }
>();

function findStreamOwner(streamId: string, executions: readonly ToolExecutionRecord[]) {
  if (!executions.length) return null;
  let index = streamOwners.get(executions);
  if (!index) {
    index = { nextIndex: executions.length - 1, latest: new Map() };
    streamOwners.set(executions, index);
  }

  const known = index.latest.get(streamId);
  if (known) return known;
  while (index.nextIndex >= 0) {
    const execution = executions[index.nextIndex];
    const id = resolveToolPreviewMetadata(execution)?.streamId;
    index.nextIndex -= 1;
    if (typeof id !== 'string' || index.latest.has(id)) continue;
    index.latest.set(id, execution);
    if (id === streamId) return execution;
  }
  return null;
}

/** A thumbnail shares the audited presentation of its exact owning tool call. */
export function resolveStreamToolPresentation(
  streamId: string,
  executions: readonly ToolExecutionRecord[]
) {
  const execution = findStreamOwner(streamId, executions);
  if (!execution) return null;
  return resolveToolPresentationModel({
    execution: resolveToolDetailExecution(execution) ?? execution,
  });
}
