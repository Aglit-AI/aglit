import type { KeyboardEvent } from 'react';
import { Maximize2, Minimize2, User, X } from 'lucide-react';

import {
  type MiniChatDescriptor,
  type MiniChatParticipant,
} from '../../../stores/webChatDockStore';
import { MiniChatSettingsPopover } from './MiniChatSettingsPopover';

function ParticipantStack({
  participants,
  density,
}: {
  participants: MiniChatParticipant[];
  density: CompactChatHeaderDensity;
}) {
  const visibleParticipants = participants.slice(0, 3);
  const isMini = density === 'mini';

  return (
    <div className="flex shrink-0 items-center -space-x-2" aria-label="Chat participants">
      {visibleParticipants.map(participant => (
        <span
          key={participant.id}
          className={`relative flex items-center justify-center overflow-hidden rounded-full border-2 border-white bg-neutral-900 font-semibold uppercase text-white ${
            isMini ? 'h-6 w-6 text-[9px]' : 'h-8 w-8 text-[11px]'
          }`}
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
            <User className={isMini ? 'h-3 w-3' : 'h-4 w-4'} aria-hidden="true" />
          )}
        </span>
      ))}
    </div>
  );
}

type CompactChatHeaderDensity = 'default' | 'mini';

type CompactChatHeaderProps = {
  chat: MiniChatDescriptor;
  density?: CompactChatHeaderDensity;
  onExpand?: (chat: MiniChatDescriptor) => void;
  onMinimize?: (chat: MiniChatDescriptor) => void;
  onRestore?: (chat: MiniChatDescriptor) => void;
  onClose: (chat: MiniChatDescriptor) => void;
};

export function CompactChatHeader({
  chat,
  density = 'default',
  onExpand,
  onMinimize,
  onRestore,
  onClose,
}: CompactChatHeaderProps) {
  const title = chat.title.trim() || 'Chat';
  const ticketLabel = chat.ticketLabel?.trim() || chat.taskId?.trim() || '';
  const isMini = density === 'mini';
  const isMinimizedBar = Boolean(onRestore) && !onExpand && !onMinimize;
  const buttonClassName = isMini
    ? 'inline-flex h-6 w-6 items-center justify-center rounded-full text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20'
    : 'inline-flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20';
  const iconClassName = isMini ? 'h-3.5 w-3.5' : 'h-4 w-4';

  return (
    <header
      className={`flex shrink-0 items-center border-b border-neutral-200 bg-white ${
        isMini ? 'h-11 gap-2 px-2' : 'h-14 gap-3 px-3'
      } ${isMinimizedBar ? 'cursor-pointer' : ''}`}
      {...(isMinimizedBar
        ? {
            role: 'button' as const,
            tabIndex: 0,
            'aria-label': title ? `Restore ${title}` : 'Restore chat',
            onClick: () => onRestore?.(chat),
            onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onRestore?.(chat);
              }
            },
          }
        : {})}
    >
      <ParticipantStack participants={chat.participants} density={density} />
      <div className="min-w-0 flex-1 text-left">
        <span
          className={`block truncate font-semibold text-neutral-950 ${
            isMini ? 'text-sm leading-tight' : 'text-sm'
          }`}
          title={title || undefined}
        >
          {title}
        </span>
        {ticketLabel && !isMinimizedBar ? (
          <span
            className={`block truncate font-medium text-neutral-500 ${
              isMini ? 'text-[11px] leading-tight' : 'text-[11px]'
            }`}
          >
            Task {ticketLabel}
          </span>
        ) : null}
      </div>
      {isMinimizedBar ? null : (
        <MiniChatSettingsPopover
          chat={chat}
          isMini={isMini}
          buttonClassName={buttonClassName}
          iconClassName={iconClassName}
        />
      )}
      {onExpand ? (
        <button
          type="button"
          onClick={() => onExpand(chat)}
          className={buttonClassName}
          aria-label={title ? `Expand ${title}` : 'Expand chat'}
          title="Expand chat"
        >
          <Maximize2 className={iconClassName} aria-hidden="true" />
        </button>
      ) : null}
      {onMinimize ? (
        <button
          type="button"
          onClick={() => onMinimize(chat)}
          className={buttonClassName}
          aria-label={title ? `Minimize ${title}` : 'Minimize chat'}
          title="Minimize chat"
        >
          {isMini ? (
            <span className="text-base font-semibold leading-none" aria-hidden="true">
              _
            </span>
          ) : (
            <Minimize2 className={iconClassName} aria-hidden="true" />
          )}
        </button>
      ) : null}
      <button
        type="button"
        onClick={event => {
          event.stopPropagation();
          onClose(chat);
        }}
        className={buttonClassName}
        aria-label={title ? `Close ${title}` : 'Close chat'}
        title="Close chat"
      >
        <X className={iconClassName} aria-hidden="true" />
      </button>
    </header>
  );
}
