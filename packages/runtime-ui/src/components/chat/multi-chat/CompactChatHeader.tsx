import { useState, type KeyboardEvent } from 'react';

import { CircleAlert, Maximize2, Minimize2, Settings, X } from 'lucide-react';

import { usePersistedTaskMetadata } from '../../../hooks/usePersistedTaskTitle';
import { useTaskProjectChat } from '../../../hooks/useTaskProjectChat';
import {
  type MiniChatDescriptor,
  type MiniChatParticipant,
} from '../../../stores/webChatDockStore';
import { ChatParticipantAvatar } from '../shared/ChatParticipantAvatar';
import { ChatGroupAvatar } from '../shared/ChatGroupAvatar';
import { ChatHeaderStar } from '../shared/ChatHeaderStar';
import { HoverScrollTitle } from '../shared/HoverScrollTitle';
import { ProjectHeaderIcon } from '../shared/ProjectHeaderIcon';
import { TaskHeaderIcon } from '../shared/TaskHeaderIcon';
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { data: persistedTaskMetadata } = usePersistedTaskMetadata({
    taskId: chat.taskId,
    sessionId: chat.sessionId,
    agentId: chat.agentId,
    deviceId: chat.deviceId,
  });
  const employeeName =
    chat.participants.find(participant => participant.id === chat.agentId)?.name?.trim() || '';
  const project = persistedTaskMetadata?.project;
  const taskIcon = persistedTaskMetadata?.icon;
  const { openProject, pending: projectPending } = useTaskProjectChat({
    project,
    deviceId: chat.deviceId,
    agentId: chat.agentId,
  });
  const title =
    persistedTaskMetadata?.title?.trim() || chat.title.trim() || employeeName || 'Assistant';
  const ticketLabel =
    persistedTaskMetadata?.ticketLabel || chat.ticketLabel?.trim() || chat.taskId?.trim() || '';
  const requesterEmail =
    persistedTaskMetadata?.requestedByEmail || chat.requestedByEmail?.trim().toLowerCase() || '';
  const fixedMetaLabel = [ticketLabel, employeeName].filter(Boolean).join(' • ');
  const hasMetaLabel = Boolean(fixedMetaLabel || requesterEmail);
  const isMini = density === 'mini';
  const isMinimizedBar = Boolean(onRestore) && !onExpand && !onMinimize;
  const showAttention = isMinimizedBar && attention !== null;
  const showActivity = isMinimizedBar && active && !showAttention;
  const buttonClassName = `inline-flex ${isMini ? 'h-6 w-6' : 'h-8 w-8'} items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 ${
    showAttention
      ? 'text-neutral-300 hover:bg-white/10 hover:text-white focus-visible:ring-white/40'
      : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-950 focus-visible:ring-neutral-900/20'
  }`;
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
        <div className="flex min-w-0 items-center gap-1.5">
          {attention === 'approval' || attention === 'input' ? (
            <CircleAlert
              className={`h-4 w-4 shrink-0 ${showAttention ? 'text-white' : 'text-amber-600'}`}
              role="img"
              aria-label={ATTENTION_LABELS[attention]}
            />
          ) : null}
          <div className="min-w-0 flex-1">
            {showAttention ? (
              <>
                <span className="block truncate text-xs font-semibold leading-tight text-white">
                  {ATTENTION_LABELS[attention]}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-[10px] font-medium leading-tight text-neutral-300">
                  {project?.isSelf ? (
                    <ProjectHeaderIcon project={project} />
                  ) : taskIcon ? (
                    <TaskHeaderIcon icon={taskIcon} />
                  ) : null}
                  <HoverScrollTitle>{title}</HoverScrollTitle>
                </span>
              </>
            ) : isMinimizedBar ? (
              <span
                className={`flex min-w-0 items-center gap-1.5 font-semibold text-neutral-950 ${
                  isMini ? 'text-sm leading-tight' : 'text-sm'
                }`}
                title={title || undefined}
              >
                {project?.isSelf ? (
                  <ProjectHeaderIcon project={project} />
                ) : taskIcon ? (
                  <TaskHeaderIcon icon={taskIcon} />
                ) : null}
                <HoverScrollTitle>{title}</HoverScrollTitle>
              </span>
            ) : (
              <MiniChatSettingsPopover
                open={settingsOpen}
                onOpenChange={setSettingsOpen}
                chat={{ ...chat, title }}
                buttonClassName={`flex max-w-full min-w-0 items-center gap-1.5 rounded-sm text-left font-semibold text-neutral-950 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20 ${
                  isMini ? 'text-sm leading-tight' : 'text-sm'
                }`}
              >
                {project?.isSelf ? (
                  <ProjectHeaderIcon project={project} />
                ) : taskIcon ? (
                  <TaskHeaderIcon icon={taskIcon} />
                ) : null}
                <HoverScrollTitle>{title}</HoverScrollTitle>
              </MiniChatSettingsPopover>
            )}
          </div>
        </div>
        {hasMetaLabel && !isMinimizedBar ? (
          <span
            className={`flex min-w-0 items-center font-medium ${showAttention ? 'text-neutral-300' : 'text-neutral-500'} ${
              isMini ? 'text-[11px] leading-tight' : 'text-[11px]'
            }`}
          >
            {project && !project.isSelf && ticketLabel ? (
              <span className="mr-1.5 inline-flex shrink-0">
                <ProjectHeaderIcon
                  project={project}
                  onOpen={openProject}
                  pending={projectPending}
                />
              </span>
            ) : null}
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
      {!isMinimizedBar ? (
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className={buttonClassName}
          aria-label="Open chat settings"
          title="Chat settings"
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
        >
          <Settings className={iconClassName} aria-hidden="true" />
        </button>
      ) : null}
      {!isMinimizedBar ? (
        <ChatHeaderStar
          title={title}
          deviceId={chat.deviceId}
          agentId={chat.agentId}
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
    </header>
  );
}
