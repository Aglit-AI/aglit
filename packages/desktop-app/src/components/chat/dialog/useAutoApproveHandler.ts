import { useCallback } from 'react';

import type { SessionPausedAction } from '@aglit-ai/types';

import { executeTool } from '../../../hooks/useToolsAPI';

interface AutoApproveHandlerOptions {
  agentId?: string | null;
  sessionId?: string | null;
  fallbackSessionId?: string | null;
  autoApproveTools: boolean;
  setAutoApproveTools: (value: boolean) => void;
  autoApproveOverrideRef: React.MutableRefObject<{ value: boolean; timestamp: number } | null>;
  pendingToolApproval?: SessionPausedAction | null;
  onApprovePendingTool: (toolId: string) => Promise<void> | void;
  requireApproval?: (reason: string) => Promise<boolean>;
}

export const useAutoApproveHandler = ({
  agentId,
  sessionId,
  fallbackSessionId,
  autoApproveTools,
  setAutoApproveTools,
  autoApproveOverrideRef,
  pendingToolApproval,
  onApprovePendingTool,
  requireApproval,
}: AutoApproveHandlerOptions) => {
  const handleAutoApproveChange = useCallback(
    async (enabled: boolean) => {
      const targetSessionId = sessionId ?? fallbackSessionId ?? null;
      const previous = autoApproveTools;
      const normalizedAgentId = agentId ?? pendingToolApproval?.agentId ?? null;
      if (enabled && requireApproval) {
        const allowed = await requireApproval('Enable agent mode');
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
          x_aglit_tool_reason: 'UI: Update agent mode',
        });
        if (!result.success) {
          throw new Error(result.error || 'Failed to update agent mode');
        }

        autoApproveOverrideRef.current = { value: enabled, timestamp: Date.now() };

        if (enabled && pendingToolApproval) {
          void onApprovePendingTool(pendingToolApproval.id);
        }
      } catch (error) {
        console.error('❌ Failed to update agent mode:', error);
        setAutoApproveTools(previous);
        autoApproveOverrideRef.current = { value: previous, timestamp: Date.now() };
      }
    },
    [
      agentId,
      autoApproveOverrideRef,
      autoApproveTools,
      fallbackSessionId,
      onApprovePendingTool,
      pendingToolApproval,
      requireApproval,
      sessionId,
      setAutoApproveTools,
    ]
  );

  const handleApproveAllTools = useCallback(async () => {
    const targetSessionId = sessionId ?? fallbackSessionId ?? null;
    const previous = autoApproveTools;
    const normalizedAgentId = agentId ?? pendingToolApproval?.agentId ?? null;
    if (requireApproval) {
      const allowed = await requireApproval('Approve all pending tools');
      if (!allowed) {
        return;
      }
    }
    setAutoApproveTools(true);
    autoApproveOverrideRef.current = { value: true, timestamp: Date.now() };

    if (!targetSessionId) {
      return;
    }

    try {
      const result = await executeTool({
        toolName: 'p1_approvals',
        args: {
          action: 'approve_all',
          sessionId: targetSessionId,
        },
        agentId: normalizedAgentId ?? undefined,
        x_aglit_tool_reason: 'UI: Approve all pending tools',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to approve all tools');
      }
    } catch (error) {
      console.error('❌ Failed to approve all tools:', error);
      setAutoApproveTools(previous);
      autoApproveOverrideRef.current = { value: previous, timestamp: Date.now() };
    }
  }, [
    agentId,
    autoApproveOverrideRef,
    autoApproveTools,
    fallbackSessionId,
    pendingToolApproval?.agentId,
    requireApproval,
    sessionId,
    setAutoApproveTools,
  ]);

  return {
    handleAutoApproveChange,
    handleApproveAllTools,
  };
};
