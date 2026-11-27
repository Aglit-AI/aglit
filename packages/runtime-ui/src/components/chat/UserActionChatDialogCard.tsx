import type { ReactNode } from 'react';
import { MessageCircle, ShieldCheck } from 'lucide-react';

export function ChatInputNeededNotice() {
  return (
    <div role="status" className="inline-flex max-w-full items-center gap-2 rounded-xl border border-black bg-black px-3 py-2 text-xs font-semibold text-white">
      <MessageCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      Your input is needed
    </div>
  );
}

export type UserActionChatDialogCardProps = {
  title: string;
  icon?: ReactNode;
  description?: string;
  onReview: () => void;
  reviewLabel?: string;
  reviewTestId?: string;
  testId?: string;
};

/** Shared presentation for actions awaiting the chat recipient. */
export function UserActionChatDialogCard({
  title,
  icon,
  description,
  onReview,
  reviewLabel = 'Review',
  reviewTestId,
  testId,
}: UserActionChatDialogCardProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid={testId}
      className="chat-message-agent-bubble chat-message-font flex min-h-12 w-full max-w-[720px] items-center gap-2 rounded-xl border px-3 py-1.5 !border-black !bg-black !text-white"
    >
      <div className="min-w-0 flex-1 break-words">
        <p className="flex items-center gap-1.5 text-[11px] leading-4 font-semibold text-white">
          {icon ? <span className="flex h-3 w-3 shrink-0 items-center justify-center" aria-hidden="true">{icon}</span> : null}
          <span>{title}</span>
        </p>
        {description ? <p className="mt-0.5 text-[10px] leading-[14px] text-neutral-300">{description}</p> : null}
      </div>
      <button
        type="button"
        className="chat-dialog-action-theme ml-auto min-h-8 shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold !border-white !bg-white !text-black hover:!bg-neutral-200"
        data-testid={reviewTestId}
        onClick={onReview}
      >
        {reviewLabel}
      </button>
    </div>
  );
}

/** One placement: a pending approval takes precedence over task admission. */
export function UserActionChatDialogArea({
  approval,
  approvalPending = false,
  taskAction,
  className = '',
}: {
  approval?: UserActionChatDialogCardProps | null;
  approvalPending?: boolean;
  taskAction?: ReactNode;
  className?: string;
}) {
  // An unresolved request still outranks admission when review controls are unavailable.
  if ((!approval && approvalPending) || (!approval && !taskAction)) return null;
  return (
    <div
      className={`mt-3 flex w-full justify-start empty:hidden ${className}`}
      data-testid="user-action-chat-area"
    >
      {approval ? <UserActionChatDialogCard {...approval} icon={approval.icon ?? <ShieldCheck className="h-3 w-3" />} /> : taskAction}
    </div>
  );
}
