import { readFirstSessionTimelineEntriesAsync } from './session-timeline-log';
import { hydrateHistoricalTaskCreationEntry } from './task-lifecycle-history';
import type { ChatHistoryRuntimeBindings } from './history-runtime-bindings';
import type { ToolResultMeta } from '@aglit-ai/types';

/** Native provider transcripts do not contain the app-owned creation receipt. */
export async function readNativeTaskCreationMessage(
  sessionPath: string,
  employeeId: string,
  sessionId: string,
  readOnly: boolean,
  resolve: ChatHistoryRuntimeBindings['resolveTaskCreationActor']
) {
  // A fork owns neither the source task nor its lifecycle/navigation receipt.
  if (readOnly) return undefined;
  const prefix = await readFirstSessionTimelineEntriesAsync(sessionPath, 8);
  const stored = prefix.find(entry => {
    const lifecycle = (entry.metadata as { taskLifecycle?: ToolResultMeta['taskLifecycle'] } | undefined)?.taskLifecycle;
    return entry.role === 'system' && entry.metadata?.source === 'task_lifecycle' &&
      lifecycle?.action === 'created';
  });
  if (!stored) return undefined;
  const entry = await hydrateHistoricalTaskCreationEntry(stored, employeeId, sessionId, resolve);
  const lifecycle = (entry.metadata as { taskLifecycle: NonNullable<ToolResultMeta['taskLifecycle']> }).taskLifecycle;
  return {
    id: `${sessionId}:${employeeId}:task-lifecycle:${lifecycle.eventId}`,
    sessionId, role: entry.role, content: entry.content, timestamp: new Date(entry.timestamp),
    messageType: 'message',
    metadata: { ...entry.metadata, timelineSequence: entry.sequence },
  };
}
