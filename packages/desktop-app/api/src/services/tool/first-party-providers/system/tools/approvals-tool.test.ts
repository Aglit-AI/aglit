/// <reference types="jest" />
/** @jest-environment node */

import type { PendingApprovalEntry } from '../../../../agent/paused-tool-service';
import { ApprovalsTool } from './approvals-tool';
import { setSessionAutoApproveTools } from '../../../../chat/chat-orchestrator-service';
import { updateSessionAgentMode } from '../../../../chat/chat-history-service';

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
      rehydratePendingApproval: jest.fn().mockResolvedValue(null),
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
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta?.result?.success).toBe(true);
    expect(result._meta?.result?.approvedCount).toBe(2);
    expect(result._meta?.result?.remainingPendingCount).toBe(0);
    expect(agentManagementService.approvePendingTool).toHaveBeenCalledTimes(2);
    expect(agentManagementService.approvePendingTool.mock.calls[0]?.[1]).toBe('approval-a');
    expect(agentManagementService.approvePendingTool.mock.calls[1]?.[1]).toBe('approval-b');
    expect(setSessionAutoApproveTools).not.toHaveBeenCalled();
    expect(updateSessionAgentMode).not.toHaveBeenCalled();
  });

  it('treats approve with a stale toolExecutionId as already resolved', async () => {
    const sessionId = 'session-approve-stale';
    const toolApprovalService = {
      listPendingApprovalsForSession: jest.fn(() => []),
      rehydratePendingApproval: jest.fn().mockResolvedValue(null),
    } as any;
    const agentManagementService = {
      approvePendingTool: jest.fn(),
    } as any;

    const tool = new ApprovalsTool(agentManagementService, toolApprovalService, undefined);
    const result = await tool.execute(
      {
        action: 'approve',
        sessionId,
        toolExecutionId: 'approval-missing',
      },
      {
        sessionId,
        agentId: 'agent-1',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta?.result?.success).toBe(true);
    expect(result._meta?.result?.alreadyResolved).toBe(true);
    expect(result._meta?.result?.toolExecutionId).toBe('approval-missing');
    expect(agentManagementService.approvePendingTool).not.toHaveBeenCalled();
  });

  it('treats reject with a stale toolExecutionId as already resolved', async () => {
    const sessionId = 'session-reject-stale';
    const toolApprovalService = {
      listPendingApprovalsForSession: jest.fn(() => []),
      rehydratePendingApproval: jest.fn().mockResolvedValue(null),
    } as any;
    const agentManagementService = {
      rejectPendingTool: jest.fn(),
    } as any;

    const tool = new ApprovalsTool(agentManagementService, toolApprovalService, undefined);
    const result = await tool.execute(
      {
        action: 'reject',
        sessionId,
        toolExecutionId: 'approval-missing',
        reason: 'Rejected by user',
      },
      {
        sessionId,
        agentId: 'agent-1',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta?.result?.success).toBe(true);
    expect(result._meta?.result?.alreadyResolved).toBe(true);
    expect(result._meta?.result?.toolExecutionId).toBe('approval-missing');
    expect(agentManagementService.rejectPendingTool).not.toHaveBeenCalled();
  });

  it('blocks approve when the executing agent tries to approve its own pending tool in the same session', async () => {
    const sessionId = 'session-self-approve';
    const approval = makePendingApproval({
      id: 'approval-self',
      toolName: 'p1_terminal',
      sessionId,
      agentId: 'agent-self',
    });
    const toolApprovalService = {
      listPendingApprovalsForSession: jest.fn(() => [approval]),
      rehydratePendingApproval: jest.fn().mockResolvedValue(null),
    } as any;
    const agentManagementService = {
      approvePendingTool: jest.fn(),
    } as any;

    const tool = new ApprovalsTool(agentManagementService, toolApprovalService, undefined);
    const result = await tool.execute(
      {
        action: 'approve',
        sessionId,
        toolExecutionId: approval.id,
      },
      {
        sessionId,
        agentId: 'agent-self',
      } as any
    );

    expect(result.isError).toBe(true);
    expect(agentManagementService.approvePendingTool).not.toHaveBeenCalled();
  });

  it('blocks approve_all when the executing agent targets its own pending tools in the same session', async () => {
    const sessionId = 'session-self-approve-all';
    const approval = makePendingApproval({
      id: 'approval-self-all',
      toolName: 'p1_terminal',
      sessionId,
      agentId: 'agent-self',
    });
    const toolApprovalService = {
      ensureStorageLoaded: jest.fn().mockResolvedValue(undefined),
      listPendingApprovalsForSession: jest.fn(() => [approval]),
      listAllPendingApprovals: jest.fn(() => [approval]),
    } as any;
    const agentManagementService = {
      approvePendingTool: jest.fn(),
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
        agentId: 'agent-self',
      } as any
    );

    expect(result.isError).toBe(true);
    expect(agentManagementService.approvePendingTool).not.toHaveBeenCalled();
    expect(setSessionAutoApproveTools).not.toHaveBeenCalled();
    expect(updateSessionAgentMode).not.toHaveBeenCalled();
  });

  it('approves a pending tool by toolExecutionId even when the operator session is hidden', async () => {
    const sessionId = 'gmail-task-session';
    const approval = makePendingApproval({
      id: 'approval-hidden-target',
      toolName: 'p1_terminal',
      sessionId,
      agentId: 'gmail-agent',
    });
    const toolApprovalService = {
      listPendingApprovalsForSession: jest.fn((targetSessionId: string) =>
        targetSessionId === sessionId ? [approval] : []
      ),
      listAllPendingApprovals: jest.fn(() => [approval]),
      getPendingApproval: jest.fn((id: string) => (id === approval.id ? approval : undefined)),
      rehydratePendingApproval: jest.fn().mockResolvedValue(null),
    } as any;
    const agentManagementService = {
      approvePendingTool: jest.fn().mockResolvedValue(undefined),
    } as any;

    const tool = new ApprovalsTool(agentManagementService, toolApprovalService, undefined);
    const result = await tool.execute(
      {
        action: 'approve',
        toolExecutionId: approval.id,
      },
      {
        sessionId: 'hidden',
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(agentManagementService.approvePendingTool).toHaveBeenCalledWith(
      'gmail-agent',
      approval.id,
      expect.objectContaining({
        sessionId,
      }),
      undefined
    );
  });

  it('approve_all targets the only pending session when the operator session is hidden', async () => {
    const sessionId = 'gmail-task-session-approve-all';
    const approval = makePendingApproval({
      id: 'approval-hidden-approve-all',
      toolName: 'p1_terminal',
      sessionId,
      agentId: 'gmail-agent',
    });
    const toolApprovalService = {
      ensureStorageLoaded: jest.fn().mockResolvedValue(undefined),
      listPendingApprovalsForSession: jest.fn((targetSessionId: string) =>
        targetSessionId === sessionId ? [approval] : []
      ),
      listAllPendingApprovals: jest.fn(() => [approval]),
      getPendingApproval: jest.fn(),
      rehydratePendingApproval: jest.fn().mockResolvedValue(null),
    } as any;
    const agentManagementService = {
      approvePendingTool: jest.fn().mockResolvedValue(undefined),
    } as any;

    const tool = new ApprovalsTool(agentManagementService, toolApprovalService, undefined);
    const result = await tool.execute(
      {
        action: 'approve_all',
        skipTouchId: true,
      },
      {
        sessionId: 'hidden',
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta?.result?.approvedCount).toBe(1);
    expect(agentManagementService.approvePendingTool).toHaveBeenCalledWith(
      'gmail-agent',
      approval.id,
      expect.objectContaining({
        sessionId,
      })
    );
  });

  it('lists the only pending session when the operator session is hidden', async () => {
    const sessionId = 'gmail-task-session-list';
    const approval = makePendingApproval({
      id: 'approval-hidden-list',
      toolName: 'p1_terminal',
      sessionId,
      agentId: 'gmail-agent',
    });
    const toolApprovalService = {
      listPendingApprovalsForSession: jest.fn((targetSessionId: string) =>
        targetSessionId === sessionId ? [approval] : []
      ),
      listAllPendingApprovals: jest.fn(() => [approval]),
      rehydratePendingApprovalsForSession: jest.fn().mockResolvedValue([]),
    } as any;
    const agentManagementService = {} as any;

    const tool = new ApprovalsTool(agentManagementService, toolApprovalService, undefined);
    const result = await tool.execute(
      {
        action: 'list',
      },
      {
        sessionId: 'hidden',
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta?.result?.count).toBe(1);
    expect(result._meta?.result?.pendingApprovals).toEqual([
      expect.objectContaining({
        id: approval.id,
        sessionId,
      }),
    ]);
  });
});
