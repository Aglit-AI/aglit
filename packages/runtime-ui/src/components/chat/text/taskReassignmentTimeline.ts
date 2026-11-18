import type { SessionMessage, TaskReassignmentActivity, ToolResultMeta } from '@aglit-ai/types';

import type { TextChatTimelineItem } from './TextChatTimeline';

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

  return [
    ...messages,
    ...history.map(move => ({ type: 'task-reassignment' as const, timestamp: new Date(move.at), data: move })),
  ];
}
