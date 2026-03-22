import { useCallback } from 'react';

import type { SessionConversation } from '@aglit-ai/types';

import { executeTool } from '../../../hooks/useToolsAPI';
import { p1_profileTools, p1_todoTools } from '../../../generated/tool-client';

interface SessionProfiles {
  browserProfileId?: string | null;
  terminalProfileId?: string | null;
  desktopAppProfileId?: string | null;
}

interface UseSessionActionsParams {
  currentSession: SessionConversation | null;
  agentId?: string | null;
  sessionId?: string | null;
  sessionProfileIds: SessionProfiles;
  refreshQueuedMessages?: (
    targetSessionId?: string,
    options?: { force?: boolean }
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
  currentSession,
  agentId,
  sessionId,
  sessionProfileIds,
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
      const targetAgentId = currentSession?.agentId ?? agentId;
      const targetSessionId = currentSession?.id ?? sessionId;

      if (!targetAgentId || !targetSessionId) {
        console.warn('[ChatDialog] Cannot cancel todo: missing agentId or sessionId');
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
            cancelledType: 'other',
            cancelledReason: 'Cancelled by user',
          },
          'User cancelled todo item',
          {
            agentId: targetAgentId,
            sessionId: targetSessionId,
            source: 'user',
            hiddenFromConversation: true,
            userInitiated: true,
          }
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to cancel todo');
        }
        await refreshQueuedMessages?.(targetSessionId, { force: true });
      } catch (error) {
        console.error('[ChatDialog] Failed to cancel todo:', error);
        showError('Failed to cancel task. Please try again.');
      }
    },
    [
      agentId,
      currentSession?.agentId,
      currentSession?.id,
      refreshQueuedMessages,
      sessionId,
      showError,
      trackChatInteraction,
    ]
  );

  const handleAddTodo = useCallback(
    async (content: string) => {
      const targetAgentId = currentSession?.agentId ?? agentId;
      const targetSessionId = currentSession?.id ?? sessionId;

      if (!targetAgentId || !targetSessionId) {
        console.warn('[ChatDialog] Cannot add todo: missing agentId or sessionId');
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
            agentId: targetAgentId,
            sessionId: targetSessionId,
            source: 'user',
            hiddenFromConversation: true,
            userInitiated: true,
          }
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to add todo');
        }
        await refreshQueuedMessages?.(targetSessionId, { force: true });
      } catch (error) {
        console.error('[ChatDialog] Failed to add todo:', error);
        showError('Failed to add todo. Please try again.');
      }
    },
    [
      agentId,
      currentSession?.agentId,
      currentSession?.id,
      refreshQueuedMessages,
      sessionId,
      showError,
      trackChatInteraction,
    ]
  );

  const handleMarkTodoDone = useCallback(
    async (todoId: string) => {
      const targetAgentId = currentSession?.agentId ?? agentId;
      const targetSessionId = currentSession?.id ?? sessionId;

      if (!targetAgentId || !targetSessionId) {
        console.warn('[ChatDialog] Cannot mark todo done: missing agentId or sessionId');
        return;
      }

      try {
        trackChatInteraction?.('chat_todo_mark_done_clicked', {
          todo_id: todoId,
        });
        const result = await p1_todoTools.todo(
          {
            action: 'mark_done',
            todoId,
            userCompleted: true,
          },
          'User marked todo as done',
          {
            agentId: targetAgentId,
            sessionId: targetSessionId,
            source: 'user',
            hiddenFromConversation: true,
            userInitiated: true,
          }
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to mark todo as done');
        }
        await refreshQueuedMessages?.(targetSessionId, { force: true });
      } catch (error) {
        console.error('[ChatDialog] Failed to mark todo as done:', error);
        showError('Failed to mark todo as done. Please try again.');
      }
    },
    [
      agentId,
      currentSession?.agentId,
      currentSession?.id,
      refreshQueuedMessages,
      sessionId,
      showError,
      trackChatInteraction,
    ]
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

      const agentIdentifier = currentSession?.agentId ?? agentId ?? undefined;
      await executeTool({
        toolName: 'p1_system',
        args: { action: 'stop_session', sessionId: targetSessionId },
        x_aglit_ai_tool_reason: 'UI: Stop chat session',
        agentId: agentIdentifier,
      }).catch(error => {
        console.warn(`⚠️ Failed to cancel session ${targetSessionId}:`, error);
      });

      const closeTasks: Promise<unknown>[] = [];

      if (sessionProfileIds.browserProfileId) {
        closeTasks.push(
          p1_profileTools
            .profile(
              {
                profile: 'browser',
                action: 'close_resources',
                args: {
                  profileId: sessionProfileIds.browserProfileId,
                  sessionId: targetSessionId,
                },
              },
              'Closing browser resources for session'
            )
            .catch((error: unknown) => {
              console.warn('⚠️ Failed to close browser resources:', error);
            })
        );
      }

      if (sessionProfileIds.terminalProfileId) {
        closeTasks.push(
          p1_profileTools
            .profile(
              {
                profile: 'terminal',
                action: 'close_resources',
                args: {
                  profileId: sessionProfileIds.terminalProfileId,
                  sessionId: targetSessionId,
                },
              },
              'Closing terminal resources for session'
            )
            .catch((error: unknown) => {
              console.warn('⚠️ Failed to close terminal resources:', error);
            })
        );
      }

      if (sessionProfileIds.desktopAppProfileId) {
        closeTasks.push(
          p1_profileTools
            .profile(
              {
                profile: 'desktop',
                action: 'close_resources',
                args: {
                  profileId: sessionProfileIds.desktopAppProfileId,
                  sessionId: targetSessionId,
                },
              },
              'Closing desktop app resources for session'
            )
            .catch((error: unknown) => {
              console.warn('⚠️ Failed to close desktop app resources:', error);
            })
        );
      }

      await Promise.all(closeTasks);
    } catch (error) {
      console.error('❌ Failed to close session resources:', error);
      showError('Failed to close session resources.');
    } finally {
      setCloseResourcesLoading(false);
    }
  }, [
    abortStreaming,
    agentId,
    currentSession?.agentId,
    currentSession?.id,
    sessionId,
    sessionProfileIds,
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
