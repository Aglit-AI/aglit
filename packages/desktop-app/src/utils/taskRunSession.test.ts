/// <reference types="jest" />

import {
  getTaskRunAgentIdFromRunResponse,
  getTaskRunSessionId,
  getTaskRunSessionIdFromRunResponse,
} from './taskRunSession';

describe('taskRunSession', () => {
  it('prefers explicit sessionId from a run response', () => {
    expect(
      getTaskRunSessionIdFromRunResponse({
        success: true,
        taskId: 'anthropic-sample-benchmark-on-demand',
        runId: 'run-123',
        sessionId: 'task-anthropic-sample-benchmark-on-demand-run-123',
      })
    ).toBe('task-anthropic-sample-benchmark-on-demand-run-123');
  });

  it('extracts the workflow sessionId from recorded run context', () => {
    expect(
      getTaskRunSessionId({
        id: 'run-123',
        actionSnapshot: {
          workflowContext: {
            sessionId: 'task-anthropic-latest-reddit-feedback-on-demand-run-123',
          },
        },
      })
    ).toBe('task-anthropic-latest-reddit-feedback-on-demand-run-123');
  });

  it('falls back to node metadata when the workflow sessionId is absent', () => {
    expect(
      getTaskRunSessionIdFromRunResponse({
        success: true,
        run: {
          id: 'run-123',
          actionSnapshot: {
            workflowContext: {
              nodes: {
                'node-chat-1': {
                  metadata: {
                    chatSessionId: 'task-anthropic-create-rl-environment-on-demand-run-123',
                  },
                },
              },
            },
          },
        },
      })
    ).toBe('task-anthropic-create-rl-environment-on-demand-run-123');
  });

  it('extracts the task run agent from explicit response and node metadata', () => {
    expect(
      getTaskRunAgentIdFromRunResponse({
        success: true,
        agentId: 'anthropic-lucas-agent',
      })
    ).toBe('anthropic-lucas-agent');

    expect(
      getTaskRunAgentIdFromRunResponse({
        success: true,
        run: {
          actionSnapshot: {
            workflowContext: {
              nodes: {
                'node-chat-1': {
                  metadata: {
                    chatAgentId: 'netflix-lucas-agent',
                  },
                },
              },
            },
          },
        },
      })
    ).toBe('netflix-lucas-agent');
  });
});
