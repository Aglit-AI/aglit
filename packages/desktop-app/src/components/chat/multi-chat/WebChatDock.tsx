import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { SessionConversation } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { INITIAL_SESSION_HISTORY_PAGE_SIZE } from '../../../constants/sessionHistoryPagination';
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
import {
  participantsFromSession,
  requesterEmailFromSession,
} from '../../../utils/sessionParticipants';
import { ChatDialog } from '../dialog/ChatDialog';
import { CompactChatHeader, type MiniChatAttention } from './CompactChatHeader';

export { MIN_FLOATING_CHAT_VIEWPORT_WIDTH };

type WebChatDockProps = {
  chats: MiniChatDescriptor[];
  expandedSessionId?: string | null;
  onClose: (chat: MiniChatDescriptor) => void;
  onExpand: (chat: MiniChatDescriptor) => void;
  onCollapse: (chat: MiniChatDescriptor) => void;
};

function MiniChat({
  chat,
  expanded,
  minimized,
  obscured,
  onClose,
  onExpand,
  onCollapse,
  onMinimize,
  onRestore,
}: {
  chat: MiniChatDescriptor;
  expanded: boolean;
  minimized: boolean;
  obscured: boolean;
  onClose: (chat: MiniChatDescriptor) => void;
  onExpand: (chat: MiniChatDescriptor) => void;
  onCollapse: (chat: MiniChatDescriptor) => void;
  onMinimize: (chat: MiniChatDescriptor) => void;
  onRestore: (chat: MiniChatDescriptor) => void;
}) {
  const updateChat = useWebChatDockStore(state => state.updateChat);
  const conversation = useSessionConversationStore(state => state.conversations[chat.sessionId]);
  const storedAgentName = useAgentStore(state => {
    const resolved = state.agents.find(candidate => candidate.id === chat.agentId);
    return resolved?.name?.trim() || null;
  });
  const activeSession = useSessionStreamingStore(state => state.activeSessions[chat.sessionId]);
  const [hasUnreadReply, setHasUnreadReply] = useState(false);
  const lastObservedMessageCountRef = useRef<number | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const presentationOriginRectRef = useRef<DOMRect | null>(null);
  const pendingLaunch = useMemo(
    () => useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId),
    [chat.sessionId]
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

  const capturePresentationOrigin = useCallback(() => {
    presentationOriginRectRef.current = articleRef.current?.getBoundingClientRect() ?? null;
  }, []);

  useLayoutEffect(() => {
    const article = articleRef.current;
    const previousRect = presentationOriginRectRef.current;
    presentationOriginRectRef.current = null;
    if (
      !article ||
      typeof article.animate !== 'function' ||
      !previousRect ||
      previousRect.width <= 0 ||
      previousRect.height <= 0
    ) {
      return;
    }
    const nextRect = article.getBoundingClientRect();
    if (nextRect.width <= 0 || nextRect.height <= 0) {
      return;
    }
    const animation = article.animate(
      [
        {
          transform: `translate(${previousRect.left - nextRect.left}px, ${previousRect.top - nextRect.top}px) scale(${previousRect.width / nextRect.width}, ${previousRect.height / nextRect.height})`,
          transformOrigin: 'top left',
        },
        { transform: 'translate(0, 0) scale(1, 1)', transformOrigin: 'top left' },
      ],
      { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    );
    return () => animation.cancel();
  }, [expanded]);

  useEffect(() => {
    if (!conversation) return;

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
  }, [conversation, minimized]);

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
    const taskId =
      (typeof conversation.taskId === 'string' && conversation.taskId.trim()) ||
      (typeof context?.taskId === 'string' && context.taskId.trim()) ||
      chat.taskId ||
      null;
    const ticketLabel =
      (typeof context?.ticketId === 'string' && context.ticketId.trim()) ||
      chat.ticketLabel ||
      null;
    const resolvedAgentId = conversation.agentId?.trim() || chat.agentId;
    const existingAgentName =
      chat.participants.find(participant => participant.id === resolvedAgentId)?.name?.trim() || '';
    const resolvedAgentName =
      conversation.agentName?.trim() || storedAgentName || existingAgentName || 'Assistant';
    const nextTitle = resolveMiniChatTitle(conversation.title, conversation.sessionContext, {
      taskId,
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
    chat.requestedByEmail,
    chat.sessionId,
    chat.taskId,
    chat.ticketLabel,
    conversation,
    storedAgentName,
    updateChat,
  ]);

  return (
    <article
      ref={articleRef}
      className={`aglit-web-mini-chat aglit-remote-chat-light-theme pointer-events-auto flex shrink-0 flex-col overflow-hidden rounded-[4px] border border-neutral-200 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.18)] ${
        expanded
          ? 'fixed inset-0 z-[140] h-[100dvh] w-screen rounded-none border-0 shadow-none'
          : minimized
            ? 'aglit-web-mini-chat-minimized h-11 w-[280px]'
            : 'h-[min(480px,calc(100dvh-96px))] w-[360px]'
      } ${obscured ? 'invisible pointer-events-none' : ''} ${
        attention ? 'border-neutral-950 shadow-[0_12px_40px_rgba(0,0,0,0.3)]' : ''
      }`}
      aria-label={chat.title || 'Open chat'}
    >
      {!expanded ? (
        <CompactChatHeader
          chat={chat}
          density="mini"
          attention={attention}
          onExpand={
            minimized
              ? undefined
              : item => {
                  capturePresentationOrigin();
                  onExpand(item);
                }
          }
          onMinimize={minimized ? undefined : onMinimize}
          onRestore={minimized ? onRestore : undefined}
          onClose={onClose}
        />
      ) : null}
      <div
        className={`min-h-0 flex-1 bg-white ${
          minimized && !expanded ? 'invisible h-0 overflow-hidden' : ''
        }`}
        aria-hidden={minimized && !expanded}
      >
        {!minimized && !obscured ? (
          <ChatDialog
            isOpen={true}
            onClose={() => onClose(chat)}
            agentId={chat.agentId}
            workspaceId={chat.workspaceId}
            deviceId={chat.deviceId}
            sessionId={chat.sessionId}
            mode="text"
            windowed={!expanded}
            autoLaunch={Boolean(pendingLaunch?.message?.trim())}
            initialMessage={pendingLaunch?.message ?? ''}
            initialAttachments={pendingLaunch?.attachments ?? null}
            onAutoLaunchComplete={() => {
              useRemoteNewChatLaunchStore.getState().clearLaunch(chat.sessionId);
            }}
            allowSessionActions={true}
            hideHeader={true}
            headerOverride={
              expanded ? (
                <CompactChatHeader
                  chat={chat}
                  onMinimize={item => {
                    capturePresentationOrigin();
                    onCollapse(item);
                  }}
                  onClose={onClose}
                />
              ) : undefined
            }
            useOverlayChrome={false}
            useCardChrome={false}
            containerClassName={
              expanded
                ? 'aglit-web-expanded-chat-dialog h-full max-h-none bg-white'
                : 'aglit-web-mini-chat-dialog h-full max-h-none bg-white'
            }
            layout={expanded ? 'public' : 'desktop'}
            allowAgentNavigation={false}
            suppressHeaderBorder={true}
            suppressPublicStreamPane={!expanded}
            preserveLiveStreamOnPresentationChange={true}
            onRequestExpand={expanded ? undefined : () => onExpand(chat)}
          />
        ) : null}
      </div>
    </article>
  );
}

export function WebChatDock({
  chats,
  expandedSessionId,
  onClose,
  onExpand,
  onCollapse,
}: WebChatDockProps) {
  const updateChat = useWebChatDockStore(state => state.updateChat);
  const hasExpandedChat = Boolean(
    expandedSessionId && chats.some(chat => chat.sessionId === expandedSessionId)
  );

  if (chats.length === 0) {
    return null;
  }

  return (
    <section
      className="aglit-web-chat-dock pointer-events-none fixed inset-x-0 bottom-0 z-[120] hidden max-w-full items-end justify-end gap-2 overflow-x-auto p-2 min-[900px]:flex"
      aria-label="Open chats"
    >
      {chats.map(chat => (
        <MiniChat
          key={chat.sessionId}
          chat={chat}
          expanded={chat.sessionId === expandedSessionId}
          minimized={chat.minimized === true}
          obscured={hasExpandedChat && chat.sessionId !== expandedSessionId}
          onClose={onClose}
          onExpand={onExpand}
          onCollapse={onCollapse}
          onMinimize={item => updateChat(item.sessionId, { minimized: true })}
          onRestore={item => updateChat(item.sessionId, { minimized: false })}
        />
      ))}
    </section>
  );
}
