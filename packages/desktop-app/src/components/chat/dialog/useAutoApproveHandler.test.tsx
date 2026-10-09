/// <reference types="jest" />
/**
 * useAutoApproveHandler.test.tsx
 *
 * Unit tests for the auto-approve handler hook.
 */
import { useAutoApproveHandler } from './useAutoApproveHandler';

const executeToolMock = jest.fn();
const clearPausedActionMock = jest.fn();
const mockRemoteApprove = jest.fn();
const mockRemoteApproveAll = jest.fn();
let mockRemoteEnabled = false;

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useCallback: (fn: unknown) => fn,
}));

jest.mock('../../../hooks/useToolsAPI', () => ({
  executeTool: (...args: unknown[]) => executeToolMock(...args),
}));

jest.mock('../../../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({ enabled: mockRemoteEnabled }),
}));

jest.mock('../../../api/runtime-api', () => ({
  runtimeAPI: {
    getContext: () => (mockRemoteEnabled ? 'remote' : 'desktop'),
    approvePendingTool: (...args: unknown[]) => mockRemoteApprove(...args),
    approveAllPendingTools: (...args: unknown[]) => mockRemoteApproveAll(...args),
  },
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
    mockRemoteApprove.mockReset();
    mockRemoteApproveAll.mockReset();
    mockRemoteEnabled = false;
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
    expect(executeToolMock.mock.calls[0][0]).toMatchObject({
      toolName: 'p1_chat',
      args: {
        action: 'set_agent_mode',
        session_id: 'session-1',
        agent_id: 'agent-1',
        auto_approve_tools: true,
      },
    });
    expect(executeToolMock).toHaveBeenCalledWith({
      toolName: 'p1_approvals',
      args: {
        action: 'approve_all',
        sessionId: 'session-1',
        skipTouchId: true,
      },
      agentId: 'root-agent',
      x_aglit_ai_tool_reason: 'UI: Approve all pending tools',
    });
    expect(clearPausedActionMock).toHaveBeenCalledWith('session-1');
    expect(setAutoApproveTools).toHaveBeenCalledWith(true);
    expect(autoApproveOverrideRef.current).not.toBeNull();
    expect(autoApproveOverrideRef.current?.value).toBe(true);
  });

  it('records resolved approval when approving visible pending tool before approve_all', async () => {
    const requireApproval = jest.fn().mockResolvedValue(true);
    executeToolMock.mockResolvedValue({ success: true });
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
      .mockResolvedValueOnce({ success: true })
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
    expect(executeToolMock).toHaveBeenCalledTimes(3);
  });

  it('uses the pending chat owner after another employee is selected', async () => {
    mockRemoteEnabled = true;
    executeToolMock.mockResolvedValue({ success: true });
    mockRemoteApprove.mockResolvedValue({ success: true });
    mockRemoteApproveAll.mockResolvedValue({ success: true });
    const setAutoApproveTools = jest.fn();
    const { handleApproveAllTools } = useAutoApproveHandler({
      agentId: 'agent-selected',
      sessionId: 'session-owner',
      autoApproveTools: false,
      setAutoApproveTools,
      autoApproveOverrideRef: { current: null },
      pendingToolApproval: {
        id: 'approval-owner',
        type: 'tool',
        status: 'pending',
        createdAt: new Date(),
        agentId: 'agent-owner',
        sessionId: 'session-owner',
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
    });

    await handleApproveAllTools();

    expect(executeToolMock.mock.calls[0][0].args).toMatchObject({
      agent_id: 'agent-owner',
      session_id: 'session-owner',
      auto_approve_tools: true,
    });
    expect(mockRemoteApprove).toHaveBeenCalledWith('approval-owner', {
      agentId: 'agent-owner',
      sessionId: 'session-owner',
      manualActionId: undefined,
      reason: undefined,
    });
    expect(mockRemoteApproveAll).toHaveBeenCalledWith('session-owner', {
      agentId: 'agent-owner',
      reason: undefined,
      skipTouchId: undefined,
    });
    expect(setAutoApproveTools).toHaveBeenCalledWith(true);
  });
  it('keeps the approval pending when saving the session mode fails', async () => {
    executeToolMock.mockResolvedValue({ success: false, error: 'Mode save failed' });
    const onClearPendingApproval = jest.fn();
    const setAutoApproveTools = jest.fn();
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { handleApproveAllTools } = useAutoApproveHandler({
      agentId: 'agent-1',
      sessionId: 'session-1',
      autoApproveTools: false,
      setAutoApproveTools,
      autoApproveOverrideRef: { current: null },
      onClearPendingApproval,
    });
    await handleApproveAllTools();
    expect(executeToolMock).toHaveBeenCalledTimes(1);
    expect(onClearPendingApproval).not.toHaveBeenCalled();
    expect(clearPausedActionMock).not.toHaveBeenCalled();
    expect(setAutoApproveTools).not.toHaveBeenCalled();
    errorLog.mockRestore();
  });
});
