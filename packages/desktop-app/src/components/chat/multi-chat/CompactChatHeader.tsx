import { Maximize2, Minimize2, User, X } from 'lucide-react';

import {
  type MiniChatDescriptor,
  type MiniChatParticipant,
} from '../../../stores/webChatDockStore';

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

type CompactChatHeaderProps = {
  chat: MiniChatDescriptor;
  onExpand?: (chat: MiniChatDescriptor) => void;
  onMinimize?: (chat: MiniChatDescriptor) => void;
  onClose: (chat: MiniChatDescriptor) => void;
};

export function CompactChatHeader({ chat, onExpand, onMinimize, onClose }: CompactChatHeaderProps) {
  const title = chat.title.trim();
  const ticketLabel = chat.ticketLabel?.trim() || chat.taskId?.trim() || '';

  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-neutral-200 bg-white px-3">
      <ParticipantStack participants={chat.participants} />
      <div className="min-w-0 flex-1 text-left">
        <span
          className="block truncate text-sm font-semibold text-neutral-950"
          title={title || undefined}
        >
          {title}
        </span>
        {ticketLabel ? (
          <span className="block truncate text-[11px] font-medium text-neutral-500">
            Task {ticketLabel}
          </span>
        ) : null}
      </div>
      {onExpand ? (
        <button
          type="button"
          onClick={() => onExpand(chat)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
          aria-label={title ? `Expand ${title}` : 'Expand chat'}
          title="Expand chat"
        >
          <Maximize2 className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
      {onMinimize ? (
        <button
          type="button"
          onClick={() => onMinimize(chat)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
          aria-label={title ? `Minimize ${title}` : 'Minimize chat'}
          title="Minimize chat"
        >
          <Minimize2 className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => onClose(chat)}
        className="inline-flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
        aria-label={title ? `Close ${title}` : 'Close chat'}
        title="Close chat"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </header>
  );
}
