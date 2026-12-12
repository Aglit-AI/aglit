import { useCallback, useEffect, useRef } from 'react';

import type { P1ChatInput, SessionConversation, SessionPausedAction } from '@aglit-ai/types';

import { executeTool } from '../../../hooks/useToolsAPI';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import {
  approveAllPendingToolsRequest,
  approvePendingToolRequest,
} from '../../../utils/chatApprovalRequests';

interface AutoApproveHandlerOptions {
  employeeId?: string | null;
  sessionId?: string | null;
  fallbackSessionId?: string | null;
  autoApproveTools: boolean;
  setAutoApproveTools: (value: boolean) => void;
  autoApproveOverrideRef: React.MutableRefObject<{ value: boolean; timestamp: number } | null>;
  pendingToolApproval?: SessionPausedAction | null;
  requireApproval?: (reason: string) => Promise<boolean>;
  onClearPendingApproval?: () => void;
  onApprovalResolved?: (toolExecutionId: string, options?: { sessionId?: string | null }) => void;
}

interface AutoApproveSyncOptions {
  isOpen: boolean;
  initialAutopilotEnabled: boolean;
  autoApproveTools: boolean;
  setAutoApproveTools: (value: boolean) => void;
  autoApproveOverrideRef: React.MutableRefObject<{ value: boolean; timestamp: number } | null>;
  currentSessionId: string | null;
  currentSessionAutoApproveTools?: boolean | null;
  employeeId?: string | null;
  updateLocalSessionContext: (
    sessionId: string,
    patch: Partial<SessionConversation['sessionContext']>
  ) => void;
}

type SetAgentModeInput = Extract<P1ChatInput, { action: 'set_agent_mode' }>;

const isStalePendingApprovalError = (value: unknown): boolean => {
  const normalized =
    typeof value === 'string'
      ? value.trim().toLowerCase()
      : value instanceof Error
        ? value.message.trim().toLowerCase()
        : '';
  if (!normalized) {
    return false;
  }
  return (
    normalized.includes('already resolved') ||
    normalized.includes('not found in pending approvals') ||
    normalized.includes('no pending tool approvals')
  );
};

export const useAutoApproveHandler = ({
  employeeId,
  sessionId,
  fallbackSessionId,
  autoApproveTools,
  setAutoApproveTools,
  autoApproveOverrideRef,
  pendingToolApproval,
  requireApproval,
  onClearPendingApproval,
  onApprovalResolved,
}: AutoApproveHandlerOptions) => {
  const approveVisiblePendingTool = useCallback(
    async (targetSessionId: string | null): Promise<boolean> => {
      if (!pendingToolApproval?.id || !targetSessionId) {
        return false;
      }

      try {
        const approveResult = await approvePendingToolRequest({
          toolExecutionId: pendingToolApproval.id,
          employeeId: pendingToolApproval.employeeId,
          sessionId: targetSessionId,
        });

        if (!approveResult.success || approveResult.isError) {
          if (!isStalePendingApprovalError(approveResult.error)) {
            console.warn(
              '[AutoApprove] Failed to approve visible pending tool:',
              approveResult.error
            );
            return false;
          }
        }

        useSessionStreamingStore.getState().clearPausedAction(targetSessionId);
        onApprovalResolved?.(pendingToolApproval.id, { sessionId: targetSessionId });
        onClearPendingApproval?.();
        return true;
      } catch (error) {
        if (!isStalePendingApprovalError(error)) {
          console.warn('[AutoApprove] Failed to approve visible pending tool:', error);
          return false;
        }
        useSessionStreamingStore.getState().clearPausedAction(targetSessionId);
        onApprovalResolved?.(pendingToolApproval.id, { sessionId: targetSessionId });
        onClearPendingApproval?.();
        return true;
      }
    },
    [onApprovalResolved, onClearPendingApproval, pendingToolApproval]
  );

  const handleAutoApproveChange = useCallback(
    async (enabled: boolean) => {
      // Prefer pendingToolApproval.sessionId as that's where the approval was registered
      const targetSessionId =
        pendingToolApproval?.sessionId ?? sessionId ?? fallbackSessionId ?? null;
      const previous = autoApproveTools;
      const normalizedEmployeeId = pendingToolApproval?.employeeId ?? employeeId ?? null;

      if (enabled && requireApproval) {
        const allowed = await requireApproval('Enable autopilot');
        if (!allowed) {
          return;
        }
      }

      setAutoApproveTools(enabled);
      autoApproveOverrideRef.current = { value: enabled, timestamp: Date.now() };

      if (!targetSessionId) {
        // No session yet, just update local state (will be synced when session starts)
        return;
      }
      if (!normalizedEmployeeId) {
        return;
      }

      try {
        const setAgentModeArgs: SetAgentModeInput = {
          action: 'set_agent_mode',
          session_id: targetSessionId,
          employee_id: normalizedEmployeeId,
          auto_approve_tools: enabled,
        };
        const result = await executeTool({
          toolName: 'p1_chat',
          args: setAgentModeArgs,
          employeeId: 'root-agent',
          sessionId: targetSessionId,
          x_aglit_ai_tool_reason: 'Update autopilot from Console',
        });
        if (!result.success) {
          throw new Error(result.error || 'Failed to update autopilot');
        }

        autoApproveOverrideRef.current = { value: enabled, timestamp: Date.now() };

        // If autopilot was enabled while a tool was already paused, resolve it immediately.
        if (enabled && pendingToolApproval?.status === 'pending' && !pendingToolApproval.executionDisconnected) {
          await approveVisiblePendingTool(targetSessionId);
          const approveResult = await approveAllPendingToolsRequest({
            sessionId: targetSessionId,
            employeeId: normalizedEmployeeId,
            skipTouchId: true,
          });

          if (approveResult.success) {
            useSessionStreamingStore.getState().clearPausedAction(targetSessionId);
            onClearPendingApproval?.();
          } else {
            console.warn(
              '[AutoApprove] Failed to auto-resolve pending approvals after enabling autopilot:',
              approveResult.error
            );
          }
        }
      } catch (error) {
        console.error('[AutoApprove] Failed to update autopilot:', error);
        setAutoApproveTools(previous);
        autoApproveOverrideRef.current = { value: previous, timestamp: Date.now() };
      }
    },
    [
      employeeId,
      autoApproveOverrideRef,
      approveVisiblePendingTool,
      autoApproveTools,
      fallbackSessionId,
      onClearPendingApproval,
      pendingToolApproval,
      pendingToolApproval?.sessionId,
      pendingToolApproval?.status,
      requireApproval,
      sessionId,
      setAutoApproveTools,
    ]
  );

  const handleApproveAllTools = useCallback(async () => {
    if (pendingToolApproval?.executionDisconnected) return;
    // Prefer pendingToolApproval.sessionId as that's where the approval was registered
    const targetSessionId =
      pendingToolApproval?.sessionId ?? sessionId ?? fallbackSessionId ?? null;
    let shouldSkipTouchId = false;

    if (requireApproval) {
      const allowed = await requireApproval('Approve all pending tools');
      if (!allowed) {
        return;
      }
      shouldSkipTouchId = true;
    }

    if (!targetSessionId) {
      return;
    }
    const approvalEmployeeId = pendingToolApproval?.employeeId ?? employeeId;
    if (!approvalEmployeeId) {
      return;
    }

    try {
      // Persist the session mode before releasing a paused tool. Resuming it can
      // immediately produce another approval, even before approve_all returns.
      const setAgentModeArgs: SetAgentModeInput = {
        action: 'set_agent_mode',
        session_id: targetSessionId,
        employee_id: approvalEmployeeId,
        auto_approve_tools: true,
      };
      const modeResult = await executeTool({
        toolName: 'p1_chat',
        args: setAgentModeArgs,
        employeeId: 'root-agent',
        sessionId: targetSessionId,
        x_aglit_ai_tool_reason: 'Enable autopilot for approve all from Console',
      });
      if (!modeResult.success || modeResult.isError) {
        throw new Error(modeResult.error || 'Failed to enable autopilot');
      }
      autoApproveOverrideRef.current = { value: true, timestamp: Date.now() };
      setAutoApproveTools(true);

      await approveVisiblePendingTool(targetSessionId);
      const result = await approveAllPendingToolsRequest({
        sessionId: targetSessionId,
        employeeId: approvalEmployeeId,
        ...(shouldSkipTouchId ? { skipTouchId: true } : {}),
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to approve all tools');
      }

      useSessionStreamingStore.getState().clearPausedAction(targetSessionId);
      setAutoApproveTools(true);
      autoApproveOverrideRef.current = { value: true, timestamp: Date.now() };
      onClearPendingApproval?.();
    } catch (error) {
      console.error('[AutoApprove] Failed to approve all tools:', error);
    }
  }, [
    employeeId,
    autoApproveOverrideRef,
    approveVisiblePendingTool,
    fallbackSessionId,
    pendingToolApproval,
    onClearPendingApproval,
    requireApproval,
    sessionId,
    setAutoApproveTools,
  ]);

  return {
    handleAutoApproveChange,
    handleApproveAllTools,
  };
};

export const useAutoApproveSync = ({
  isOpen,
  initialAutopilotEnabled,
  autoApproveTools,
  setAutoApproveTools,
  autoApproveOverrideRef,
  currentSessionId,
  currentSessionAutoApproveTools,
  employeeId,
  updateLocalSessionContext,
}: AutoApproveSyncOptions) => {
  const initialAutopilotAppliedRef = useRef(false);
  const autoApproveSyncRef = useRef<{ sessionId: string; value: boolean } | null>(null);
  const previousSessionIdRef = useRef<string | null>(null);
  const getPersistedAutopilotValue = useCallback(
    () => currentSessionAutoApproveTools === true,
    [currentSessionAutoApproveTools]
  );

  useEffect(() => {
    if (!isOpen) {
      initialAutopilotAppliedRef.current = false;
      return;
    }
    if (typeof currentSessionAutoApproveTools === 'boolean') {
      const override = autoApproveOverrideRef.current;
      if (override && Date.now() - override.timestamp < 10_000) {
        return;
      }
      initialAutopilotAppliedRef.current = true;
      autoApproveOverrideRef.current = null;
      autoApproveSyncRef.current = null;
      if (autoApproveTools !== currentSessionAutoApproveTools) {
        setAutoApproveTools(currentSessionAutoApproveTools);
      }
      return;
    }
    if (initialAutopilotEnabled !== true || initialAutopilotAppliedRef.current) {
      return;
    }
    autoApproveOverrideRef.current = { value: true, timestamp: Date.now() };
    autoApproveSyncRef.current = null;
    setAutoApproveTools(true);
    initialAutopilotAppliedRef.current = true;
  }, [
    autoApproveOverrideRef,
    autoApproveSyncRef,
    autoApproveTools,
    currentSessionAutoApproveTools,
    initialAutopilotEnabled,
    isOpen,
    setAutoApproveTools,
  ]);

  useEffect(() => {
    const activeSessionId = currentSessionId;
    const previousSessionId = previousSessionIdRef.current;
    const isSessionChange = previousSessionId !== activeSessionId;
    const override = autoApproveOverrideRef.current;
    const persistedAutopilotValue = getPersistedAutopilotValue();

    if (isSessionChange) {
      autoApproveOverrideRef.current = null;
      autoApproveSyncRef.current = null;
      if (autoApproveTools !== persistedAutopilotValue) {
        setAutoApproveTools(persistedAutopilotValue);
      }
    } else if (override && Date.now() - override.timestamp < 10_000) {
      if (autoApproveTools !== override.value) {
        setAutoApproveTools(override.value);
      }
    } else {
      autoApproveOverrideRef.current = null;
      if (autoApproveTools !== persistedAutopilotValue) {
        setAutoApproveTools(persistedAutopilotValue);
      }
    }

    previousSessionIdRef.current = activeSessionId;
  }, [
    autoApproveOverrideRef,
    autoApproveTools,
    currentSessionId,
    getPersistedAutopilotValue,
    setAutoApproveTools,
  ]);

  useEffect(() => {
    const activeSessionId = currentSessionId;
    const override = autoApproveOverrideRef.current;
    if (!activeSessionId || !override || !employeeId) {
      return;
    }
    if (currentSessionAutoApproveTools === override.value) {
      return;
    }
    const lastSync = autoApproveSyncRef.current;
    if (lastSync && lastSync.sessionId === activeSessionId && lastSync.value === override.value) {
      return;
    }
    autoApproveSyncRef.current = { sessionId: activeSessionId, value: override.value };
    updateLocalSessionContext(activeSessionId, { autoApproveTools: override.value });
    const setAgentModeArgs: SetAgentModeInput = {
      action: 'set_agent_mode',
      session_id: activeSessionId,
      employee_id: employeeId,
      auto_approve_tools: override.value,
    };
    void executeTool({
      toolName: 'p1_chat',
      args: setAgentModeArgs,
      employeeId: 'root-agent',
      sessionId: activeSessionId,
      x_aglit_ai_tool_reason: 'Sync autopilot after session init from Console',
    }).then(result => {
      if (!result.success) {
        console.warn('[ChatDialog] Failed to sync autopilot after session init:', result.error);
      }
    });
  }, [
    employeeId,
    autoApproveOverrideRef,
    autoApproveTools,
    currentSessionAutoApproveTools,
    currentSessionId,
    updateLocalSessionContext,
  ]);
};
