import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const approvePendingTool = jest.fn<() => Promise<unknown>>();

jest.mock('../api/runtime-api', () => ({
  runtimeAPI: {
    getContext: () => 'remote',
    approvePendingTool,
  },
}));

jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({ enabled: true }),
}));

jest.mock('../hooks/useToolsAPI', () => ({
  executeTool: jest.fn(),
}));

import { approvePendingToolRequest } from './chatApprovalRequests';

describe('approvePendingToolRequest', () => {
  beforeEach(() => {
    approvePendingTool.mockReset();
  });

  it('preserves the authoritative remote approval result', async () => {
    approvePendingTool.mockResolvedValue({
      success: true,
      result: {
        action: 'approve',
        success: true,
        alreadyResolved: true,
        providerActive: false,
        toolExecutionId: 'approval-1',
      },
    });

    await expect(
      approvePendingToolRequest({
        toolExecutionId: 'approval-1',
        agentId: 'agent-1',
        sessionId: 'session-1',
      })
    ).resolves.toEqual({
      success: true,
      result: {
        action: 'approve',
        success: true,
        alreadyResolved: true,
        providerActive: false,
        toolExecutionId: 'approval-1',
      },
    });

    expect(approvePendingTool).toHaveBeenCalledWith('approval-1', {
      agentId: 'agent-1',
      sessionId: 'session-1',
      manualActionId: undefined,
      reason: undefined,
    });
  });

  it('returns an idempotent retry response after a lost first response', async () => {
    approvePendingTool.mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce({
      success: true,
      result: {
        action: 'approve',
        success: true,
        alreadyResolved: true,
        providerActive: false,
      },
    });

    const result = await approvePendingToolRequest({ toolExecutionId: 'approval-2' });

    expect(approvePendingTool).toHaveBeenCalledTimes(2);
    expect(result.result?.alreadyResolved).toBe(true);
    expect(result.result?.providerActive).toBe(false);
  });
});
