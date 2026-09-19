import { taskAssignmentAttention } from './taskAssignmentAttention';

const now = Date.parse('2026-09-10T20:00:00Z');
const tool = {
  id: 'execution',
  toolName: 'p1_task',
  timestamp: new Date(now),
  arguments: { action: 'run', employee_id: 'agle' },
  result: 'started',
  metadata: {
    employeeTask: {
      handoff: { task_id: 'task', task_name: 'Review', employee_name: 'Agle' },
      manager: { ticketId: 'AGLE-4' },
      employee: {
        agentId: 'agle',
        deviceId: 'employee-device',
        workspaceId: 'workspace',
        sessionId: 'child-chat',
        chatPath: '/unrelated-path',
      },
    },
  },
} as any;

it('uses explicit backend scope and stable assignment identity across execution retries', () => {
  const notification = taskAssignmentAttention(tool, 'workspace', now)!;
  expect(notification.data).toMatchObject({
    sessionId: 'child-chat',
    deviceId: 'employee-device',
    agentId: 'agle',
    taskId: 'task',
    workspaceId: 'workspace',
    agentName: 'Agle',
  });
  expect(taskAssignmentAttention({ ...tool, id: 'retry' }, 'workspace', now)?.data.eventId).toBe(
    notification.data.eventId
  );
});
it('opens an automatically started chat from the create receipt', () => {
  expect(
    taskAssignmentAttention(
      { ...tool, arguments: { action: 'create', employee_id: 'agle', name: 'Review' } },
      'workspace',
      now
    )?.data.sessionId
  ).toBe('child-chat');
});
it('rejects failed, stale, future, wrong-workspace and incomplete receipts', () => {
  expect(taskAssignmentAttention({ ...tool, isError: true }, 'workspace', now)).toBeNull();
  expect(taskAssignmentAttention(tool, 'workspace', now + 600001)).toBeNull();
  expect(taskAssignmentAttention(tool, 'workspace', now - 60001)).toBeNull();
  expect(taskAssignmentAttention(tool, 'other', now)).toBeNull();
  const incomplete = {
    ...tool,
    metadata: {
      employeeTask: {
        ...tool.metadata.employeeTask,
        employee: { chatPath: '/employees/device/chats/chat' },
      },
    },
  };
  expect(taskAssignmentAttention(incomplete, 'workspace', now)).toBeNull();
});
