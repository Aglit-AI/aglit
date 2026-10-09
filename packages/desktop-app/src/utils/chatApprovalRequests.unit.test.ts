import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const approvePendingTool = jest.fn<() => Promise<unknown>>();
const approveAllPendingTools = jest.fn<() => Promise<{ success: boolean }>>();
const rejectPendingTool = jest.fn<() => Promise<unknown>>();

jest.mock('../api/runtime-api', () => ({
  runtimeAPI: {
    getContext: () => 'remote',
    approvePendingTool,
    rejectPendingTool,
    approveAllPendingTools,
  },
}));

jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({ enabled: true }),
}));

jest.mock('../hooks/useToolsAPI', () => ({
  executeTool: jest.fn(),
}));

import {
  approveAllPendingToolsRequest,
  approvePendingToolRequest,
  rejectPendingToolRequest,
} from './chatApprovalRequests';

describe('approvePendingToolRequest', () => {
  beforeEach(() => {
    approvePendingTool.mockReset();
    rejectPendingTool.mockReset();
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

  it('forwards the owner rather than the selected employee for rejection', async () => {
    const ownerScope = {
      deviceId: 'owner-device',
      agentId: 'agent-owner',
    };
    rejectPendingTool.mockResolvedValue({ success: true });

    await expect(
      rejectPendingToolRequest({
        toolExecutionId: 'approval-owner',
        agentId: 'agent-owner',
        sessionId: 'session-owner',
        reason: 'Declined',
        ownerScope,
      })
    ).resolves.toEqual({ success: true });

    expect(rejectPendingTool).toHaveBeenCalledWith('approval-owner', {
      agentId: 'agent-owner',
      sessionId: 'session-owner',
      reason: 'Declined',
      ownerScope,
    });
  });
});

describe('approveAllPendingToolsRequest', () => {
  beforeEach(() => approveAllPendingTools.mockReset());
  it('preserves a failed remote batch instead of reporting success', async () => {
    approveAllPendingTools.mockResolvedValue({ success: false });
    await expect(
      approveAllPendingToolsRequest({ sessionId: 'session-1', agentId: 'agent-1' })
    ).resolves.toEqual({ success: false });
  });
  it('retries a lost response with the same session and owner', async () => {
    approveAllPendingTools
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce({ success: true });
    await expect(
      approveAllPendingToolsRequest({ sessionId: 'session-1', agentId: 'agent-1' })
    ).resolves.toEqual({ success: true });
    expect(approveAllPendingTools).toHaveBeenCalledTimes(2);
    expect(approveAllPendingTools.mock.calls[0]).toEqual(approveAllPendingTools.mock.calls[1]);
  });
});
