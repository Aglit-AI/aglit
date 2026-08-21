import { Maximize2, User, X } from 'lucide-react';

import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { ChatDialog } from '../dialog/ChatDialog';

export const MAX_MINI_CHATS = 5;
export const MIN_FLOATING_CHAT_VIEWPORT_WIDTH = 900;

export type MiniChatParticipant = {
  id: string;
  name: string;
  imageUrl?: string | null;
};

export type MiniChatDescriptor = {
  sessionId: string;
  agentId: string;
  title: string;
  participants: MiniChatParticipant[];
};

type WebChatDockProps = {
  chats: MiniChatDescriptor[];
  workspaceId?: string | null;
  deviceId?: string | null;
  onClose: (sessionId: string) => void;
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

export function WebChatDock({ chats, workspaceId, deviceId, onClose, onExpand }: WebChatDockProps) {
  if (chats.length === 0) {
    return null;
  }

  return (
    <section
      className="aglit-web-chat-dock pointer-events-none fixed bottom-0 left-0 z-40 flex max-w-full items-end gap-3 overflow-x-auto px-3 pb-3 sm:px-5 sm:pb-5"
      aria-label="Open chats"
    >
      {chats.map(chat => (
        <article
          key={chat.sessionId}
          className="aglit-web-mini-chat aglit-remote-chat-light-theme pointer-events-auto flex h-[min(520px,calc(100dvh-96px))] w-[min(360px,calc(100vw-24px))] shrink-0 flex-col overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-[0_18px_60px_rgba(0,0,0,0.20)]"
          aria-label={chat.title}
        >
          <header className="flex h-14 shrink-0 items-center gap-3 border-b border-neutral-200 bg-white px-3">
            <ParticipantStack participants={chat.participants} />
            <button
              type="button"
              onClick={() => onExpand(chat)}
              className="min-w-0 flex-1 text-left"
              title={chat.title}
              aria-label={`Expand ${chat.title}`}
            >
              <span className="block truncate text-sm font-semibold text-neutral-950">
                {chat.title}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onExpand(chat)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
              aria-label={`Expand ${chat.title}`}
              title="Expand chat"
            >
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onClose(chat.sessionId)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
              aria-label={`Close ${chat.title}`}
              title="Close chat"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </header>
          <div className="min-h-0 flex-1 bg-white">
            <ChatDialog
              isOpen={true}
              onClose={() => onClose(chat.sessionId)}
              agentId={chat.agentId}
              workspaceId={workspaceId}
              deviceId={deviceId}
              sessionId={chat.sessionId}
              initialSession={
                useSessionConversationStore.getState().getConversation(chat.sessionId) ?? undefined
              }
              suppressConversationLoadingState={true}
              mode="text"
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
      ))}
    </section>
  );
}
