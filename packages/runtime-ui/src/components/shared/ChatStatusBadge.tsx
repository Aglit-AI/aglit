import { CircleAlert } from 'lucide-react';

/** What a chat is waiting on, shown the same way in chat headers, recent chats, search and Notifications. */
export type ChatStatus = 'input' | 'approval' | 'stuck' | 'review' | 'running' | 'completed';

export const CHAT_STATUS_LABELS: Record<ChatStatus, string> = {
  input: 'Needs input',
  approval: 'Approval needed',
  stuck: 'Stuck',
  review: 'Ready for review',
  running: 'Running',
  completed: 'Completed',
};

/** Maps the older text labels ('Needs input', 'Approval needed') to a status. */
export function chatStatusFromLabel(label: string | null | undefined): ChatStatus | null {
  if (!label) return null;
  if (label === CHAT_STATUS_LABELS.approval) return 'approval';
  if (label === CHAT_STATUS_LABELS.input) return 'input';
  return null;
}

/**
 * The standard chat status pill. `inverted` is for dark surfaces (an attention
 * header); dark mode is handled by `.aglit-chat-attention-pill` in aglit-brand.css.
 */
export function ChatStatusBadge({ status, inverted = false, className = '' }: {
  status: ChatStatus; inverted?: boolean; className?: string;
}) {
  return <span role="status" data-attention={status}
    className={`aglit-chat-attention-pill inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold leading-none ${
      inverted ? 'bg-white/15 text-white' : 'bg-neutral-900/[0.08] text-neutral-900'} ${className}`}>
    {status === 'approval' || status === 'stuck' ? <CircleAlert className="h-3 w-3" aria-hidden="true" /> : null}
    {CHAT_STATUS_LABELS[status]}
  </span>;
}
