import { useCallback, useEffect, useMemo, useState } from 'react';

import type { SessionConversation } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { INITIAL_SESSION_HISTORY_PAGE_SIZE } from '../../../constants/sessionHistoryPagination';
import { useRemoteNewChatLaunchStore } from '../../../stores/remoteNewChatLaunchStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import {
  MIN_FLOATING_CHAT_VIEWPORT_WIDTH,
  type MiniChatDescriptor,
  resolveMiniChatTitle,
  useWebChatDockStore,
} from '../../../stores/webChatDockStore';
import { participantsFromSession } from '../../../utils/sessionParticipants';
import { ChatDialog } from '../dialog/ChatDialog';
import { CompactChatHeader } from './CompactChatHeader';

export { MIN_FLOATING_CHAT_VIEWPORT_WIDTH };

type WebChatDockProps = {
  chats: MiniChatDescriptor[];
  onClose: (chat: MiniChatDescriptor) => void;
  onExpand: (chat: MiniChatDescriptor) => void;
};

function MiniChat({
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
  const pendingLaunch = useMemo(
    () => useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId),
    [chat.sessionId]
  );

  useEffect(() => {
    let cancelled = false;
    const cachedConversation = useSessionConversationStore.getState().getConversation(chat.sessionId);
    if ((cachedConversation?.messages?.length ?? 0) > 0) {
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
    const nextTitle = resolveMiniChatTitle(conversation.title, conversation.sessionContext, {
      taskId,
    });
    updateChat(chat.sessionId, {
      agentId: resolvedAgentId,
      title: nextTitle.title,
      hasExplicitTitle: nextTitle.hasExplicitTitle,
      taskId,
      ticketLabel,
      participants: participantsFromSession({
        agentId: resolvedAgentId,
        agentName: conversation.agentName?.trim() || 'Assistant',
        sessionContext: conversation.sessionContext,
      }),
    });
  }, [chat.agentId, chat.sessionId, chat.taskId, chat.ticketLabel, conversation, updateChat]);

  return (
    <article
      className={`aglit-web-mini-chat aglit-remote-chat-light-theme pointer-events-auto flex shrink-0 flex-col overflow-hidden rounded-[4px] border border-neutral-200 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.18)] ${
        minimized ? 'h-11 w-[280px]' : 'h-[min(480px,calc(100dvh-96px))] w-[360px]'
      }`}
      aria-label={chat.title || 'Open chat'}
    >
      <CompactChatHeader
        chat={chat}
        density="mini"
        onExpand={minimized ? undefined : onExpand}
        onMinimize={minimized ? undefined : onMinimize}
        onRestore={minimized ? onRestore : undefined}
        onClose={onClose}
      />
      {minimized ? null : (
        <div className="min-h-0 flex-1 bg-white">
          <ChatDialog
            isOpen={true}
            onClose={() => onClose(chat)}
            agentId={chat.agentId}
            workspaceId={chat.workspaceId}
            deviceId={chat.deviceId}
            sessionId={chat.sessionId}
            mode="text"
            windowed={true}
            autoLaunch={Boolean(pendingLaunch?.message?.trim())}
            initialMessage={pendingLaunch?.message ?? ''}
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
            onRequestExpand={() => onExpand(chat)}
          />
        </div>
      )}
    </article>
  );
}

export function WebChatDock({ chats, onClose, onExpand }: WebChatDockProps) {
  const [minimizedChatIds, setMinimizedChatIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setMinimizedChatIds(current => {
      const visibleIds = new Set(chats.map(chat => chat.sessionId));
      const next = new Set([...current].filter(sessionId => visibleIds.has(sessionId)));
      return next.size === current.size ? current : next;
    });
  }, [chats]);

  const handleClose = useCallback(
    (chat: MiniChatDescriptor) => {
      setMinimizedChatIds(current => {
        if (!current.has(chat.sessionId)) return current;
        const next = new Set(current);
        next.delete(chat.sessionId);
        return next;
      });
      onClose(chat);
    },
    [onClose]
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
          minimized={minimizedChatIds.has(chat.sessionId)}
          onClose={handleClose}
          onExpand={onExpand}
          onMinimize={item => setMinimizedChatIds(current => new Set(current).add(item.sessionId))}
          onRestore={item =>
            setMinimizedChatIds(current => {
              const next = new Set(current);
              next.delete(item.sessionId);
              return next;
            })
          }
        />
      ))}
    </section>
  );
}
