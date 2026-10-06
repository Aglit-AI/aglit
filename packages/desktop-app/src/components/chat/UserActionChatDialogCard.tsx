import type { ReactNode } from 'react';

export type UserActionChatDialogCardProps = {
  title: string;
  description?: string;
  onReview: () => void;
  reviewLabel?: string;
  reviewTestId?: string;
  testId?: string;
};

/** Shared presentation for actions awaiting the chat recipient. */
export function UserActionChatDialogCard({
  title,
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
      className="chat-message-agent-bubble chat-message-font flex min-h-[72px] w-full max-w-[720px] items-center gap-3 rounded-3xl border px-4 py-3 !border-black !bg-black !text-white"
    >
      <div className="min-w-0 flex-1 break-words">
        <p className="text-sm font-semibold text-white">{title}</p>
        {description ? <p className="mt-0.5 text-xs text-neutral-300">{description}</p> : null}
      </div>
      <button
        type="button"
        className="chat-dialog-action-theme ml-auto min-h-8 shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold !border-white !bg-white !text-black hover:!bg-neutral-200"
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
      {approval ? <UserActionChatDialogCard {...approval} /> : taskAction}
    </div>
  );
}
