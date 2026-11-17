import { readFirstSessionTimelineEntriesAsync } from './session-timeline-log';
import type { ToolResultMeta } from '@aglit-ai/types';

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
