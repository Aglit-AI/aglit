import type { SessionMessage, TaskReassignmentActivity, ToolResultMeta } from '@aglit-ai/types';

import type { TextChatTimelineItem } from './TextChatTimeline';
import { addTaskReassignmentEntries } from './taskReassignmentTimeline';

const taskId = 'canonical-task';
const scope = { sessionId: 'received-chat', employeeId: 'miki', deviceId: 'miki-device', taskId };
const move: TaskReassignmentActivity = {
  id: 'same-task-transfer',
  at: Date.parse('2026-11-18T03:45:11.801Z'),
  source: { sessionId: 'original-chat', employeeId: 'agle', deviceId: 'agle-device', name: 'Agle' },
  destination: { sessionId: scope.sessionId, employeeId: scope.employeeId, deviceId: scope.deviceId, name: 'Miki' },
};

function message(data: SessionMessage): TextChatTimelineItem {
  return { type: 'message', timestamp: data.timestamp, data };
}

function lifecycle(
  action: NonNullable<ToolResultMeta['taskLifecycle']>['action'],
  at: number,
  overrides: Partial<NonNullable<ToolResultMeta['taskLifecycle']>> = {}
): TextChatTimelineItem {
  const timestamp = new Date(at);
  return message({
    role: 'system', sessionId: scope.sessionId, timestamp, content: 'Task activity',
    metadata: {
      source: 'task_lifecycle',
      taskLifecycle: { eventId: `${taskId}:${action}:${timestamp.toISOString()}`, taskId, action, actorLabel: 'System', ...overrides },
    },
  });
}

test('hides the receiving copy creation and retains the original history and named move', () => {
  const originalCreation = lifecycle('created', move.at - 8000);
  originalCreation.timestamp = new Date(move.at + 5000);
  const oldReply = message({ role: 'assistant', sessionId: 'original-chat', content: 'Agle replied', timestamp: new Date(move.at - 1000) });
  const copiedCreation = lifecycle('created', Date.parse('2026-11-18T03:45:13.217Z'));
  const pause = lifecycle('paused', move.at + 2000);
  const newReply = message({ role: 'assistant', sessionId: scope.sessionId, content: 'Miki replied', timestamp: new Date(move.at + 3000) });
  const completion = lifecycle('completed', move.at + 4000);
  const stored = [originalCreation, oldReply, copiedCreation, pause, newReply, completion];

  expect(addTaskReassignmentEntries(stored, scope, [move])).toEqual([
    originalCreation, oldReply, pause, newReply, completion,
    { type: 'task-reassignment', timestamp: new Date(move.at), data: move },
  ]);
  expect(stored).toContain(copiedCreation);
});

test('keeps creation rows when receiving scope or verified task identity differs', () => {
  const creation = lifecycle('created', move.at + 1000);
  const unrelatedTask = lifecycle('created', move.at + 2000, { taskId: 'other-task' });
  const namedCreation = lifecycle('created', move.at + 3000, { actorLabel: 'Agle' });
  const reportedCreation = lifecycle('created', move.at + 4000, { eventId: 'unrelated-event' });
  const otherChat = message({ ...creation.data, sessionId: 'original-chat' });
  expect(addTaskReassignmentEntries([creation], scope, [])).toEqual([creation]);
  for (const mismatched of [
    { ...scope, sessionId: 'other-chat' },
    { ...scope, employeeId: 'other-employee' },
    { ...scope, deviceId: 'other-device' },
    { ...scope, taskId: '' },
  ]) {
    expect(addTaskReassignmentEntries([creation], mismatched, [move])).toContain(creation);
  }
  expect(addTaskReassignmentEntries([unrelatedTask, namedCreation, reportedCreation, otherChat], scope, [move]).slice(0, -1))
    .toEqual([unrelatedTask, namedCreation, reportedCreation, otherChat]);
});
