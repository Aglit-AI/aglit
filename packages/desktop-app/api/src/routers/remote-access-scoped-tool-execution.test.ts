import {
  getRequestedScopedToolExecutionAgentId,
  getEffectiveScopedToolExecutionAgentId,
  shouldHonorRootAgentForScopedToolExecution,
} from './remote-access-scoped-tool-execution';

describe('remote-access-scoped-tool-execution', () => {
  test('does not force root-agent for workspace-scoped p1_task runs', () => {
    const body = {
      params: {
        name: 'p1_task',
        arguments: {
          action: 'run',
          taskId: 'xai-sample-benchmark-on-demand',
        },
        context: {
          agentId: 'root-agent',
        },
      },
    };

    expect(shouldHonorRootAgentForScopedToolExecution(body)).toBe(false);
    expect(getEffectiveScopedToolExecutionAgentId('xai-lucas-agent', body)).toBe('xai-lucas-agent');
  });

  test('keeps workspace-scoped p1_chat UI actions on the route agent', () => {
    const body = {
      params: {
        name: 'p1_chat',
        arguments: {
          action: 'get',
          sessionId: 'task-session-123',
          agentId: 'xai-lucas-agent',
        },
        context: {
          agentId: 'root-agent',
        },
      },
    };

    expect(shouldHonorRootAgentForScopedToolExecution(body)).toBe(false);
    expect(getEffectiveScopedToolExecutionAgentId('xai-lucas-agent', body)).toBe('xai-lucas-agent');
  });

  test('does not override non-root tools to root-agent', () => {
    const body = {
      params: {
        name: 'p1_browser',
        arguments: {
          action: 'view',
        },
        context: {
          agentId: 'root-agent',
        },
      },
    };

    expect(shouldHonorRootAgentForScopedToolExecution(body)).toBe(false);
    expect(getEffectiveScopedToolExecutionAgentId('xai-lucas-agent', body)).toBe('xai-lucas-agent');
  });

  test('ignores invalid execution agent IDs in any tool argument context', () => {
    const body = {
      params: {
        name: 'p1_task',
        arguments: {
          executionContext: {
            agentId: 'vm-device:bad-agent',
          },
        },
      },
    };

    expect(getRequestedScopedToolExecutionAgentId(body)).toBeNull();
    expect(getEffectiveScopedToolExecutionAgentId('xai-lucas-agent', body)).toBe('xai-lucas-agent');
  });
});
