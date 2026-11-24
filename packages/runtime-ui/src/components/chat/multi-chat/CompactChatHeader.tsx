import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

import { ChevronDown, CircleAlert, Maximize2, Minimize2, Settings2, X } from 'lucide-react';

import { usePersistedTaskMetadata } from '../../../hooks/usePersistedTaskTitle';
import { formatTaskConversationTitle } from '../../../utils/conversationDisplayTitle';
import {
  type MiniChatDescriptor,
  type MiniChatParticipant,
} from '../../../stores/webChatDockStore';
import { ChatParticipantAvatar } from '../shared/ChatParticipantAvatar';
import { ChatGroupAvatar } from '../shared/ChatGroupAvatar';
import { ChatHeaderStar } from '../shared/ChatHeaderStar';
import { HoverScrollTitle } from '../shared/HoverScrollTitle';
import { TaskHeaderIcon } from '../shared/TaskHeaderIcon';
import { ActiveChatIndicator } from './ActiveChatIndicator';
import { useChatSettingsStore } from '../dialog/chatSettingsStore';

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

  if (participants.length > 1) {
    return <ChatGroupAvatar participants={participants} compact={isMini} inverted={inverted} />;
  }

  return (
    <div
      className="flex max-w-[45%] shrink-0 items-center -space-x-2 overflow-x-auto py-1"
      aria-label="Chat participants"
    >
      {participants.map(participant => (
        <ChatParticipantAvatar
          key={participant.id}
          name={participant.name}
          imageUrl={participant.imageUrl}
          compact={isMini}
          inverted={inverted}
        />
      ))}
    </div>
  );
}

type CompactChatHeaderDensity = 'default' | 'mini';
export type MiniChatAttention = 'approval' | 'input' | 'reply' | null;

const ATTENTION_LABELS: Record<Exclude<MiniChatAttention, 'reply' | null>, string> = {
  approval: 'Approval needed',
  input: 'Needs input',
};

type CompactChatHeaderProps = {
  chat: MiniChatDescriptor;
  density?: CompactChatHeaderDensity;
  attention?: MiniChatAttention;
  loadTaskMetadata?: boolean;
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
  loadTaskMetadata = true,
  active = false,
  onExpand,
  onMinimize,
  onRestore,
  onClose,
}: CompactChatHeaderProps) {
  const openSettings = useChatSettingsStore(state => state.openSettings);
  const { data: persistedTaskMetadata } = usePersistedTaskMetadata({
    enabled: loadTaskMetadata,
    taskId: chat.taskId,
    sessionId: chat.sessionId,
    employeeId: chat.employeeId,
    deviceId: chat.deviceId,
  });
  const employeeName =
    chat.participants.find(participant => participant.id === chat.employeeId)?.name?.trim() || '';
  const taskIcon = persistedTaskMetadata?.icon;
  const title = formatTaskConversationTitle(
    persistedTaskMetadata?.ticketLabel || chat.ticketLabel || '',
    persistedTaskMetadata?.title?.trim() || chat.title.trim()
  ) || employeeName || 'Assistant';
  const ticketLabel =
    persistedTaskMetadata?.ticketLabel || chat.ticketLabel?.trim() || chat.taskId?.trim() || '';
  const requesterEmail =
    persistedTaskMetadata?.requestedByEmail || chat.requestedByEmail?.trim().toLowerCase() || '';
  const fixedMetaLabel = [ticketLabel, employeeName].filter(Boolean).join(' • ');
  const hasMetaLabel = Boolean(fixedMetaLabel || requesterEmail);
  const isMini = density === 'mini';
  const isMinimizedBar = Boolean(onRestore) && !onExpand && !onMinimize;
  const showAttention = isMinimizedBar && attention !== null;
  const showDarkAttention = showAttention && attention !== 'input';
  const showActivity = isMinimizedBar && active && !showAttention;
  const buttonClassName = `inline-flex ${isMini ? 'h-6 w-6' : 'h-8 w-8'} items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 ${
    showDarkAttention
      ? 'text-neutral-300 hover:bg-white/10 hover:text-white focus-visible:ring-white/40'
      : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-950 focus-visible:ring-neutral-900/20'
  }`;
  const iconClassName = isMini ? 'h-3.5 w-3.5' : 'h-4 w-4';
  // The header shows the task ID, title and employee; the rest (requester,
  // everyone in the chat, chat settings) lives in a details dropdown that
  // opens on tap or click so it works the same on phones.
  const showDetailsHeader = !isMinimizedBar && !showAttention;
  const hasDetails = Boolean(ticketLabel || requesterEmail || chat.participants.length > 0 || chat.sessionId);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const headerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!detailsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && headerRef.current?.contains(event.target)) return;
      setDetailsOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setDetailsOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [detailsOpen]);

  return (
    <header
      ref={headerRef}
      className={`${isMini ? 'aglit-mini-chat-header' : ''} relative flex shrink-0 items-center border-b transition-colors ${
        isMini ? 'h-11 gap-2 px-2' : 'h-14 gap-3 px-3'
      } ${isMinimizedBar ? 'cursor-pointer' : ''} ${
        showDarkAttention
          ? 'border-neutral-950 bg-neutral-950 text-white'
          : showAttention
            ? 'border-neutral-200 bg-neutral-100 text-neutral-950'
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
              if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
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
        inverted={showDarkAttention}
      />
      <div className="min-w-0 flex-1 text-left">
        <div className="flex min-w-0 items-center gap-1.5">
          {attention === 'approval' || (attention === 'input' && !isMinimizedBar) ? (
            <CircleAlert
              className={`h-4 w-4 shrink-0 ${showAttention ? 'text-white' : 'text-amber-600'}`}
              role="img"
              aria-label={ATTENTION_LABELS[attention]}
            />
          ) : null}
          <div className="min-w-0 flex-1">
            {showAttention && attention !== 'reply' ? (
              <>
                <span className="block truncate text-xs font-semibold leading-tight">
                  {ATTENTION_LABELS[attention]}
                </span>
                <span className={`flex min-w-0 items-center gap-1.5 text-[10px] font-medium leading-tight ${showDarkAttention ? 'text-neutral-300' : 'text-neutral-600'}`}>
                  {taskIcon ? (
                    <TaskHeaderIcon icon={taskIcon} />
                  ) : null}
                  <HoverScrollTitle>{title}</HoverScrollTitle>
                </span>
              </>
            ) : isMinimizedBar ? (
              <span
                className={`flex min-w-0 items-center gap-1.5 font-semibold ${showDarkAttention ? 'text-white' : 'text-neutral-950'} ${
                  isMini ? 'text-sm leading-tight' : 'text-sm'
                }`}
                title={title || undefined}
              >
                {taskIcon ? (
                  <TaskHeaderIcon icon={taskIcon} />
                ) : null}
                <HoverScrollTitle>{title}</HoverScrollTitle>
              </span>
            ) : (
              <div className="flex min-w-0 items-center gap-1">
                {ticketLabel && showDetailsHeader ? (
                  <span className="aglit-chat-header-task-id shrink-0 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-neutral-600">
                    {ticketLabel}
                  </span>
                ) : null}
                <button type="button" disabled={!chat.sessionId} onClick={() => openSettings(chat.sessionId)}
                  className={`flex max-w-full min-w-0 items-center gap-1.5 rounded-sm text-left font-semibold ${showDarkAttention ? 'text-white' : 'text-neutral-950'} hover:underline ${isMini ? 'text-sm leading-tight' : 'text-sm'}`}>
                  {taskIcon ? (
                    <TaskHeaderIcon icon={taskIcon} />
                  ) : null}
                  <HoverScrollTitle>{title}</HoverScrollTitle>
                </button>
                {showDetailsHeader && hasDetails ? (
                  <button
                    type="button"
                    onClick={event => {
                      event.stopPropagation();
                      setDetailsOpen(open => !open);
                    }}
                    aria-expanded={detailsOpen}
                    aria-controls={detailsId}
                    aria-label={detailsOpen ? 'Hide chat details' : 'Show chat details'}
                    title="Chat details"
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
                  >
                    <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-200 ${detailsOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            )}
          </div>
        </div>
        {showDetailsHeader && employeeName ? (
          <span className={`block truncate font-medium text-neutral-500 ${isMini ? 'text-[11px] leading-tight' : 'text-[11px]'}`}>
            {employeeName}
          </span>
        ) : hasMetaLabel && !isMinimizedBar && !showDetailsHeader ? (
          <span
            className={`flex min-w-0 items-center font-medium ${showAttention ? 'text-neutral-300' : 'text-neutral-500'} ${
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
      <div className={isMini ? 'aglit-mini-chat-actions' : 'contents'}>
      {!isMinimizedBar && chat.sessionId ? (
        <ChatHeaderStar
          inverted={showDarkAttention}
          title={title}
          deviceId={chat.deviceId}
          employeeId={chat.employeeId}
          sessionId={chat.sessionId}
        />
      ) : null}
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
      </div>
      {showDetailsHeader && detailsOpen ? (
        <div
          id={detailsId}
          role="region"
          aria-label="Chat details"
          className="aglit-chat-header-details aglit-motion-pop absolute left-2 right-2 top-full z-40 mt-1 grid gap-2 rounded-xl border border-neutral-200 bg-white p-3 text-xs text-neutral-700 shadow-lg"
          onClick={event => event.stopPropagation()}
        >
          {ticketLabel ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-neutral-500">Task</span>
              <span className="truncate font-medium text-neutral-950">{ticketLabel}</span>
            </div>
          ) : null}
          {requesterEmail ? (
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-neutral-500">Requested by</span>
              <span className="min-w-0 truncate font-medium text-neutral-950" title={requesterEmail}>{requesterEmail}</span>
            </div>
          ) : null}
          {chat.participants.length > 0 ? (
            <div className="grid gap-1.5">
              <span className="text-neutral-500">In this chat</span>
              <ul className="grid gap-1">
                {chat.participants.map(participant => (
                  <li key={participant.id} className="flex min-w-0 items-center gap-2">
                    <ChatParticipantAvatar name={participant.name} imageUrl={participant.imageUrl} compact />
                    <span className="truncate font-medium text-neutral-950">{participant.name}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {chat.sessionId ? (
            <button
              type="button"
              onClick={() => {
                setDetailsOpen(false);
                openSettings(chat.sessionId);
              }}
              className="mt-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-2 font-medium text-neutral-950 transition hover:bg-neutral-100"
            >
              <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
              Rename and chat settings
            </button>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
