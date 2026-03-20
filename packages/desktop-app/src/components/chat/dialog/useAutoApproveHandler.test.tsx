/// <reference types="jest" />
/**
 * useAutoApproveHandler.test.tsx
 *
 * Unit tests for the auto-approve handler hook.
 */
import { useAutoApproveHandler } from './useAutoApproveHandler';

const executeToolMock = jest.fn();
const clearPausedActionMock = jest.fn();

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useCallback: (fn: unknown) => fn,
}));

jest.mock('../../../hooks/useToolsAPI', () => ({
  executeTool: (...args: unknown[]) => executeToolMock(...args),
}));

jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: {
    getState: () => ({
      clearPausedAction: (...args: unknown[]) => clearPausedActionMock(...args),
    }),
  },
}));

describe('useAutoApproveHandler', () => {
  beforeEach(() => {
    executeToolMock.mockReset();
    clearPausedActionMock.mockReset();
  });

  it('requires approval and calls approve_all', async () => {
    const requireApproval = jest.fn().mockResolvedValue(true);
    executeToolMock.mockResolvedValue({ success: true });
    const setAutoApproveTools = jest.fn();
    const autoApproveOverrideRef = {
      current: null as { value: boolean; timestamp: number } | null,
    };

    const { handleApproveAllTools } = useAutoApproveHandler({
      agentId: 'agent-1',
      sessionId: 'session-1',
      fallbackSessionId: null,
      autoApproveTools: false,
      setAutoApproveTools,
      autoApproveOverrideRef,
      pendingToolApproval: null,
      requireApproval,
    });

    await handleApproveAllTools();

    expect(requireApproval).toHaveBeenCalledWith('Approve all pending tools');
    expect(executeToolMock).toHaveBeenCalledWith({
      toolName: 'p1_approvals',
      args: {
        action: 'approve_all',
        sessionId: 'session-1',
        skipTouchId: true,
      },
      agentId: 'root-agent',
      sessionId: 'session-1',
      x_aglit_ai_tool_reason: 'UI: Approve all pending tools',
    });
    expect(clearPausedActionMock).toHaveBeenCalledWith('session-1');
    expect(setAutoApproveTools).toHaveBeenCalledWith(true);
    expect(autoApproveOverrideRef.current).not.toBeNull();
    expect(autoApproveOverrideRef.current?.value).toBe(true);
  });

  it('records resolved approval when approving visible pending tool before approve_all', async () => {
    const requireApproval = jest.fn().mockResolvedValue(true);
    executeToolMock
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true });
    const setAutoApproveTools = jest.fn();
    const onApprovalResolved = jest.fn();
    const autoApproveOverrideRef = {
      current: null as { value: boolean; timestamp: number } | null,
    };

    const { handleApproveAllTools } = useAutoApproveHandler({
      agentId: 'agent-1',
      sessionId: 'session-1',
      fallbackSessionId: null,
      autoApproveTools: false,
      setAutoApproveTools,
      autoApproveOverrideRef,
      pendingToolApproval: {
        id: 'wrapper-approval-id',
        type: 'tool',
        status: 'pending',
        createdAt: new Date(),
        agentId: 'agent-1',
        sessionId: 'session-1',
        tool: {
          name: 'p1_system',
          arguments: { action: 'execute_tools' },
          metadata: {},
          presentation: {
            displayName: 'Execute Tools',
            resolvedToolId: 'p1_system_execute_tools',
            actionLabel: 'Execute Tools',
          },
        },
      },
      requireApproval,
      onApprovalResolved,
    });

    await handleApproveAllTools();

    expect(onApprovalResolved).toHaveBeenCalledWith('wrapper-approval-id', {
      sessionId: 'session-1',
    });
  });

  it('treats stale pending approval errors as resolved', async () => {
    const requireApproval = jest.fn().mockResolvedValue(true);
    executeToolMock
      .mockResolvedValueOnce({
        success: false,
        error: 'Tool execution ID "wrapper-approval-id" not found in pending approvals.',
      })
      .mockResolvedValueOnce({ success: true });
    const setAutoApproveTools = jest.fn();
    const onApprovalResolved = jest.fn();
    const autoApproveOverrideRef = {
      current: null as { value: boolean; timestamp: number } | null,
    };

    const { handleApproveAllTools } = useAutoApproveHandler({
      agentId: 'agent-1',
      sessionId: 'session-1',
      fallbackSessionId: null,
      autoApproveTools: false,
      setAutoApproveTools,
      autoApproveOverrideRef,
      pendingToolApproval: {
        id: 'wrapper-approval-id',
        type: 'tool',
        status: 'pending',
        createdAt: new Date(),
        agentId: 'agent-1',
        sessionId: 'session-1',
        tool: {
          name: 'p1_system',
          arguments: { action: 'execute_tools' },
          metadata: {},
          presentation: {
            displayName: 'Execute Tools',
            resolvedToolId: 'p1_system_execute_tools',
            actionLabel: 'Execute Tools',
          },
        },
      },
      requireApproval,
      onApprovalResolved,
    });

    await handleApproveAllTools();

    expect(onApprovalResolved).toHaveBeenCalledWith('wrapper-approval-id', {
      sessionId: 'session-1',
    });
    expect(clearPausedActionMock).toHaveBeenCalledWith('session-1');
    expect(executeToolMock).toHaveBeenCalledTimes(2);
  });
});
