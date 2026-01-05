import React from 'react';

import {
  type Provider,
  type SessionConversation,
  normalizeSessionProvider,
} from '@aglit-ai/types';

import { systemTools } from '../../generated/tool-client';

export type SidebarChatDialogState = {
  isOpen: boolean;
  session: SessionConversation | null;
  agentId: string | null;
  provider: Provider;
  model: string | null;
  expandStreamId: string | null;
};

export const initialChatDialogState: SidebarChatDialogState = {
  isOpen: false,
  session: null,
  agentId: null,
  provider: 'claude',
  model: null,
  expandStreamId: null,
};

export const useOverlaySessionBridge = (
  setChatDialogState: React.Dispatch<React.SetStateAction<SidebarChatDialogState>>
) => {
  React.useEffect(() => {
    const electronAPI = (
      window as {
        electronAPI?: {
          avatarMode?: {
            onOpenStream?: (
              callback: (data: {
                sessionId: string | null;
                agentId: string;
                streamId: string;
              }) => void
            ) => () => void;
            onExpandToMain?: (
              callback: (data: { sessionId: string | null; agentId: string }) => void
            ) => () => void;
          };
        };
      }
    ).electronAPI;

    if (!electronAPI?.avatarMode) {
      return;
    }

    const openSessionInMainApp = async (
      sessionId: string | null,
      agentId: string,
      streamId?: string | null
    ) => {
      if (!sessionId) {
        console.warn('[Sidebar] Cannot open session without sessionId');
        return;
      }

      try {
        const result = await systemTools.chat(
          { action: 'get', sessionId, agentId },
          'UI: Load conversation from overlay'
        );

        if (result.success && result.data && 'conversation' in result.data) {
          const conversation = result.data.conversation as unknown as SessionConversation;
          setChatDialogState({
            isOpen: true,
            session: conversation,
            agentId: conversation.agentId || agentId,
            provider: normalizeSessionProvider(
              conversation.sessionContext?.providerSettings?.chatProvider
            ),
            model: null,
            expandStreamId: streamId ?? null,
          });
        } else {
          console.warn('[Sidebar] Failed to load conversation, using stub');
          const now = new Date();
          setChatDialogState({
            isOpen: true,
            session: {
              id: sessionId,
              agentId,
              agentName: '',
              sessionPath: '',
              startTime: now,
              lastActivity: now,
              title: '',
              messages: [],
              toolExecutions: [],
              sessionContext: {},
            },
            agentId,
            provider: 'claude',
            model: null,
            expandStreamId: streamId ?? null,
          });
        }
      } catch (error) {
        console.error('[Sidebar] Error loading conversation:', error);
      }
    };

    const unsubStream = electronAPI.avatarMode.onOpenStream?.(data => {
      console.log('[Sidebar] Received open-stream event:', {
        sessionId: data.sessionId,
        streamId: data.streamId,
        timestamp: Date.now(),
      });
      void openSessionInMainApp(data.sessionId, data.agentId, data.streamId);
    });

    const unsubExpand = electronAPI.avatarMode.onExpandToMain?.(data => {
      console.log('[Sidebar] Received expand-to-main event:', {
        sessionId: data.sessionId,
        timestamp: Date.now(),
      });
      void openSessionInMainApp(data.sessionId, data.agentId);
    });

    return () => {
      unsubStream?.();
      unsubExpand?.();
    };
  }, [setChatDialogState]);
};
