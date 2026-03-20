import { useCallback } from 'react';

import type { P1ChatInput, SessionPausedAction } from '@aglit-ai/types';

import { executeTool } from '../../../hooks/useToolsAPI';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';

interface AutoApproveHandlerOptions {
  agentId?: string | null;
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
  agentId,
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
        const approveResult = await executeTool({
          toolName: 'p1_approvals',
          args: {
            action: 'approve',
            toolExecutionId: pendingToolApproval.id,
            sessionId: targetSessionId,
          },
          agentId: 'root-agent',
          sessionId: targetSessionId,
          x_aglit_ai_tool_reason: 'UI: Approve visible pending tool',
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
      const normalizedAgentId = agentId ?? pendingToolApproval?.agentId ?? null;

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
      if (!normalizedAgentId) {
        return;
      }

      try {
        const setAgentModeArgs: SetAgentModeInput = {
          action: 'set_agent_mode',
          sessionId: targetSessionId,
          agentId: normalizedAgentId,
          autoApproveTools: enabled,
        };
        const result = await executeTool({
          toolName: 'p1_chat',
          args: setAgentModeArgs,
          agentId: 'root-agent',
          sessionId: targetSessionId,
          x_aglit_ai_tool_reason: 'UI: Update autopilot',
        });
        if (!result.success) {
          throw new Error(result.error || 'Failed to update autopilot');
        }

        autoApproveOverrideRef.current = { value: enabled, timestamp: Date.now() };

        // If autopilot was enabled while a tool was already paused, resolve it immediately.
        if (enabled && pendingToolApproval?.status === 'pending') {
          await approveVisiblePendingTool(targetSessionId);
          const approveResult = await executeTool({
            toolName: 'p1_approvals',
            args: {
              action: 'approve_all',
              sessionId: targetSessionId,
              skipTouchId: true,
            },
            agentId: 'root-agent',
            sessionId: targetSessionId,
            x_aglit_ai_tool_reason: 'UI: Auto-resolve pending approvals after enabling autopilot',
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
      agentId,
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

    try {
      await approveVisiblePendingTool(targetSessionId);
      const result = await executeTool({
        toolName: 'p1_approvals',
        args: {
          action: 'approve_all',
          sessionId: targetSessionId,
          ...(shouldSkipTouchId ? { skipTouchId: true } : {}),
        },
        agentId: 'root-agent',
        sessionId: targetSessionId,
        x_aglit_ai_tool_reason: 'UI: Approve all pending tools',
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
    autoApproveOverrideRef,
    approveVisiblePendingTool,
    fallbackSessionId,
    pendingToolApproval?.sessionId,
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
