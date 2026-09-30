import type { Task } from '@aglit-ai/types';
import { resolveTaskChatTarget, withResolvedTaskChatTarget } from './task-chat-target';

const task = (overrides: Partial<Task> = {}): Task =>
  ({
    id: 'task-1',
    name: 'Delegated work',
    status: 'active',
    trigger: [],
    sequence: { tool: { id: 'tool-1', type: 'call-tool', label: 'Run', config: {} } },
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  }) as Task;

const delegation = (overrides: Partial<NonNullable<Task['delegatedExecution']>> = {}) =>
  ({
    role: 'employee',
    managerEmployeeId: 'manager',
    managerDeviceId: 'manager-device',
    managerAgentId: 'manager-agent',
    employeeId: 'employee',
    employeeDeviceId: 'employee-device',
    employeeAgentId: 'employee-agent',
    taskId: 'task-1',
    originSessionId: 'manager-chat',
    ...overrides,
  }) as NonNullable<Task['delegatedExecution']>;

describe('resolveTaskChatTarget', () => {
  it('resolves the employee copy even when delegation has no run session', () => {
    expect(
      resolveTaskChatTarget(
        task({
          chatSessionId: 'employee-chat',
          workspaceId: 'workspace',
          delegatedExecution: delegation(),
        }),
        'employee-device',
        'employee-agent'
      )
    ).toEqual({
      sessionId: 'employee-chat',
      deviceId: 'employee-device',
      agentId: 'employee-agent',
      workspaceId: 'workspace',
    });
  });

  it('prefers the exact delegated run session when present', () => {
    expect(
      resolveTaskChatTarget(
        task({
          chatSessionId: 'older-task-chat',
          delegatedExecution: delegation({ role: 'manager', sessionId: 'current-employee-run' }),
        }),
        'manager-device',
        'manager-agent'
      )
    ).toEqual({
      sessionId: 'current-employee-run',
      deviceId: 'employee-device',
      agentId: 'employee-agent',
    });
  });

  it('uses local routing for an ordinary task', () => {
    expect(
      resolveTaskChatTarget(task({ chatSessionId: 'local-chat' }), 'local-device', 'local-agent')
    ).toEqual({
      sessionId: 'local-chat',
      deviceId: 'local-device',
      agentId: 'local-agent',
    });
  });

  it('does not produce a target before a chat exists', () => {
    expect(resolveTaskChatTarget(task(), 'local-device', 'local-agent')).toBeUndefined();
  });

  it('replaces a stored routing hint in the task API projection', () => {
    const persisted = task({
      chatSessionId: 'real-chat',
      chatTarget: {
        sessionId: 'stale-chat',
        deviceId: 'wrong-device',
        agentId: 'wrong-agent',
      },
    });
    const projected = withResolvedTaskChatTarget(persisted, 'local-device', 'local-agent');
    expect(projected.chatTarget).toEqual({
      sessionId: 'real-chat',
      deviceId: 'local-device',
      agentId: 'local-agent',
    });
    expect(persisted.chatTarget?.sessionId).toBe('stale-chat');
  });
});
