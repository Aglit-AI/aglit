import {
  readFirstSessionTimelineEntriesAsync,
  readFirstSessionTimelineMatchesAsync,
  type SessionTimelineLogEntry,
} from './session-timeline-log';
import type { ToolResultMeta } from '@aglit-ai/types';

function hasPersistedId(entry: SessionTimelineLogEntry): entry is SessionTimelineLogEntry & { id: string } {
  return 'id' in entry && typeof entry.id === 'string';
}

export async function readNativeTaskRecoveryReceipts(sessionPath: string, clientIds: string[]) {
  const recoveryIds = new Set(clientIds.filter(id => id.startsWith('task-recovery:')));
  if (!recoveryIds.size) return new Map<string, SessionTimelineLogEntry & { id: string }>();
  const entries = await readFirstSessionTimelineMatchesAsync(sessionPath, {
    roles: ['system'],
    limit: recoveryIds.size,
    predicate: entry => entry.role === 'system' && hasPersistedId(entry) && recoveryIds.has(entry.id) &&
      entry.metadata?.source === 'task_lifecycle' &&
      (entry.metadata as ToolResultMeta).taskLifecycle?.action === 'resumed',
  });
  return new Map(entries.filter(hasPersistedId).map(entry => [entry.id, entry] as const));
}

/** Native provider transcripts do not contain the app-owned creation receipt. */
export async function readNativeTaskCreationMessage(
  sessionPath: string,
  employeeId: string,
  sessionId: string,
  readOnly: boolean
) {
  // A fork owns neither the source task nor its lifecycle/navigation receipt.
  if (readOnly) return undefined;
  const prefix = await readFirstSessionTimelineEntriesAsync(sessionPath, 8);
  const entry = prefix.find(entry => {
    const lifecycle = (entry.metadata as { taskLifecycle?: ToolResultMeta['taskLifecycle'] } | undefined)?.taskLifecycle;
    return entry.role === 'system' && entry.metadata?.source === 'task_lifecycle' &&
      lifecycle?.action === 'created';
  });
  if (!entry) return undefined;
  const lifecycle = (entry.metadata as { taskLifecycle: NonNullable<ToolResultMeta['taskLifecycle']> }).taskLifecycle;
  return {
    id: `${sessionId}:${employeeId}:task-lifecycle:${lifecycle.eventId}`,
    sessionId, role: entry.role, content: entry.content, timestamp: new Date(entry.timestamp),
    messageType: 'message',
    metadata: { ...entry.metadata, timelineSequence: entry.sequence },
  };
}
