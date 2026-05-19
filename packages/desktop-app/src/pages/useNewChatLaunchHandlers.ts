import type { SessionTodoItem } from '@aglit-ai/types';

import React from 'react';

import { runtimeAPI } from '../api/runtime-api';
import {
  getChatLaunchError,
  getChatLaunchSessionId,
  resolveLatestChatSessionId,
} from '../utils/chatLaunchResult';
import { navigateToRemoteScopedChatSession } from '../utils/remoteScopedNavigation';

type ChatDialogMode = 'text' | 'voice';

type UseNewChatLaunchHandlersOptions = {
  agentDisplayName: string;
  agentId: string;
  canUseWindowedOverlay: boolean;
  createSession: () => Promise<string>;
  draft: string;
  ensureDraftSession: () => Promise<string | null>;
  forcedReferenceId: string | null;
  loadRecentConversations: (
    limit?: number,
    agentId?: string,
    offset?: number,
    options?: { force?: boolean }
  ) => Promise<unknown> | void;
  pendingAttachment: boolean;
  queuedMessagesLength: number;
  setCurrentView: (view: 'chat') => void;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
  setDraftSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  setQueuedMessages: React.Dispatch<React.SetStateAction<SessionTodoItem[]>>;
  showError: (message: string) => void;
};

type UseNewChatLaunchHandlersResult = {
  chatDialogAutoLaunch: boolean;
  chatDialogInitialMessage: string;
  chatDialogKey: number;
  chatDialogMode: ChatDialogMode;
  handleExamplePhraseClick: (phrase: string) => Promise<void>;
  handleStartVoice: () => Promise<void>;
  handleSubmit: () => Promise<void>;
  launchingText: boolean;
  launchingVoice: boolean;
  setChatDialogAutoLaunch: React.Dispatch<React.SetStateAction<boolean>>;
  setShowChatDialog: React.Dispatch<React.SetStateAction<boolean>>;
  showChatDialog: boolean;
};

export const useNewChatLaunchHandlers = ({
  agentDisplayName,
  agentId,
  canUseWindowedOverlay,
  createSession,
  draft,
  ensureDraftSession,
  forcedReferenceId,
  loadRecentConversations,
  pendingAttachment,
  queuedMessagesLength,
  setCurrentView,
  setDraft,
  setDraftSessionId,
  setQueuedMessages,
  showError,
}: UseNewChatLaunchHandlersOptions): UseNewChatLaunchHandlersResult => {
  const [launchingText, setLaunchingText] = React.useState(false);
  const [launchingVoice, setLaunchingVoice] = React.useState(false);
  const [showChatDialog, setShowChatDialog] = React.useState(false);
  const [chatDialogMode, setChatDialogMode] = React.useState<ChatDialogMode>('text');
  const [chatDialogInitialMessage, setChatDialogInitialMessage] = React.useState('');
  const [chatDialogAutoLaunch, setChatDialogAutoLaunch] = React.useState(false);
  const [chatDialogKey, setChatDialogKey] = React.useState(0);

  const openDialog = React.useCallback((mode: ChatDialogMode, initialMessage: string) => {
    const trimmedMessage = initialMessage.trim();
    setChatDialogMode(mode);
    setChatDialogInitialMessage(trimmedMessage);
    setChatDialogAutoLaunch(mode === 'text' && trimmedMessage.length > 0);
    setChatDialogKey(previous => previous + 1);
    setShowChatDialog(true);
  }, []);

  const resetDraftState = React.useCallback(() => {
    setDraft('');
    setQueuedMessages([]);
    setDraftSessionId(null);
  }, [setDraft, setDraftSessionId, setQueuedMessages]);

  const refreshRecentConversations = React.useCallback(() => {
    void loadRecentConversations(undefined, undefined, undefined, { force: true });
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        void loadRecentConversations(undefined, undefined, undefined, { force: true });
      }, 1500);
    }
  }, [loadRecentConversations]);

  const openOverlay = React.useCallback(
    async (
      mode: ChatDialogMode,
      sessionId: string,
      options?: { message?: string }
    ): Promise<boolean> => {
      const trimmedMessage = typeof options?.message === 'string' ? options.message.trim() : '';
      const electronAPI = (
        window as {
          electronAPI?: {
            avatarMode?: {
              enable: (
                nextAgentId: string,
                nextSessionId: string | null,
                nextMode: ChatDialogMode,
                nextOptions?: {
                  agentName?: string;
                  skipMinimize?: boolean;
                  skipIntroPhrase?: boolean;
                  summonMessage?: string;
                }
              ) => Promise<{ success: boolean; error?: string }>;
            };
          };
        }
      ).electronAPI;

      if (!electronAPI?.avatarMode?.enable) {
        openDialog(mode, trimmedMessage);
        return true;
      }

      const result = await electronAPI.avatarMode.enable(agentId, sessionId, mode, {
        agentName: agentDisplayName,
        skipMinimize: true,
        skipIntroPhrase: mode === 'text' && trimmedMessage.length > 0,
        summonMessage: mode === 'text' && trimmedMessage.length > 0 ? trimmedMessage : undefined,
      });

      if (!result?.success) {
        console.warn('[NewChatPage] Failed to open overlay:', result?.error);
        showError(`Failed to open ${mode === 'voice' ? 'voice' : 'chat'} session.`);
        return false;
      }

      return true;
    },
    [agentDisplayName, agentId, openDialog, showError]
  );

  const handleExamplePhraseClick = React.useCallback(
    async (phrase: string) => {
      const trimmedPhrase = phrase.trim();
      if (!trimmedPhrase) {
        return;
      }

      if (!canUseWindowedOverlay && forcedReferenceId) {
        setLaunchingText(true);
        try {
          const initResult = await runtimeAPI.initSession({
            agentId,
            workspaceId: forcedReferenceId,
            userInitiated: true,
            focus: false,
          });
          const resolvedSessionId =
            getChatLaunchSessionId(initResult) ?? (await resolveLatestChatSessionId(agentId));
          if (!resolvedSessionId) {
            throw new Error(getChatLaunchError(initResult, 'Failed to initialize chat'));
          }
          const sendResult = await runtimeAPI.sendMessage(
            trimmedPhrase,
            agentId,
            resolvedSessionId,
            { workspaceId: forcedReferenceId }
          );
          if (!sendResult?.success) {
            throw new Error(sendResult?.error || 'Failed to send message');
          }
          resetDraftState();
          navigateToRemoteScopedChatSession(resolvedSessionId, {
            mode: 'text',
            agentId,
          });
          refreshRecentConversations();
          void ensureDraftSession();
        } catch (error) {
          console.error('[NewChatPage] Failed to launch scoped remote phrase:', error);
          showError('Failed to start a new chat session.');
        } finally {
          setLaunchingText(false);
        }
        return;
      }

      if (!canUseWindowedOverlay) {
        openDialog('text', trimmedPhrase);
        return;
      }

      const sessionId = await ensureDraftSession();
      if (!sessionId) {
        return;
      }

      setLaunchingText(true);
      try {
        const opened = await openOverlay('text', sessionId, { message: trimmedPhrase });
        if (!opened) {
          return;
        }
        resetDraftState();
        void ensureDraftSession();
      } finally {
        setLaunchingText(false);
      }
    },
    [
      agentId,
      canUseWindowedOverlay,
      ensureDraftSession,
      forcedReferenceId,
      openDialog,
      openOverlay,
      refreshRecentConversations,
      resetDraftState,
      setCurrentView,
      showError,
    ]
  );

  const handleSubmit = React.useCallback(async () => {
    const hasLaunchContent =
      draft.trim().length > 0 || pendingAttachment || queuedMessagesLength > 0;
    if (!hasLaunchContent) {
      return;
    }

    if (!canUseWindowedOverlay && forcedReferenceId) {
      setLaunchingText(true);
      try {
        const trimmedDraft = draft.trim();
        const response = await runtimeAPI.initSession({
          agentId,
          workspaceId: forcedReferenceId,
          userInitiated: true,
          focus: false,
        });
        const resolvedSessionId =
          getChatLaunchSessionId(response) ?? (await resolveLatestChatSessionId(agentId));
        if (!resolvedSessionId) {
          throw new Error(getChatLaunchError(response, 'Failed to initialize chat'));
        }
        if (trimmedDraft.length > 0) {
          const sendResult = await runtimeAPI.sendMessage(
            trimmedDraft,
            agentId,
            resolvedSessionId,
            { workspaceId: forcedReferenceId }
          );
          if (!sendResult?.success) {
            throw new Error(sendResult?.error || 'Failed to send message');
          }
        }
        resetDraftState();
        navigateToRemoteScopedChatSession(resolvedSessionId, {
          mode: 'text',
          agentId,
        });
        refreshRecentConversations();
        void ensureDraftSession();
      } catch (error) {
        console.error('[NewChatPage] Failed to launch scoped remote chat:', error);
        showError('Failed to start a new chat session.');
      } finally {
        setLaunchingText(false);
      }
      return;
    }

    if (!canUseWindowedOverlay) {
      openDialog('text', draft);
      return;
    }

    const sessionId = await ensureDraftSession();
    if (!sessionId) {
      return;
    }

    setLaunchingText(true);
    try {
      const opened = await openOverlay('text', sessionId, { message: draft });
      if (!opened) {
        return;
      }
      resetDraftState();
      void ensureDraftSession();
    } finally {
      setLaunchingText(false);
    }
  }, [
    agentId,
    canUseWindowedOverlay,
    draft,
    ensureDraftSession,
    forcedReferenceId,
    openDialog,
    openOverlay,
    pendingAttachment,
    queuedMessagesLength,
    refreshRecentConversations,
    resetDraftState,
    setCurrentView,
    showError,
  ]);

  const handleStartVoice = React.useCallback(async () => {
    if (!canUseWindowedOverlay && forcedReferenceId) {
      setLaunchingVoice(true);
      try {
        const voiceSessionId = await createSession();
        navigateToRemoteScopedChatSession(voiceSessionId, {
          mode: 'voice',
          agentId,
        });
        void loadRecentConversations(undefined, undefined, undefined, { force: true });
      } catch (error) {
        console.error('[NewChatPage] Failed to launch scoped remote voice session:', error);
        showError('Failed to start a new voice session.');
      } finally {
        setLaunchingVoice(false);
      }
      return;
    }

    if (!canUseWindowedOverlay) {
      openDialog('voice', '');
      return;
    }

    setLaunchingVoice(true);
    try {
      const voiceSessionId = await createSession();
      await openOverlay('voice', voiceSessionId);
    } catch (error) {
      console.error('[NewChatPage] Failed to launch voice session:', error);
      showError('Failed to start a new voice session.');
    } finally {
      setLaunchingVoice(false);
    }
  }, [
    canUseWindowedOverlay,
    createSession,
    forcedReferenceId,
    loadRecentConversations,
    openDialog,
    openOverlay,
    setCurrentView,
    showError,
  ]);

  return {
    chatDialogAutoLaunch,
    chatDialogInitialMessage,
    chatDialogKey,
    chatDialogMode,
    handleExamplePhraseClick,
    handleStartVoice,
    handleSubmit,
    launchingText,
    launchingVoice,
    setChatDialogAutoLaunch,
    setShowChatDialog,
    showChatDialog,
  };
};
