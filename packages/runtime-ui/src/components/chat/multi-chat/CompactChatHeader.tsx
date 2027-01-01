import { type KeyboardEvent } from 'react';

import { ChevronLeft, Settings, Maximize2, Minimize2, X } from 'lucide-react';

import { usePersistedTaskMetadata } from '../../../hooks/usePersistedTaskTitle';
import { formatTaskConversationTitle } from '../../../utils/conversationDisplayTitle';
import {
  type MiniChatDescriptor,
} from '../../../stores/webChatDockStore';
import { ChatHeaderStar } from '../shared/ChatHeaderStar';
import { ChatTaskIdPill } from '../shared/ChatTaskIdPill';
import { HoverScrollTitle } from '../shared/HoverScrollTitle';
import { TaskHeaderIcon } from '../shared/TaskHeaderIcon';
import { ChatEmployeePicker } from './ChatEmployeePicker';
import { ActiveChatIndicator } from './ActiveChatIndicator';
import { ChatStatusBadge } from '../../shared/ChatStatusBadge';
import { useChatSettingsStore } from '../dialog/chatSettingsStore';

type CompactChatHeaderDensity = 'default' | 'mini';
export type MiniChatAttention = 'approval' | 'input' | 'reply' | null;

type CompactChatHeaderProps = {
  chat: MiniChatDescriptor;
  onNewRecipient?: (next: MiniChatDescriptor) => void;
  settingsId?: string | null;
  modelPicker?: import('../shared/ChatModelPicker').ChatModelPickerProps;
  defaultStarred?: boolean;
  density?: CompactChatHeaderDensity;
  attention?: MiniChatAttention;
  loadTaskMetadata?: boolean;
  active?: boolean;
  onExpand?: (chat: MiniChatDescriptor) => void;
  onMinimize?: (chat: MiniChatDescriptor) => void;
  onRestore?: (chat: MiniChatDescriptor) => void;
  onClose?: (chat: MiniChatDescriptor) => void;
  /** Phones: a back button before the title that returns to the previous page. */
  onBack?: (chat: MiniChatDescriptor) => void;
};

export function CompactChatHeader({
  chat,
  defaultStarred,
  onNewRecipient,
  modelPicker,
  settingsId,
  density = 'default',
  attention = null,
  loadTaskMetadata = true,
  active = false,
  onExpand,
  onMinimize,
  onRestore,
  onClose,
  onBack,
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
    persistedTaskMetadata?.ticketLabel || chat.ticketLabel?.trim() || '';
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
  const canChooseEmployee = (isMini || Boolean(onNewRecipient)) && !ticketLabel && !chat.taskId && !chat.hasExplicitTitle &&
    (chat.isNewWindow || title === employeeName);
  const showDetailsHeader = !isMinimizedBar && !showAttention;

  return (
    <header
      className={`${isMini ? 'aglit-mini-chat-header' : 'aglit-expanded-chat-header'} relative flex shrink-0 items-center border-b transition-colors ${
        isMini ? 'h-11 gap-2 pl-3.5 pr-2' : 'h-14 gap-3 px-3'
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
      {onBack && !isMinimizedBar ? (
        <button type="button" onClick={() => onBack(chat)} aria-label="Back" title="Back"
          className={`aglit-chat-header-back -ml-1.5 -mr-1 ${buttonClassName}`}>
          <ChevronLeft className={isMini ? 'h-4 w-4' : 'h-5 w-5'} aria-hidden="true" />
        </button>
      ) : null}
      <div className="min-w-0 flex-1 text-left">
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="min-w-0 flex-1">
            {isMinimizedBar ? (
              <span
                className={`flex min-w-0 items-center gap-1.5 font-semibold ${showDarkAttention ? 'text-white' : 'text-neutral-950'} ${
                  isMini ? 'text-sm leading-tight' : 'text-sm'
                }`}
                title={title || undefined}
              >
                {ticketLabel ? <ChatTaskIdPill ticketId={ticketLabel} /> : null}
                {taskIcon ? (
                  <TaskHeaderIcon icon={taskIcon} />
                ) : null}
                <HoverScrollTitle>{title}</HoverScrollTitle>
              </span>
            ) : canChooseEmployee ? (
              <ChatEmployeePicker modelPicker={modelPicker} onCreated={onNewRecipient} chat={chat} name={employeeName || 'Choose employee'} onSettings={settingsId ? undefined : () => openSettings(chat.sessionId, 'settings')} />
            ) : (
              <button type="button" disabled={!chat.sessionId} onClick={() => openSettings(chat.sessionId, 'settings')}
                title="Chat settings"
                className={`aglit-chat-header-title-button flex max-w-full min-w-0 items-center gap-1.5 rounded-md text-left font-semibold ${showDarkAttention ? 'text-white' : 'text-neutral-950'} ${isMini ? 'text-sm leading-tight' : 'text-sm'}`}>
                {ticketLabel && showDetailsHeader ? (
                  <ChatTaskIdPill ticketId={ticketLabel} />
                ) : null}
                {taskIcon ? (
                  <TaskHeaderIcon icon={taskIcon} />
                ) : null}
                <HoverScrollTitle>{title}</HoverScrollTitle>
              </button>
            )}
          </div>
        </div>
        {hasMetaLabel && !isMinimizedBar && !showDetailsHeader ? (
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
      {attention && attention !== 'reply' ? (
        <ChatStatusBadge status={attention} inverted={showDarkAttention} />
      ) : null}
      {settingsId && !isMinimizedBar && (
        <button type="button" title="Chat settings" aria-label="Chat settings"
          className={buttonClassName} onClick={() => openSettings(settingsId, 'settings')}>
          <Settings className={iconClassName} aria-hidden="true" />
        </button>
      )}
      {showActivity ? <ActiveChatIndicator label={`${title} is active`} /> : null}
      <div className={isMini ? 'aglit-mini-chat-controls' : 'contents'}>
      {!isMinimizedBar && chat.sessionId ? (
        <ChatHeaderStar
          defaultStarred={defaultStarred}
          inverted={showDarkAttention}
          title={title}
          deviceId={chat.deviceId}
          employeeId={chat.employeeId}
          sessionId={chat.sessionId}
        />
      ) : null}
      <div className={isMini ? 'aglit-mini-chat-actions' : 'contents'}>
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
      </div>
    </header>
  );
}
