import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { SessionConversation } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { INITIAL_SESSION_HISTORY_PAGE_SIZE } from '../../../constants/sessionHistoryPagination';
import { usePersistedTaskTitle } from '../../../hooks/usePersistedTaskTitle';
import { useAgentStore } from '../../../stores/agentStore';
import { useRemoteNewChatLaunchStore } from '../../../stores/remoteNewChatLaunchStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import {
  MIN_FLOATING_CHAT_VIEWPORT_WIDTH,
  type MiniChatDescriptor,
  resolveMiniChatTitle,
  useWebChatDockStore,
} from '../../../stores/webChatDockStore';
import { resolveSessionTaskId } from '../../../utils/persistedTaskTitle';
import { projectCanonicalSessionMetadata } from '../../../utils/sessionMetadataProjection';
import {
  participantsFromSession,
  requesterEmailFromSession,
} from '../../../utils/sessionParticipants';
import { ChatDialog } from '../dialog/ChatDialog';
import { CompactChatHeader, type MiniChatAttention } from './CompactChatHeader';
import { chatPresentationTransitionName } from './chatPresentationTransition';
import { WEB_CHAT_DOCK_ROW_CLASS_NAME, WEB_CHAT_DOCK_SCROLL_CLASS_NAME } from './webChatDockLayout';

export { MIN_FLOATING_CHAT_VIEWPORT_WIDTH };

const isGenericAgentName = (value: string): boolean =>
  value.toLowerCase() === 'agent' || value.toLowerCase() === 'assistant';

export const resolveMiniChatAgentName = (options: {
  conversationAgentName?: string | null;
  storedAgentName?: string | null;
  existingAgentName?: string | null;
}): string => {
  const candidates = [
    options.existingAgentName?.trim() || '',
    options.conversationAgentName?.trim() || '',
    options.storedAgentName?.trim() || '',
  ];
  return (
    candidates.find(candidate => candidate && !isGenericAgentName(candidate)) ||
    candidates.find(Boolean) ||
    'Assistant'
  );
};

type WebChatDockProps = {
  chats: MiniChatDescriptor[];
  onClose: (chat: MiniChatDescriptor) => void;
  onExpand: (chat: MiniChatDescriptor) => void;
};

const MiniChat = memo(function MiniChat({
  chat,
  minimized,
  onClose,
  onExpand,
  onMinimize,
  onRestore,
}: {
  chat: MiniChatDescriptor;
  minimized: boolean;
  onClose: (chat: MiniChatDescriptor) => void;
  onExpand: (chat: MiniChatDescriptor) => void;
  onMinimize: (chat: MiniChatDescriptor) => void;
  onRestore: (chat: MiniChatDescriptor) => void;
}) {
  const updateChat = useWebChatDockStore(state => state.updateChat);
  const conversation = useSessionConversationStore(state => state.conversations[chat.sessionId]);
  const storedAgentName = useAgentStore(state => {
    const resolved = state.agents.find(candidate => candidate.id === chat.agentId);
    return resolved?.name?.trim() || null;
  });
  const storedAgent = useAgentStore(
    state => state.agents.find(candidate => candidate.id === chat.agentId) ?? null
  );
  const activeSession = useSessionStreamingStore(state => state.activeSessions[chat.sessionId]);
  const linkedTaskId = resolveSessionTaskId(conversation) || chat.taskId || null;
  const { data: persistedTaskTitle = '' } = usePersistedTaskTitle({
    taskId: linkedTaskId,
    agentId: chat.agentId,
    workspaceId: chat.workspaceId,
    deviceId: chat.deviceId,
  });
  const [hasUnreadReply, setHasUnreadReply] = useState(false);
  const lastObservedMessageCountRef = useRef<number | null>(null);
  const pendingLaunch = useRemoteNewChatLaunchStore(
    state => state.pendingBySessionId[chat.sessionId] ?? state.peekLaunch(chat.sessionId)
  );

  const attention = useMemo<MiniChatAttention>(() => {
    if (!minimized) return null;
    if (activeSession?.hasPendingApproval === true) {
      return 'approval';
    }
    if (activeSession?.awaitingUserMessage === true) {
      return 'input';
    }
    return hasUnreadReply ? 'reply' : null;
  }, [activeSession, hasUnreadReply, minimized]);

  useEffect(() => {
    if (!conversation) return;

    if (
      pendingLaunch?.clientMessageId &&
      conversation.messages?.some(
        message =>
          message.clientMessageId === pendingLaunch.clientMessageId && message.status !== 'queued'
      )
    ) {
      useRemoteNewChatLaunchStore.getState().clearLaunch(chat.sessionId);
    }

    const messageCount = conversation.messages?.length ?? 0;
    const previousMessageCount = lastObservedMessageCountRef.current;
    const latestMessage = messageCount > 0 ? conversation.messages?.[messageCount - 1] : null;

    if (
      minimized &&
      previousMessageCount !== null &&
      messageCount > previousMessageCount &&
      latestMessage?.role === 'assistant'
    ) {
      setHasUnreadReply(true);
    }

    lastObservedMessageCountRef.current = messageCount;
  }, [chat.sessionId, conversation, minimized, pendingLaunch?.clientMessageId]);

  useEffect(() => {
    if (!minimized) {
      setHasUnreadReply(false);
      lastObservedMessageCountRef.current = conversation?.messages?.length ?? null;
    }
  }, [conversation?.messages?.length, minimized]);

  useEffect(() => {
    let cancelled = false;
    const cachedConversation = useSessionConversationStore
      .getState()
      .getConversation(chat.sessionId);
    const cachedAgentName = cachedConversation?.agentName?.trim() || '';
    if ((cachedConversation?.messages?.length ?? 0) > 0 && cachedAgentName) {
      return;
    }

    void getRuntimeAPI()
      .getChat(
        chat.sessionId,
        chat.agentId,
        {
          includeMessages: true,
          includeToolExecutions: true,
          includeFullToolData: false,
          messageLimit: INITIAL_SESSION_HISTORY_PAGE_SIZE,
          messageOffset: 0,
          toolExecutionLimit: INITIAL_SESSION_HISTORY_PAGE_SIZE,
          toolExecutionOffset: 0,
        },
        chat.workspaceId
      )
      .then(result => {
        if (cancelled || result.success === false) {
          return;
        }
        const hydrated = (result.conversation ?? result.chat) as SessionConversation | undefined;
        if (!hydrated) {
          return;
        }
        const store = useSessionConversationStore.getState();
        store.updateConversation(chat.sessionId, hydrated);
        store.markConversationHydrated(chat.sessionId);
      })
      .catch(error => {
        console.warn('[WebChatDock] Failed to hydrate mini chat', {
          sessionId: chat.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [chat.agentId, chat.sessionId, chat.workspaceId]);

  useEffect(() => {
    if (!conversation) return;
    const context =
      conversation.sessionContext && typeof conversation.sessionContext === 'object'
        ? (conversation.sessionContext as Record<string, unknown>)
        : null;
    const taskId = linkedTaskId;
    const ticketLabel =
      (typeof context?.ticketId === 'string' && context.ticketId.trim()) ||
      chat.ticketLabel ||
      null;
    const resolvedAgentId = conversation.agentId?.trim() || chat.agentId;
    const existingAgentName =
      chat.participants.find(participant => participant.id === resolvedAgentId)?.name?.trim() || '';
    const resolvedAgentName = resolveMiniChatAgentName({
      conversationAgentName: conversation.agentName,
      storedAgentName,
      existingAgentName,
    });
    const nextTitle = resolveMiniChatTitle(conversation.title, conversation.sessionContext, {
      taskId,
      fallback: persistedTaskTitle || chat.title,
    });
    updateChat(chat.sessionId, {
      agentId: resolvedAgentId,
      title: nextTitle.title,
      hasExplicitTitle: nextTitle.hasExplicitTitle,
      taskId,
      ticketLabel,
      requestedByEmail:
        requesterEmailFromSession(conversation.sessionContext) ?? chat.requestedByEmail ?? null,
      participants: participantsFromSession({
        agentId: resolvedAgentId,
        agentName: resolvedAgentName,
        sessionContext: conversation.sessionContext,
        existing: chat.participants,
      }),
    });
  }, [
    chat.agentId,
    chat.title,
    chat.requestedByEmail,
    chat.sessionId,
    chat.taskId,
    chat.ticketLabel,
    conversation,
    linkedTaskId,
    persistedTaskTitle,
    storedAgentName,
    updateChat,
  ]);

  const renderedChat = useMemo(() => {
    if (!conversation) {
      return chat;
    }
    const metadata = projectCanonicalSessionMetadata({
      sessionId: chat.sessionId,
      title: conversation.title,
      sessionContext: conversation.sessionContext,
      taskId: linkedTaskId,
      fallbackTitle: persistedTaskTitle || chat.title,
      agentId: conversation.agentId || chat.agentId,
      agentName: conversation.agentName,
    });
    return {
      ...chat,
      agentId: metadata.agentId || chat.agentId,
      title: metadata.title,
      hasExplicitTitle: metadata.hasExplicitTitle,
    };
  }, [chat, conversation, linkedTaskId, persistedTaskTitle]);

  const agentConfigOverride = useMemo(() => {
    if (!chat.examplePhrases?.length) {
      return undefined;
    }
    const name = resolveMiniChatAgentName({
      existingAgentName: chat.participants.find(
        participant => participant.id === renderedChat.agentId
      )?.name,
      storedAgentName,
    });
    if (storedAgent) {
      return {
        ...storedAgent,
        name: name || storedAgent.name,
        examplePhrases: chat.examplePhrases,
      };
    }
    return {
      id: renderedChat.agentId,
      name,
      examplePhrases: chat.examplePhrases,
    };
  }, [chat.examplePhrases, chat.participants, renderedChat.agentId, storedAgent, storedAgentName]);

  return (
    <article
      style={{ viewTransitionName: chatPresentationTransitionName(chat.sessionId) }}
      className={`aglit-web-mini-chat aglit-remote-chat-light-theme pointer-events-auto flex shrink-0 flex-col overflow-hidden rounded-[4px] border border-neutral-200 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.18)] ${
        minimized
          ? 'aglit-web-mini-chat-minimized h-11 w-[280px]'
          : 'h-[min(480px,calc(100dvh-96px))] w-[360px]'
      } ${attention ? 'border-neutral-950 shadow-[0_12px_40px_rgba(0,0,0,0.3)]' : ''}`}
      aria-label={renderedChat.title || 'Open chat'}
    >
      <CompactChatHeader
        chat={renderedChat}
        density="mini"
        attention={attention}
        active={minimized && activeSession?.status === 'active'}
        onExpand={minimized ? undefined : () => onExpand(renderedChat)}
        onMinimize={minimized ? undefined : () => onMinimize(renderedChat)}
        onRestore={minimized ? () => onRestore(renderedChat) : undefined}
        onClose={() => onClose(renderedChat)}
      />
      <div
        className={`min-h-0 flex-1 bg-white ${minimized ? 'invisible h-0 overflow-hidden' : ''}`}
        aria-hidden={minimized}
      >
        {!minimized ? (
          <ChatDialog
            isOpen={true}
            onClose={() => onClose(renderedChat)}
            agentId={renderedChat.agentId}
            workspaceId={chat.workspaceId}
            deviceId={chat.deviceId}
            sessionId={chat.sessionId}
            agentConfigOverride={agentConfigOverride}
            mode="text"
            windowed={true}
            autoLaunch={
              pendingLaunch?.dispatchState === 'retryable' && Boolean(pendingLaunch.message.trim())
            }
            initialMessage={pendingLaunch?.message ?? ''}
            initialClientMessageId={pendingLaunch?.clientMessageId ?? null}
            initialAttachments={pendingLaunch?.attachments ?? null}
            onAutoLaunchComplete={() => {
              useRemoteNewChatLaunchStore.getState().clearLaunch(chat.sessionId);
            }}
            allowSessionActions={true}
            hideHeader={true}
            useOverlayChrome={false}
            useCardChrome={false}
            containerClassName="aglit-web-mini-chat-dialog h-full max-h-none bg-white"
            layout="desktop"
            allowAgentNavigation={false}
            suppressHeaderBorder={true}
            suppressPublicStreamPane={true}
            onRequestExpand={() => onExpand(renderedChat)}
          />
        ) : null}
      </div>
    </article>
  );
});

export function WebChatDock({ chats, onClose, onExpand }: WebChatDockProps) {
  const updateChat = useWebChatDockStore(state => state.updateChat);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const previousChatIdsRef = useRef(new Set(chats.map(chat => chat.sessionId)));
  const handleMinimize = useCallback(
    (chat: MiniChatDescriptor) => updateChat(chat.sessionId, { minimized: true }),
    [updateChat]
  );
  const handleRestore = useCallback(
    (chat: MiniChatDescriptor) => updateChat(chat.sessionId, { minimized: false }),
    [updateChat]
  );

  useLayoutEffect(() => {
    const previousChatIds = previousChatIdsRef.current;
    const hasNewChat = chats.some(chat => !previousChatIds.has(chat.sessionId));
    previousChatIdsRef.current = new Set(chats.map(chat => chat.sessionId));

    if (!hasNewChat) {
      return;
    }

    const scrollContainer = scrollContainerRef.current;
    scrollContainer?.scrollTo({ left: scrollContainer.scrollWidth, behavior: 'smooth' });
  }, [chats]);

  if (chats.length === 0) {
    return null;
  }

  return (
    <section
      ref={scrollContainerRef}
      className={WEB_CHAT_DOCK_SCROLL_CLASS_NAME}
      aria-label="Open chats"
    >
      <div className={WEB_CHAT_DOCK_ROW_CLASS_NAME}>
        {chats.map(chat => (
          <MiniChat
            key={chat.sessionId}
            chat={chat}
            minimized={chat.minimized === true}
            onClose={onClose}
            onExpand={onExpand}
            onMinimize={handleMinimize}
            onRestore={handleRestore}
          />
        ))}
      </div>
    </section>
  );
}
