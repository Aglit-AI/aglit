import type { ChatHistoryRuntimeBindings } from './history-runtime-bindings';
import type { SessionTimelineLogEntry } from './session-timeline-log';
import type { ToolResultMeta } from '@aglit-ai/types';

/** Read-only compatibility projection. Never alters the persisted audit entry. */
export async function hydrateHistoricalTaskCreationEntry(
  entry: SessionTimelineLogEntry,
  employeeId: string,
  sessionId: string,
  resolve: ChatHistoryRuntimeBindings['resolveTaskCreationActor']
): Promise<SessionTimelineLogEntry> {
  const lifecycle = (entry.metadata as { taskLifecycle?: Partial<NonNullable<ToolResultMeta['taskLifecycle']>> } | undefined)?.taskLifecycle;
  if (!resolve || entry.role !== 'system' || entry.metadata?.source !== 'task_lifecycle' ||
      lifecycle?.action !== 'created' || lifecycle.actorLabel !== 'System' ||
      typeof lifecycle.taskId !== 'string') return entry;
  const actor = await resolve({ taskId: lifecycle.taskId, employeeId, sessionId }).catch(() => undefined);
  if (!actor) return entry;
  const metadata = { ...entry.metadata, taskLifecycle: { ...lifecycle, ...actor } };
  return { ...entry, content: `${actor.actorLabel} created this task`, metadata };
}
