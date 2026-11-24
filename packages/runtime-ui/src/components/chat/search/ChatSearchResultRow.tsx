import React from 'react';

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
          {taskLabel ? (
            <span className="aglit-chat-header-task-id shrink-0 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-neutral-600">
              {taskLabel}
            </span>
          ) : null}
          <span className={`min-w-0 flex-1 truncate text-sm text-neutral-950 ${unread ? 'font-bold' : 'font-medium'}`}>
            {title}
          </span>
          {attentionLabel ? (
            <span
              role="status"
              data-attention="input"
              className="aglit-chat-attention-pill inline-flex shrink-0 items-center rounded-full bg-neutral-900/[0.08] px-2 py-1 text-[11px] font-semibold leading-none text-neutral-900"
            >
              {attentionLabel}
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 block min-w-0 truncate text-xs text-neutral-600">{preview}</span>
        </span>
      </button>
      {trailing}
    </div>
  );
}
