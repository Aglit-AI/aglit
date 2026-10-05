import { describe, expect, it } from '@jest/globals';

import { buildPendingApprovalFromToolStart, resolveToolApprovalSignal } from './useToolApproval';

describe('buildPendingApprovalFromToolStart', () => {
  it('hydrates browser pending arguments with metadata website hints', () => {
    const pending = buildPendingApprovalFromToolStart({
      executionId: 'exec-browser-1',
      toolData: {
        toolName: 'p1_browser',
        metadata: {
          currentUrl: 'https://chatgpt.com/c/abc123',
          streamLabel: 'Google Chrome: ChatGPT',
        },
        arguments: {
          action: 'query_dom',
        },
      },
      eventTimestamp: new Date('2026-03-11T12:00:00.000Z'),
      agentId: 'agent-1',
      sessionId: 'session-1',
    });

    expect(pending.tool?.arguments?.action).toBe('query_dom');
    expect(pending.tool?.arguments?.currentUrl).toBe('https://chatgpt.com/c/abc123');
    expect(pending.tool?.arguments?.streamLabel).toBe('Google Chrome: ChatGPT');
  });

  it('does not inject browser-only metadata hints for non-browser tools', () => {
    const pending = buildPendingApprovalFromToolStart({
      executionId: 'exec-system-1',
      toolData: {
        toolName: 'p1_system',
        metadata: {
          currentUrl: 'https://chatgpt.com/c/abc123',
        },
        arguments: {
          action: 'wait',
        },
      },
      eventTimestamp: new Date('2026-03-11T12:00:00.000Z'),
      agentId: 'agent-1',
      sessionId: 'session-1',
    });

    expect(pending.tool?.arguments?.action).toBe('wait');
    expect(pending.tool?.arguments?.currentUrl).toBeUndefined();
  });
});

describe('resolveToolApprovalSignal', () => {
  it.each(['status', 'metadata'])('does not treat a pending waiter as an approval (%s)', field => {
    const signal = resolveToolApprovalSignal({
      id: 'waiter',
      toolName: 'p1_system',
      arguments: {
        action: 'wait',
        tool_execution_id: 'actual-terminal-approval',
      },
      ...(field === 'status' ? { status: 'pending' } : { metadata: { status: 'pending' } }),
      response: { message: 'PENDING_EXECUTION' },
    });

    expect(signal?.isPendingApproval).toBe(false);
    expect(signal?.toolExecutionId).toBe('waiter');
  });

  it.each(['awaiting_approval', 'pending_approval'])(
    'retains explicit execution approval status %s',
    status => {
      expect(
        resolveToolApprovalSignal({ id: 'terminal-approval', status })?.isPendingApproval
      ).toBe(true);
    }
  );

  it.each(['approved', 'rejected', 'not_required'])(
    'keeps resolved approval status %s ahead of stale execution status', approvalStatus => {
      const signal = resolveToolApprovalSignal({
        id: 'terminal-approval',
        approvalStatus,
        status: 'awaiting_approval',
      });
      expect(signal?.hasResolvedApprovalStatus).toBe(true);
      expect(signal?.isPendingApproval).toBe(false);
    }
  );

  it('does not infer pending from requiresApproval alone when no pending status/request is present', () => {
    const signal = resolveToolApprovalSignal({
      id: 'child-1',
      toolName: 'custom_web_spotify',
      requiresApproval: true,
      metadata: {
        requiresApproval: true,
      },
      arguments: {
        action: 'search_playlists',
      },
    });

    expect(signal).not.toBeNull();
    expect(signal?.requiresApproval).toBe(true);
    expect(signal?.isPendingApproval).toBe(false);
  });

  it('does not infer pending from approval request metadata without explicit pending state', () => {
    const signal = resolveToolApprovalSignal({
      id: 'child-2',
      toolName: 'custom_web_chatgpt',
      requiresApproval: true,
      metadata: {
        requiresApproval: true,
        x_aglit_ai_approval_request: 'Approve send message',
      },
      arguments: {
        action: 'send_message',
      },
    });

    expect(signal).not.toBeNull();
    expect(signal?.hasApprovalRequest).toBe(true);
    expect(signal?.isPendingApproval).toBe(false);
  });

  it('marks pending when approvalStatus is explicitly pending', () => {
    const signal = resolveToolApprovalSignal({
      id: 'pending-1',
      toolName: 'p1_file',
      metadata: {
        approvalStatus: 'pending',
      },
      arguments: {
        action: 'view',
        file_path: '/tmp/AGENTS.md',
      },
    });

    expect(signal).not.toBeNull();
    expect(signal?.isPendingApproval).toBe(true);
  });

  it('does not mark execute_tools child calls as pending approval', () => {
    const signal = resolveToolApprovalSignal({
      id: 'child-pending-1',
      toolName: 'custom_web_chatgpt',
      requiresApproval: true,
      metadata: {
        approvalStatus: 'pending',
        requiresApproval: true,
        executeToolsParentExecutionId: 'wrapper-1',
      },
      arguments: {
        action: 'send_message',
      },
    });

    expect(signal).not.toBeNull();
    expect(signal?.requiresApproval).toBe(false);
    expect(signal?.isPendingApproval).toBe(false);
  });

  it('does not mark execute_tools child calls as pending approval when parentExecutionId is used', () => {
    const signal = resolveToolApprovalSignal({
      id: 'child-pending-2',
      toolName: 'custom_web_grok',
      metadata: {
        pendingApproval: true,
        parentExecutionId: 'wrapper-2',
      },
      arguments: {
        action: 'imagine',
      },
    });

    expect(signal).not.toBeNull();
    expect(signal?.isPendingApproval).toBe(false);
  });
});
