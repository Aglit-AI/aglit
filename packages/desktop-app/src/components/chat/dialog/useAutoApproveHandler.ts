import { useCallback } from 'react';

import type { SessionPausedAction } from '@aglit-ai/types';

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
}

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
}: AutoApproveHandlerOptions) => {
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
        const result = await executeTool({
          toolName: 'p1_chat',
          args: {
            action: 'set_agent_mode',
            sessionId: targetSessionId,
            agentId: normalizedAgentId,
            autoApproveTools: enabled,
          },
          agentId: normalizedAgentId,
          sessionId: targetSessionId,
          x_aglit_ai_tool_reason: 'UI: Update autopilot',
        });
        if (!result.success) {
          throw new Error(result.error || 'Failed to update autopilot');
        }

        autoApproveOverrideRef.current = { value: enabled, timestamp: Date.now() };

        // If autopilot was enabled while a tool was already paused, resolve it immediately.
        if (enabled && pendingToolApproval?.status === 'pending') {
          const approveResult = await executeTool({
            toolName: 'p1_approvals',
            args: {
              action: 'approve_all',
              sessionId: targetSessionId,
              skipTouchId: true,
            },
            agentId: normalizedAgentId,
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
    const normalizedAgentId = agentId ?? pendingToolApproval?.agentId ?? null;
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
      const result = await executeTool({
        toolName: 'p1_approvals',
        args: {
          action: 'approve_all',
          sessionId: targetSessionId,
          ...(shouldSkipTouchId ? { skipTouchId: true } : {}),
        },
        agentId: normalizedAgentId ?? undefined,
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
    agentId,
    autoApproveOverrideRef,
    fallbackSessionId,
    pendingToolApproval?.agentId,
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
