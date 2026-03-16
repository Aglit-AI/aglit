/// <reference types="jest" />
/** @jest-environment node */

import type { PendingApprovalEntry } from '../../../../agent/paused-tool-service';
import { ApprovalsTool } from './approvals-tool';

jest.mock('../../../../chat/chat-orchestrator-service', () => ({
  setSessionAutoApproveTools: jest.fn(),
}));

jest.mock('../../../../chat/chat-history-service', () => ({
  updateSessionAgentMode: jest.fn().mockResolvedValue(undefined),
}));

const makePendingApproval = (params: {
  id: string;
  toolName: string;
  sessionId: string;
  agentId?: string;
}): PendingApprovalEntry => ({
  id: params.id,
  agentId: params.agentId ?? 'agent-1',
  toolName: params.toolName,
  presentation: {
    resolvedToolId: params.toolName,
    displayName: params.toolName,
    actionLabel: null,
    appIcon: null,
    appId: null,
  },
  arguments: { action: 'view' },
  sessionId: params.sessionId,
  requestedAt: new Date().toISOString(),
  status: 'pending',
});

describe('ApprovalsTool', () => {
  it('approve_all drains pending approvals created during the same approval cascade', async () => {
    const sessionId = 'session-approve-all-drain';
    const pendingById = new Map<string, PendingApprovalEntry>([
      ['approval-a', makePendingApproval({ id: 'approval-a', toolName: 'p1_system', sessionId })],
    ]);

    const toolApprovalService = {
      ensureStorageLoaded: jest.fn().mockResolvedValue(undefined),
      listPendingApprovalsForSession: jest.fn((_sessionId: string) =>
        Array.from(pendingById.values()).filter(entry => entry.sessionId === _sessionId)
      ),
      listAllPendingApprovals: jest.fn(() => Array.from(pendingById.values())),
    } as any;

    const agentManagementService = {
      approvePendingTool: jest.fn(async (_agentId: string, approvalId: string) => {
        pendingById.delete(approvalId);
        if (approvalId === 'approval-a') {
          pendingById.set(
            'approval-b',
            makePendingApproval({ id: 'approval-b', toolName: 'p1_file', sessionId })
          );
        }
      }),
    } as any;

    const tool = new ApprovalsTool(agentManagementService, toolApprovalService, undefined);
    const result = await tool.execute(
      {
        action: 'approve_all',
        sessionId,
        skipTouchId: true,
      },
      {
        sessionId,
        agentId: 'agent-1',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta?.result?.success).toBe(true);
    expect(result._meta?.result?.approvedCount).toBe(2);
    expect(result._meta?.result?.remainingPendingCount).toBe(0);
    expect(agentManagementService.approvePendingTool).toHaveBeenCalledTimes(2);
    expect(agentManagementService.approvePendingTool.mock.calls[0]?.[1]).toBe('approval-a');
    expect(agentManagementService.approvePendingTool.mock.calls[1]?.[1]).toBe('approval-b');
  });
});
