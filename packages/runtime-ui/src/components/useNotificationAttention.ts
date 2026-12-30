import { useEffect, useMemo, useRef, useState } from 'react';
import type { TeamInvitationsState } from '../edition';
import { oversightKey, type OpenTodoChat, type OversightItem, type ReviewChat } from './approvalOversightModel';
import type { ApprovalOversightDialogProps } from './ApprovalOversightDialog';
import type { OperationalNotice } from './notifications/operationalNotices';
import { useWebChatDockStore } from '../stores/webChatDockStore';

/** Requests the viewer cannot decide (another person must) wait at the end of the list. */
const undecidable = (row: OversightItem) => 'canApprove' in row && row.canApprove === false;

export type AttentionEntry =
  | { kind: 'request'; key: string; row: OversightItem }
  | { kind: 'stuck'; key: string; row: OpenTodoChat }
  | { kind: 'review'; key: string; row: ReviewChat }
  | { kind: 'operational'; key: string; row: OperationalNotice }
  | { kind: 'invitation'; key: string; row: TeamInvitationsState['invitations'][number] }
  | { kind: 'ownership'; key: string; row: TeamInvitationsState['ownershipRequests'][number] };

type TaskNotice = Extract<AttentionEntry, { kind: 'stuck' | 'review' | 'operational' }>;
const dismissalLimit = 10000;
const dismissalStorageKey = (scope: string) => 'aglit.task-notification-dismissals.v1:' + scope;
// Keep the existing per-account dismissal format even as the queue distinguishes
// separate stops in the same chat.
// An operational key already names its run or offline period, so a new failure shows again.
const taskNoticeKey = (entry: TaskNotice) => entry.kind === 'operational' ? entry.key :
  JSON.stringify([entry.kind === 'stuck' ? stoppedChatKey(entry.row) : entry.key,
    entry.row.raisedAt ?? entry.row.lastReplyAt ?? entry.row.finishedAt ?? null]);

function readDismissals(scope: string | null): readonly string[] {
  if (!scope) return [];
  try {
    const keys: unknown = JSON.parse(window.localStorage.getItem(dismissalStorageKey(scope)) ?? '[]');
    return Array.isArray(keys) ? keys.filter((key): key is string => typeof key === 'string').slice(-dismissalLimit) : [];
  } catch {
    return [];
  }
}

const stoppedChatKey = (row: OpenTodoChat) => JSON.stringify(['stuck', row.deviceId, row.employeeId, row.sessionId]);
// A new escalation can arrive before the client sees the previous one clear.
// Reply details may arrive later, so they must not reset a pending action.
const stuckKey = (row: OpenTodoChat) => JSON.stringify([stoppedChatKey(row), row.raisedAt ?? null]);
const reviewKey = (row: ReviewChat) => JSON.stringify(['review', row.deviceId, row.employeeId, row.sessionId, row.taskId]);

/** How long the card on screen stays when it drops out of a refresh, in case it was only a blip. */
const HOLD_MS = 2_500;

/**
 * A steady queue: entries keep the order they first arrived in, so new ones join
 * at the end and a refresh never shuffles the list. If the card on screen drops
 * out without this person acting, it stays for HOLD_MS: a blip in a computer's
 * feed comes back in place; one a teammate cleared then disappears.
 */
function useSteadyQueue<T extends { key: string }>(entries: readonly T[], handled: { current: Set<string> }, isOpen: boolean) {
  const arrival = useRef(new Map<string, number>());
  for (const entry of entries) if (!arrival.current.has(entry.key)) arrival.current.set(entry.key, arrival.current.size);
  /** The card on screen; the caller records it after choosing. */
  const shown = useRef<T | undefined>(undefined);
  if (!isOpen) shown.current = undefined;
  const missing = useRef<{ key: string; since: number } | null>(null);
  const [, recheck] = useState(0);
  const queue = [...entries];
  const onScreen = shown.current;
  if (onScreen && !handled.current.has(onScreen.key) && !entries.some(entry => entry.key === onScreen.key)) {
    if (missing.current?.key !== onScreen.key) missing.current = { key: onScreen.key, since: Date.now() };
    if (Date.now() - missing.current.since < HOLD_MS) queue.push(onScreen);
  } else missing.current = null;
  queue.sort((a, b) => (arrival.current.get(a.key) ?? 0) - (arrival.current.get(b.key) ?? 0));
  const missingKey = missing.current?.key;
  useEffect(() => {
    if (!missingKey) return;
    const timer = window.setTimeout(() => recheck(value => value + 1), HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [missingKey]);
  return { queue, shown };
}

export function useNotificationAttention(
  { items, todoChats = [], reviewChats = [], teamInvitations, isOpen, operational = [] }: Pick<ApprovalOversightDialogProps, 'items' | 'todoChats' | 'reviewChats' | 'teamInvitations' | 'isOpen'> & { operational?: readonly OperationalNotice[] },
) {
  const accountScope = useWebChatDockStore(state => state.accountScopeKey);
  const persistedDismissals = useMemo(() => readDismissals(accountScope), [accountScope]);
  const [dismissalState, setDismissalState] = useState<{ scope: string | null; keys: readonly string[] }>();
  const dismissed = dismissalState?.scope === accountScope ? dismissalState.keys : persistedDismissals;
  const dismissedKeys = useMemo(() => new Set(dismissed), [dismissed]);
  const [resolved, setResolved] = useState<Set<string>>(() => new Set());
  const requests = items.filter(item => !resolved.has(oversightKey(item)))
    .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  const pendingActions = useRef(new Set<string>());
  const retryRequests = useRef(new Map<string, string>());
  const [hiddenTasks, setHiddenTasks] = useState<Set<string>>(() => new Set());
  const request = (row: OversightItem) => ({ kind: 'request' as const, key: oversightKey(row), row });
  useEffect(() => {
    setHiddenTasks(previous => {
      if (!previous.size) return previous;
      const present = new Set([...todoChats.map(stuckKey), ...reviewChats.map(reviewKey)]);
      const next = new Set([...previous].filter(key => present.has(key) || pendingActions.current.has(key)));
      return next.size === previous.size ? previous : next;
    });
  }, [todoChats, reviewChats]);
  // Everything waiting on you, in one queue. The first load is ordered: what you
  // can decide, stopped employees, finished work to review, then requests another
  // person must decide; anything arriving later joins the end.
  const handled = useRef(new Set<string>());
  const dismissNotices = (entries: readonly TaskNotice[]) => {
    if (!entries.length) return;
    const added = new Set(entries.map(taskNoticeKey));
    const keys = [...dismissed.filter(existing => !added.has(existing)), ...added].slice(-dismissalLimit);
    for (const entry of entries) handled.current.add(entry.key);
    setDismissalState({ scope: accountScope, keys });
    if (accountScope) {
      try {
        window.localStorage.setItem(dismissalStorageKey(accountScope), JSON.stringify(keys));
      } catch { /* Keep the dismissal in memory if storage is unavailable. */ }
    }
  };
  const invitations = teamInvitations?.invitations ?? [];
  const arrived: AttentionEntry[] = [
    ...invitations.map(row => ({ kind: 'invitation' as const, key: `invitation:${row.teamId}`, row })),
    ...(teamInvitations?.ownershipRequests ?? []).map(row => ({ kind: 'ownership' as const, key: `ownership:${row.requestId}`, row })),
    ...requests.filter(row => !undecidable(row)).map(request),
    ...operational.map(row => ({ kind: 'operational' as const, key: row.key, row })),
    ...todoChats.filter(row => !hiddenTasks.has(stuckKey(row))).map(row => ({ kind: 'stuck' as const, key: stuckKey(row), row })),
    ...reviewChats.filter(row => !hiddenTasks.has(reviewKey(row))).map(row => ({ kind: 'review' as const, key: reviewKey(row), row })),
    ...requests.filter(undecidable).map(request),
  ];
  const visible = dismissedKeys.size === 0 ? arrived : arrived.filter(entry =>
    (entry.kind !== 'stuck' && entry.kind !== 'review' && entry.kind !== 'operational') || !dismissedKeys.has(taskNoticeKey(entry)));
  const { queue: attention, shown: onScreen } = useSteadyQueue(visible, handled, isOpen);
  const dismissible = visible.filter((entry): entry is TaskNotice =>
    entry.kind === 'review' || entry.kind === 'stuck' || entry.kind === 'operational');
  return { dismissibleCount: dismissible.length, dismissAllNotices: () => dismissNotices(dismissible),
    dismissTaskNotice: (entry: TaskNotice) => dismissNotices([entry]), attention, onScreen, handled, pendingActions, retryRequests, setResolved, setHiddenTasks,
    invitations, actionCount: visible.length };
}
