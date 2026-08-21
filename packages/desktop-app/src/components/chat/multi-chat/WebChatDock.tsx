import { useEffect } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { Maximize2, User, X } from 'lucide-react';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { INITIAL_SESSION_HISTORY_PAGE_SIZE } from '../../../constants/sessionHistoryPagination';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import {
  type MiniChatDescriptor,
  type MiniChatParticipant,
  resolveExplicitMiniChatTitle,
  useWebChatDockStore,
} from '../../../stores/webChatDockStore';
import { ChatDialog } from '../dialog/ChatDialog';

export const MIN_FLOATING_CHAT_VIEWPORT_WIDTH = 900;

type WebChatDockProps = {
  chats: MiniChatDescriptor[];
  onClose: (chat: MiniChatDescriptor) => void;
  onExpand: (chat: MiniChatDescriptor) => void;
};

function ParticipantStack({ participants }: { participants: MiniChatParticipant[] }) {
  const visibleParticipants = participants.slice(0, 3);

  return (
    <div className="flex shrink-0 items-center -space-x-2" aria-label="Chat participants">
      {visibleParticipants.map(participant => (
        <span
          key={participant.id}
          className="relative flex h-8 w-8 items-center justify-center overflow-hidden rounded-full border-2 border-white bg-neutral-900 text-[11px] font-semibold uppercase text-white"
          title={participant.name}
        >
          {participant.imageUrl ? (
            <img
              src={participant.imageUrl}
              alt={participant.name}
              className="h-full w-full object-cover"
            />
          ) : participant.name.trim() ? (
            participant.name.trim().slice(0, 2)
          ) : (
            <User className="h-4 w-4" aria-hidden="true" />
          )}
        </span>
      ))}
    </div>
  );
}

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
        const explicitTitle = resolveExplicitMiniChatTitle(hydrated.title, hydrated.sessionContext);
        updateChat(chat.sessionId, {
          agentId: hydrated.agentId?.trim() || chat.agentId,
          title: explicitTitle,
          hasExplicitTitle: Boolean(explicitTitle),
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
      className="aglit-web-mini-chat aglit-remote-chat-light-theme pointer-events-auto flex h-[min(560px,calc(100dvh-88px))] w-[380px] shrink-0 flex-col overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-[0_20px_64px_rgba(15,23,42,0.22)]"
      aria-label={chat.title || 'Open chat'}
    >
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-neutral-200 bg-white px-3">
        <ParticipantStack participants={chat.participants} />
        <button
          type="button"
          onClick={() => onExpand(chat)}
          className="min-w-0 flex-1 text-left"
          title={chat.title || undefined}
          aria-label={chat.title ? `Expand ${chat.title}` : 'Expand chat'}
        >
          <span className="block truncate text-sm font-semibold text-neutral-950">
            {chat.title}
          </span>
          {chat.taskId ? (
            <span className="block truncate text-[11px] font-medium text-neutral-500">
              Task {chat.taskId}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => onExpand(chat)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
          aria-label={chat.title ? `Expand ${chat.title}` : 'Expand chat'}
          title="Expand chat"
        >
          <Maximize2 className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => onClose(chat)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
          aria-label={chat.title ? `Close ${chat.title}` : 'Close chat'}
          title="Close chat"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </header>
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
      className="aglit-web-chat-dock pointer-events-none fixed inset-x-0 bottom-0 z-40 hidden max-w-full items-end justify-end gap-3 overflow-x-auto p-3 min-[900px]:flex"
      aria-label="Open chats"
    >
      {chats.map(chat => (
        <MiniChat key={chat.sessionId} chat={chat} onClose={onClose} onExpand={onExpand} />
      ))}
    </section>
  );
}
