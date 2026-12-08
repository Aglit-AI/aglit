import type { SessionMessage, TaskReassignmentActivity, ToolResultMeta } from '@aglit-ai/types';

import type { TextChatTimelineItem } from './TextChatTimeline';

type Party = TaskReassignmentActivity['source'];
const label = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** What an agent ran, read from an assistant reply's own metadata. */
function messageModel(item: TextChatTimelineItem): Pick<Party, 'model' | 'reasoningEffort'> | null {
  if (item.type !== 'message' || (item.data as SessionMessage).role !== 'assistant') return null;
  const metadata = (item.data as SessionMessage).metadata as Record<string, unknown> | undefined;
  const model = label(metadata?.model) ?? label(metadata?.chatModel);
  const reasoningEffort = label(metadata?.reasoningEffort) ?? label(metadata?.reasoning_effort);
  return model || reasoningEffort ? { model, reasoningEffort } : null;
}

/** Hand-offs recorded before the card carried models: use the last reply before the move
 * and the first one after it. A recorded value always wins over the inferred one. */
function withModels(move: TaskReassignmentActivity, items: readonly TextChatTimelineItem[]): TaskReassignmentActivity {
  if (move.source.model && move.destination.model) return move;
  let before: ReturnType<typeof messageModel> = null, after: ReturnType<typeof messageModel> = null;
  for (const item of items) {
    const found = messageModel(item);
    if (!found) continue;
    if (item.timestamp.getTime() < move.at) before = found;
    else { after = found; break; }
  }
  const fill = (party: Party, inferred: typeof before): Party => party.model || !inferred ? party : {
    ...party, model: inferred.model, reasoningEffort: party.reasoningEffort ?? inferred.reasoningEffort,
  };
  return { ...move, source: fill(move.source, before), destination: fill(move.destination, after) };
}

export function addTaskReassignmentEntries(
  items: TextChatTimelineItem[],
  session: { sessionId: string; employeeId: string; deviceId?: string; taskId: string },
  history: readonly TaskReassignmentActivity[]
): TextChatTimelineItem[] {
  if (!history.length) return items;

  const cutover = history.find(({ destination }) =>
    destination.sessionId === session.sessionId && destination.employeeId === session.employeeId &&
    (!session.deviceId || destination.deviceId === session.deviceId)
  );

  const messages = session.taskId && cutover && Number.isFinite(cutover.at)
    ? items.filter(item => {
        if (item.type !== 'message') return true;
        const message: SessionMessage = item.data;
        const event = message.metadata?.taskLifecycle as ToolResultMeta['taskLifecycle'];
        // Older receivers emitted a local creation receipt when importing the same task.
        // Use the persisted timestamp because display ordering can adjust timestamps.
        return !(
          message.role === 'system' && message.sessionId === session.sessionId &&
          message.metadata?.source === 'task_lifecycle' && event?.action === 'created' &&
          event.actorLabel === 'System' && event.taskId === session.taskId &&
          typeof event.eventId === 'string' && event.eventId.startsWith(`${session.taskId}:created:`) &&
          new Date(message.timestamp).getTime() >= cutover.at
        );
      })
    : items;

  const ordered = [...messages].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  return [
    ...messages,
    ...history.map(move => ({ type: 'task-reassignment' as const, timestamp: new Date(move.at), data: withModels(move, ordered) })),
  ];
}
