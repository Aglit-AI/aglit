import type { Task } from '@aglit-ai/types';
import { normalizeTaskChatTarget } from './taskChatTarget';

const employeeTask = {
  chatSessionId: 'employee-chat',
  delegatedExecution: {
    employeeDeviceId: 'mike',
    employeeAgentId: 'mike-agent',
  },
} as Task;

describe('legacy task chat target adapter', () => {
  it('routes an employee copy without a delegated session to its persisted owner', () => {
    expect(
      normalizeTaskChatTarget(employeeTask, { deviceId: 'milly', agentId: 'milly-agent' })
        .chatTarget
    ).toEqual({ sessionId: 'employee-chat', deviceId: 'mike', agentId: 'mike-agent' });
    expect(employeeTask.chatTarget).toBeUndefined();
  });
  it('preserves the authoritative API target', () => {
    const task = {
      ...employeeTask,
      chatTarget: { sessionId: 'api-chat', deviceId: 'api-device', agentId: 'api-agent' },
    };
    expect(normalizeTaskChatTarget(task)).toBe(task);
  });
  it('prefers the delegated session on manager projections', () => {
    const task = {
      ...employeeTask,
      delegatedExecution: { ...employeeTask.delegatedExecution!, sessionId: 'delegate-chat' },
    };
    expect(normalizeTaskChatTarget(task).chatTarget?.sessionId).toBe('delegate-chat');
  });
  it('leaves an incomplete target unresolved', () => {
    expect(normalizeTaskChatTarget({ chatSessionId: 'chat' } as Task).chatTarget).toBeUndefined();
  });
  it.each([0, 50, null])(
    'preserves canonical progress %s when adding a legacy target',
    percentageComplete => {
      const progress = {
        percentageComplete,
        completed: percentageComplete === null ? null : 0,
        total: percentageComplete === null ? null : 5,
        basis: 'original_acceptance_todos',
        reason: percentageComplete === null ? 'original_acceptance_scope_unavailable' : null,
        implementation: { percentageComplete },
        review: { percentageComplete: null },
        deployment: { percentageComplete: null },
      };
      const task = { ...employeeTask, percentageComplete, progress };
      const result = normalizeTaskChatTarget(task);
      expect(result).toMatchObject({ percentageComplete, progress });
      expect((result as typeof task).progress).toBe(progress);
      expect(result.chatTarget?.sessionId).toBe('employee-chat');
    }
  );
});
