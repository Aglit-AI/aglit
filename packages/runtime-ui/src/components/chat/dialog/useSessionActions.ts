import { useCallback } from 'react';

import type { SessionConversation } from '@aglit-ai/types';

import { executeTool } from '../../../hooks/useToolsAPI';
import { p1_todoTools } from '../../../generated/tool-client';

interface UseSessionActionsParams {
  deviceId?: string | null;
  currentSession: SessionConversation | null;
  employeeId?: string | null;
  sessionId?: string | null;
  refreshQueuedMessages?: (
    targetSessionId?: string,
    options?: { afterMutation?: boolean }
  ) => Promise<void> | void;
  abortStreaming: () => Promise<void>;
  showError: (message: string) => void;
  trackChatInteraction?: (eventName: string, params?: Record<string, unknown>) => void;
  settingsSessionId?: string | null;
  updateSettingsSession?: (
    sessionId: string,
    patch: {
      closeResourcesLoading?: boolean;
    }
  ) => void;
}

export function useSessionActions({
  deviceId,
  currentSession,
  employeeId,
  sessionId,
  refreshQueuedMessages,
  abortStreaming,
  showError,
  trackChatInteraction,
  settingsSessionId,
  updateSettingsSession,
}: UseSessionActionsParams) {
  const setCloseResourcesLoading = useCallback(
    (loading: boolean) => {
      if (!settingsSessionId || !updateSettingsSession) {
        return;
      }
      updateSettingsSession(settingsSessionId, { closeResourcesLoading: loading });
    },
    [settingsSessionId, updateSettingsSession]
  );

  const handleCancelTodo = useCallback(
    async (todoId: string) => {
      const targetEmployeeId = currentSession?.employeeId ?? employeeId;
      const targetSessionId = currentSession?.id ?? sessionId;

      if (!targetEmployeeId || !targetSessionId) {
        console.warn('[ChatDialog] Cannot cancel todo: missing employeeId or sessionId');
        return;
      }

      try {
        trackChatInteraction?.('chat_todo_cancel_clicked', {
          todo_id: todoId,
        });
        const result = await p1_todoTools.todo(
          {
            action: 'mark_done',
            todoId,
            cancelledType: 'no_longer_needed',
            cancelledReason: 'Cancelled by user',
          },
          'User cancelled todo item',
          {
            deviceId: deviceId ?? undefined,
            employeeId: targetEmployeeId,
            sessionId: targetSessionId,
            source: 'user',
            userInitiated: true,
          }
        );
        if (!result.success || result.isError) {
          throw new Error(result.error || 'Failed to cancel todo');
        }
        await refreshQueuedMessages?.(targetSessionId, { afterMutation: true });
      } catch (error) {
        console.error('[ChatDialog] Failed to cancel todo:', error);
        showError('Failed to cancel task. Please try again.');
      }
    },
    [
      deviceId,
      employeeId,
      currentSession?.employeeId,
      currentSession?.id,
      refreshQueuedMessages,
      sessionId,
      showError,
      trackChatInteraction,
    ]
  );

  const handleAddTodo = useCallback(
    async (content: string) => {
      const targetEmployeeId = currentSession?.employeeId ?? employeeId;
      const targetSessionId = currentSession?.id ?? sessionId;

      if (!targetEmployeeId || !targetSessionId) {
        console.warn('[ChatDialog] Cannot add todo: missing employeeId or sessionId');
        return;
      }

      const trimmedContent = content.trim();
      if (!trimmedContent) {
        return;
      }

      try {
        trackChatInteraction?.('chat_todo_added', {
          todo_length: trimmedContent.length,
        });
        const result = await p1_todoTools.todo(
          {
            action: 'add',
            items: [trimmedContent],
          },
          'User added todo item',
          {
            deviceId: deviceId ?? undefined,
            employeeId: targetEmployeeId,
            sessionId: targetSessionId,
            source: 'user',
            userInitiated: true,
          }
        );
        if (!result.success || result.isError) {
          throw new Error(result.error || 'Failed to add todo');
        }
        await refreshQueuedMessages?.(targetSessionId, { afterMutation: true });
      } catch (error) {
        console.error('[ChatDialog] Failed to add todo:', error);
        showError('Failed to add todo. Please try again.');
      }
    },
    [
      deviceId,
      employeeId,
      currentSession?.employeeId,
      currentSession?.id,
      refreshQueuedMessages,
      sessionId,
      showError,
      trackChatInteraction,
    ]
  );

  const handleMarkTodoDone = useCallback(
    async (todoId: string) => {
      const targetEmployeeId = currentSession?.employeeId ?? employeeId;
      const targetSessionId = currentSession?.id ?? sessionId;
      if (!targetEmployeeId || !targetSessionId) return;

      try {
        trackChatInteraction?.('chat_todo_mark_done_clicked', { todo_id: todoId });
        const result = await p1_todoTools.todo(
          { action: 'mark_done', todoId, manualCompletion: true },
          'User marked todo complete',
          { deviceId: deviceId ?? undefined, employeeId: targetEmployeeId, sessionId: targetSessionId, source: 'user', userInitiated: true }
        );
        if (!result.success || result.isError) throw new Error(result.error || 'Failed to complete todo');
        await refreshQueuedMessages?.(targetSessionId, { afterMutation: true });
      } catch (error) {
        console.error('[ChatDialog] Failed to complete todo:', error);
        showError('Failed to complete todo. Please try again.');
      }
    },
    [deviceId, currentSession?.employeeId, currentSession?.id, employeeId, sessionId, refreshQueuedMessages, showError, trackChatInteraction]
  );

  const handleCloseResources = useCallback(async () => {
    const targetSessionId = currentSession?.id ?? sessionId ?? null;
    if (!targetSessionId) {
      showError('Session has not started yet.');
      return;
    }

    try {
      setCloseResourcesLoading(true);
      await abortStreaming();

      const employeeIdentifier = currentSession?.employeeId ?? employeeId ?? undefined;
      await executeTool({
        toolName: 'p1_system',
        args: { action: 'stop_session', sessionId: targetSessionId },
        x_aglit_ai_tool_reason: 'Stop chat session from Console',
        employeeId: employeeIdentifier,
      }).catch(error => {
        console.warn(`⚠️ Failed to cancel session ${targetSessionId}:`, error);
      });
    } catch (error) {
      console.error('❌ Failed to close session resources:', error);
      showError('Failed to close session resources.');
    } finally {
      setCloseResourcesLoading(false);
    }
  }, [
    abortStreaming,
    employeeId,
    currentSession?.employeeId,
    currentSession?.id,
    sessionId,
      showError,
    setCloseResourcesLoading,
  ]);

  return {
    handleCancelTodo,
    handleAddTodo,
    handleMarkTodoDone,
    handleCloseResources,
  };
}
