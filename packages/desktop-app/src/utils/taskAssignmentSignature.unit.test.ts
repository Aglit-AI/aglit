import { enrichTaskAssignmentSnapshot, taskAssignmentSignature } from './taskAssignmentSignature';

it('ignores huge and cyclic execution payloads while tracking explicit presentation scope', () => {
  const assignment: any = { handoff: { task_id: 'task' }, employee: { sessionId: 'session' } };
  const expected = taskAssignmentSignature(assignment);
  assignment.latestResult = assignment;
  assignment.creationIntent = { description: 'x'.repeat(1000000) };
  assignment.employee.metadata = assignment;
  expect(taskAssignmentSignature(assignment)).toBe(expected);
  assignment.employee.sessionId = 'recovered';
  expect(taskAssignmentSignature(assignment)).not.toBe(expected);
});

it('upgrades partial compact snapshot session scope without changing execution lifecycle', () => {
  const existing = {
    id: 'execution',
    result: 'completed',
    metadata: {
      isExecuting: false,
      employeeTask: { handoff: { task_id: 'task' }, employee: { chatPath: '/chat' } },
    },
  } as any;
  const incoming = {
    id: 'execution',
    result: 'pending',
    metadata: {
      employeeTask: {
        ...existing.metadata.employeeTask,
        employee: {
          chatPath: '/chat',
          sessionId: 'session',
          agentId: 'agent',
          deviceId: 'device',
          workspaceId: 'workspace',
        },
      },
    },
  } as any;
  const enriched = enrichTaskAssignmentSnapshot(existing, incoming);
  expect(enriched.result).toBe('completed');
  expect((enriched.metadata?.employeeTask as any).employee.sessionId).toBe('session');
  expect(enrichTaskAssignmentSnapshot(enriched, incoming)).toBe(enriched);
  expect(enrichTaskAssignmentSnapshot(existing, { ...incoming, id: 'other' })).toBe(existing);
});
