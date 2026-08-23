import { useEffect } from 'react';

import type { SessionConversation } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { INITIAL_SESSION_HISTORY_PAGE_SIZE } from '../../../constants/sessionHistoryPagination';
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
  onClose,
  onExpand,
}: {
  chat: MiniChatDescriptor;
  onClose: (chat: MiniChatDescriptor) => void;
  onExpand: (chat: MiniChatDescriptor) => void;
}) {
  const updateChat = useWebChatDockStore(state => state.updateChat);

  useEffect(() => {
    let cancelled = false;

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
        useSessionConversationStore.getState().updateConversation(chat.sessionId, hydrated);
        const context =
          hydrated.sessionContext && typeof hydrated.sessionContext === 'object'
            ? (hydrated.sessionContext as Record<string, unknown>)
            : null;
        const taskId =
          (typeof hydrated.taskId === 'string' && hydrated.taskId.trim()) ||
          (typeof context?.taskId === 'string' && context.taskId.trim()) ||
          chat.taskId ||
          null;
        const ticketLabel =
          (typeof context?.ticketId === 'string' && context.ticketId.trim()) ||
          chat.ticketLabel ||
          null;
        const nextTitle = resolveMiniChatTitle(hydrated.title, hydrated.sessionContext, { taskId });
        updateChat(chat.sessionId, {
          agentId: hydrated.agentId?.trim() || chat.agentId,
          title: nextTitle.title,
          hasExplicitTitle: nextTitle.hasExplicitTitle,
          taskId,
          ticketLabel,
          participants: participantsFromSession({
            agentId: hydrated.agentId?.trim() || chat.agentId,
            agentName: hydrated.agentName?.trim() || chat.participants[0]?.name,
            sessionContext: hydrated.sessionContext,
            existing: chat.participants,
          }),
        });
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
  }, [chat.agentId, chat.sessionId, chat.workspaceId, updateChat]);

  return (
    <article
      className="aglit-web-mini-chat aglit-remote-chat-light-theme pointer-events-auto flex h-[min(480px,calc(100dvh-96px))] w-[360px] shrink-0 flex-col overflow-hidden rounded-[4px] border border-neutral-200 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.18)]"
      aria-label={chat.title || 'Open chat'}
    >
      <CompactChatHeader chat={chat} density="mini" onExpand={onExpand} onClose={onClose} />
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
    </article>
  );
}

export function WebChatDock({ chats, onClose, onExpand }: WebChatDockProps) {
  if (chats.length === 0) {
    return null;
  }

  return (
    <section
      className="aglit-web-chat-dock pointer-events-none fixed inset-x-0 bottom-0 z-40 hidden max-w-full items-end justify-end gap-2 overflow-x-auto p-2 min-[900px]:flex"
      aria-label="Open chats"
    >
      {chats.map(chat => (
        <MiniChat key={chat.sessionId} chat={chat} onClose={onClose} onExpand={onExpand} />
      ))}
    </section>
  );
}
