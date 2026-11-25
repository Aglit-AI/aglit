import {
  NOTIFICATION_REASONS, notificationReasonLabel, notificationReasonSummary,
  type NotificationReason, type NotificationReasonCounts,
} from './notificationReasons';

/** The reason in short plain words; sits on one line next to the time ago. */
export function NotificationReasonTag({ reason, className = '' }: { reason: NotificationReason; className?: string }) {
  return <span data-notification-reason-label={reason}
    className={`shrink-0 whitespace-nowrap font-medium text-[var(--aglit-color-secondary)] ${className}`}>{notificationReasonLabel(reason)}</span>;
}

/**
 * How many items wait, by reason, on one line: "3 approvals · 4 stopped · 21 to review".
 * The same numbers are on the element as data-notification-count-<reason> (every reason,
 * zero included) and data-notification-total, so one read answers "how many of each".
 * Its height is reserved, so it never moves the list when the counts arrive or change.
 */
export function NotificationReasonSummary({ counts, className = '' }: { counts: NotificationReasonCounts; className?: string }) {
  const total = NOTIFICATION_REASONS.reduce((sum, reason) => sum + counts[reason], 0);
  const text = notificationReasonSummary(counts);
  const data = Object.fromEntries(NOTIFICATION_REASONS.map(reason =>
    [`data-notification-count-${reason.replace(/_/g, '-')}`, counts[reason]]));
  return <p role="status" aria-label={text ? `Waiting for you: ${text}` : 'Nothing is waiting for you'}
    data-notification-counts data-notification-total={total} {...data} title={text || undefined}
    className={`min-h-5 truncate text-xs leading-5 tabular-nums text-[var(--aglit-color-secondary)] ${className}`}>{text}</p>;
}
