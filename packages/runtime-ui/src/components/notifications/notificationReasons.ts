/**
 * Why a "For You" notification exists: one stable code per item.
 *
 * Every item in For You is a moment a person had to step in, so these counts are the
 * interruption metric. They are defined here, once; cards, list rows and the summary
 * all read this file. Each code counts the items waiting right now, not history.
 *
 *   approval               An Employee paused on an action that needs approval, and you may
 *                          decide it. One per pending action. (Evaluation: approvals_requested.)
 *   approval_other_person  The same, but only another person may decide it. Shown to you for
 *                          awareness; it is not waiting on you.
 *   question               An Employee asked a question and is waiting for the answer.
 *                          One per unanswered question. (Evaluation: questions.)
 *   reply                  An Employee ended its turn and is waiting for your next message.
 *                          One per chat.
 *   stopped                An Employee stopped with unfinished to-dos and nothing pending:
 *                          no question, no reply wanted. One per chat. This is also where a
 *                          failed turn or model error shows up today. (Evaluation: model_stops.)
 *   review                 A task's work is done and waits for a person to check it and
 *                          mark it complete. One per task chat.
 *   invitation             Someone invited you to a team. One per invitation.
 */
export const OPERATIONAL_REASONS = ['pipeline_hold', 'pipeline_failed', 'pipeline_cancelled', 'employee_unreachable', 'host_memory_pressure'] as const;
export const NOTIFICATION_REASONS = ['approval', 'question', 'reply', 'stopped', 'review', 'invitation', 'approval_other_person', ...OPERATIONAL_REASONS] as const;
export type NotificationReason = typeof NOTIFICATION_REASONS[number];
export type NotificationReasonCounts = Record<NotificationReason, number>;

/** Short plain words for one item, and for a count of them ("3 approvals"). */
const WORDS: Record<NotificationReason, { label: string; one: string; many: string }> = {
  approval: { label: 'Needs approval', one: 'approval', many: 'approvals' },
  approval_other_person: { label: 'Waiting on someone else', one: 'for someone else', many: 'for someone else' },
  question: { label: 'Asked a question', one: 'question', many: 'questions' },
  reply: { label: 'Needs a reply', one: 'reply', many: 'replies' },
  stopped: { label: 'Stopped', one: 'stopped', many: 'stopped' },
  review: { label: 'Ready for review', one: 'to review', many: 'to review' },
  invitation: { label: 'Team invitation', one: 'invitation', many: 'invitations' },
  pipeline_hold: { label: 'Pipeline on hold', one: 'pipeline on hold', many: 'pipelines on hold' },
  pipeline_failed: { label: 'Pipeline run failed', one: 'failed run', many: 'failed runs' },
  pipeline_cancelled: { label: 'Pipeline run cancelled', one: 'cancelled run', many: 'cancelled runs' },
  employee_unreachable: { label: 'Employee unreachable', one: 'unreachable computer', many: 'unreachable computers' },
  host_memory_pressure: { label: 'Computer low on memory', one: 'computer low on memory', many: 'computers low on memory' },
};

export const notificationReasonLabel = (reason: NotificationReason) => WORDS[reason].label;

/** The fields that tell the kinds of For You row apart; every row type has some of them. */
type RowShape = { kind?: string; canApprove?: boolean; openTodoCount?: number };

/**
 * The reason for one row of the notification inventory: a request (approval, question,
 * reply), a stopped chat (it carries openTodoCount) or a chat ready for review.
 */
export function notificationReasonOf(row: RowShape): NotificationReason {
  const operational = OPERATIONAL_REASONS.find(reason => reason === row.kind);
  if (operational) return operational;
  if (row.kind === 'approval') return row.canApprove === false ? 'approval_other_person' : 'approval';
  if (row.kind === 'clarification') return 'question';
  if (row.kind === 'reply') return 'reply';
  return typeof row.openTodoCount === 'number' ? 'stopped' : 'review';
}

export function emptyNotificationReasonCounts(): NotificationReasonCounts {
  return Object.fromEntries(NOTIFICATION_REASONS.map(reason => [reason, 0])) as NotificationReasonCounts;
}

/** Count the rows For You is showing, by reason. Pass the same rows the list shows. */
export function countNotificationReasons(rows: readonly RowShape[], invitations = 0): NotificationReasonCounts {
  const counts = emptyNotificationReasonCounts();
  for (const row of rows) counts[notificationReasonOf(row)] += 1;
  counts.invitation = invitations;
  return counts;
}

/** "3 approvals · 4 stopped · 21 to review": only the reasons that have items. */
export function notificationReasonSummary(counts: NotificationReasonCounts): string {
  return NOTIFICATION_REASONS.filter(reason => counts[reason] > 0)
    .map(reason => `${counts[reason]} ${counts[reason] === 1 ? WORDS[reason].one : WORDS[reason].many}`).join(' · ');
}

/** Whole seconds since `at`; undefined when the time is unknown. */
export function ageSeconds(at: string | number | undefined | null, now = Date.now()): number | undefined {
  const time = typeof at === 'number' ? at : at ? Date.parse(at) : NaN;
  return Number.isFinite(time) ? Math.max(0, Math.floor((now - time) / 1000)) : undefined;
}

type RowIdentity = RowShape & {
  ticketId?: string; employeeId?: string; deviceId?: string;
  /** When a request was made. */
  requestedAt?: string;
  /** When the Employee last spoke (stopped and review rows). */
  lastReplyAt?: string;
};

/**
 * The attributes a card or list row carries so a tester can read it without a screenshot.
 * data-age-seconds is as of the last render; it is absent when the computer sent no time.
 */
export function notificationDataAttributes(row: RowIdentity, now = Date.now()) {
  return {
    'data-notification-reason': notificationReasonOf(row),
    'data-ticket': row.ticketId || undefined,
    'data-employee-id': row.employeeId || undefined,
    'data-device-id': row.deviceId || undefined,
    'data-age-seconds': ageSeconds(row.requestedAt ?? row.lastReplyAt, now),
  };
}
