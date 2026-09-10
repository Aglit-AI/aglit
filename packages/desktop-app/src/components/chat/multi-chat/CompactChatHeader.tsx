import type { KeyboardEvent } from 'react';

import { Maximize2, Minimize2, User, X } from 'lucide-react';

import { usePersistedTaskMetadata } from '../../../hooks/usePersistedTaskTitle';
import {
  type MiniChatDescriptor,
  type MiniChatParticipant,
} from '../../../stores/webChatDockStore';
import { ActiveChatIndicator } from './ActiveChatIndicator';
import { MiniChatSettingsPopover } from './MiniChatSettingsPopover';

function ParticipantStack({
  participants,
  density,
  inverted = false,
}: {
  participants: MiniChatParticipant[];
  density: CompactChatHeaderDensity;
  inverted?: boolean;
}) {
  const isMini = density === 'mini';

  return (
    <div className="flex max-w-[45%] shrink-0 items-center -space-x-2 overflow-x-auto py-1" aria-label="Chat participants">
      {participants.map(participant => (
        <span
          key={participant.id}
          className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full border-2 bg-neutral-900 font-semibold uppercase text-white ${
            isMini ? 'h-6 w-6 text-[9px]' : 'h-8 w-8 text-[11px]'
          } ${inverted ? 'border-neutral-700' : 'border-white'}`}
          title={participant.name}
          aria-label={participant.name}
          role="img"
          tabIndex={0}
        >
          {participant.imageUrl ? (
            <img
              src={participant.imageUrl}
              alt={participant.name}
              className="h-full w-full object-cover"
            />
          ) : participant.name.trim() ? (
            participant.name.trim().split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase()
          ) : (
            <User className={isMini ? 'h-3 w-3' : 'h-4 w-4'} aria-hidden="true" />
          )}
        </span>
      ))}
    </div>
  );
}

type CompactChatHeaderDensity = 'default' | 'mini';
export type MiniChatAttention = 'approval' | 'input' | 'reply' | null;

const ATTENTION_LABELS: Record<Exclude<MiniChatAttention, null>, string> = {
  approval: 'Approval needed',
  input: 'Input needed',
  reply: 'New reply',
};

type CompactChatHeaderProps = {
  chat: MiniChatDescriptor;
  density?: CompactChatHeaderDensity;
  attention?: MiniChatAttention;
  active?: boolean;
  onExpand?: (chat: MiniChatDescriptor) => void;
  onMinimize?: (chat: MiniChatDescriptor) => void;
  onRestore?: (chat: MiniChatDescriptor) => void;
  onClose?: (chat: MiniChatDescriptor) => void;
};

export function CompactChatHeader({
  chat,
  density = 'default',
  attention = null,
  active = false,
  onExpand,
  onMinimize,
  onRestore,
  onClose,
}: CompactChatHeaderProps) {
  const { data: persistedTaskMetadata } = usePersistedTaskMetadata({
    taskId: chat.taskId,
    sessionId: chat.sessionId,
    agentId: chat.agentId,
    workspaceId: chat.workspaceId,
    deviceId: chat.deviceId,
  });
  const employeeName = chat.participants.find(participant => participant.id === chat.agentId)?.name?.trim() || '';
  const title = chat.title.trim() || employeeName || 'Assistant';
  const ticketLabel =
    persistedTaskMetadata?.ticketLabel || chat.ticketLabel?.trim() || chat.taskId?.trim() || '';
  const requesterEmail =
    persistedTaskMetadata?.requestedByEmail || chat.requestedByEmail?.trim().toLowerCase() || '';
  const fixedMetaLabel = [ticketLabel, employeeName].filter(Boolean).join(' • ');
  const hasMetaLabel = Boolean(fixedMetaLabel || requesterEmail);
  const isMini = density === 'mini';
  const isMinimizedBar = Boolean(onRestore) && !onExpand && !onMinimize;
  const showAttention = isMinimizedBar && attention !== null;
  const showActivity = active && !showAttention;
  const buttonClassName = isMini
    ? `inline-flex h-6 w-6 items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 ${
        showAttention
          ? 'text-neutral-300 hover:bg-white/10 hover:text-white focus-visible:ring-white/40'
          : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-950 focus-visible:ring-neutral-900/20'
      }`
    : 'inline-flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20';
  const iconClassName = isMini ? 'h-3.5 w-3.5' : 'h-4 w-4';

  return (
    <header
      className={`flex shrink-0 items-center border-b transition-colors ${
        isMini ? 'h-11 gap-2 px-2' : 'h-14 gap-3 px-3'
      } ${isMinimizedBar ? 'cursor-pointer' : ''} ${
        showAttention
          ? 'border-neutral-950 bg-neutral-950 text-white'
          : 'border-neutral-200 bg-white'
      }`}
      aria-live={showAttention ? 'polite' : undefined}
      aria-atomic={showAttention ? true : undefined}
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
      <ParticipantStack
        participants={chat.participants}
        density={density}
        inverted={showAttention}
      />
      <div className="min-w-0 flex-1 text-left">
        {showAttention ? (
          <>
            <span className="block truncate text-xs font-semibold leading-tight text-white">
              {ATTENTION_LABELS[attention]}
            </span>
            <span className="block truncate text-[10px] font-medium leading-tight text-neutral-300">
              {title}
            </span>
          </>
        ) : (
          <span
            className={`block truncate font-semibold text-neutral-950 ${
              isMini ? 'text-sm leading-tight' : 'text-sm'
            }`}
            title={title || undefined}
          >
            {title}
          </span>
        )}
        {hasMetaLabel && !isMinimizedBar ? (
          <span
            className={`flex min-w-0 items-center font-medium text-neutral-500 ${
              isMini ? 'text-[11px] leading-tight' : 'text-[11px]'
            }`}
          >
            {fixedMetaLabel ? <span className="shrink-0">{fixedMetaLabel}</span> : null}
            {fixedMetaLabel && requesterEmail ? (
              <span className="shrink-0 px-1" aria-hidden="true">
                •
              </span>
            ) : null}
            {requesterEmail ? (
              <span className="min-w-0 truncate" title={requesterEmail}>
                {requesterEmail}
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      {showActivity ? <ActiveChatIndicator label={`${title} is active`} /> : null}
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
      {onClose ? (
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
      ) : null}
    </header>
  );
}
