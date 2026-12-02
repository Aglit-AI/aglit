import React from 'react';
import { ChatStatusBadge, chatStatusFromLabel } from '../../shared/ChatStatusBadge';
import { ChatTaskIdPill } from '../shared/ChatTaskIdPill';

type ChatSearchResultRowProps = {
  title: string;
  taskLabel?: string;
  attentionLabel?: string | null;
  preview: React.ReactNode;
  unread?: boolean;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  trailing?: React.ReactNode;
};

/** One chat search result: task ID, title, status and the matching text. */
export function ChatSearchResultRow({
  title,
  taskLabel,
  attentionLabel,
  preview,
  unread = false,
  onClick,
  trailing,
}: ChatSearchResultRowProps) {
  return (
    <div className="flex items-center">
      <button
        type="button"
        data-testid="recent-conversation-row"
        onClick={onClick}
        className="group relative min-w-0 flex-1 rounded-lg px-3 py-2 text-left no-underline transition-all hover:bg-neutral-100"
      >
        <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          {taskLabel ? <ChatTaskIdPill ticketId={taskLabel} /> : null}
          <span className={`min-w-0 flex-1 truncate text-sm text-neutral-950 ${unread ? 'font-bold' : 'font-medium'}`}>
            {title}
          </span>
          {chatStatusFromLabel(attentionLabel) ? <ChatStatusBadge status={chatStatusFromLabel(attentionLabel)!} /> : null}
        </span>
        <span className="mt-0.5 block min-w-0 truncate text-xs text-neutral-600">{preview}</span>
        </span>
      </button>
      {trailing}
    </div>
  );
}
