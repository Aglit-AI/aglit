import { buildEmployeeChatPath, isNativeApprovalPausedAction, type LiveStream, type SessionPausedAction } from '@aglit-ai/types';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bell, ChevronLeft, ChevronRight, Inbox, Rocket, Settings } from 'lucide-react';
import { DialogTabs } from './DialogTabs';
import type { useTeamInvitations } from '../hooks/useTeamInvitations';

import { runtimeAPI } from '../api/runtime-api';
import { NotificationChatLink } from './NotificationChatLink';
import { buildExecutionFromPendingApprovalModel } from '../stores/toolPresentationStore';
import { pendingApprovalItems } from '../utils/pendingApprovalGroups';
import { CountBadge } from './CountBadge';
import { Dialog } from './Dialog';
import { NotificationUpdates } from './NotificationUpdates';
import { ForYouList, type ForYouRow } from './notifications/ForYouList';
import { NotificationReasonSummary, NotificationReasonTag } from './notifications/NotificationReason';
import { countNotificationReasons, notificationDataAttributes, notificationReasonOf } from './notifications/notificationReasons';
import { actionFailure } from './notifications/ActionResultLine';
import { executeTool } from '../hooks/useToolsAPI';
import { useUpdateTask } from '../hooks/useTasks';
import { p1_todoTools } from '../generated/tool-client';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { hasReviewableTodos, humanReviewCompletion } from './tasks/taskStatus';
import { DeploysTab } from './notifications/DeploysTab';
import { NotificationPreferencesSettings } from './settings/NotificationPreferencesSettings';
import { OversightClarification } from './OversightClarification';
import { OversightReply } from './OversightReply';
import { OversightReviewChat } from './OversightReviewChat';
import { OversightStuckEmployee } from './OversightStuckEmployee';
import { ChatScreenStage, glassPillClass, readChatActivity, type StageChrome } from './notifications/ChatScreenStage';
import { playHaptic } from '../utils/haptics';
import { secondaryApprovalActionClass } from './approvalActionStyles';
import {
  type OversightApproval,
  type OpenTodoChat,
  type ReviewChat,
  type OversightItem,
  type OversightResult,
  oversightKey,
} from './approvalOversightModel';
import { ToolDetailDialog } from './chat/ToolDetailDialog';
import { resolvePendingApprovalRequest } from './chat/utils/toolReason';
import { resolveApprovalPreview } from './chat/dialog/approvalPreview';
import { ApprovalCard } from './approvals/ApprovalCard';
import { resolveSessionAssetSrc } from './shared/SecureMedia';
import { appendSessionAssetDeviceScope } from './shared/secureMediaRouting';

export interface ApprovalOversightDialogProps {
  isOpen: boolean;
  onClose: () => void;
  items: readonly OversightItem[];
  reviewChats?: readonly ReviewChat[];
  todoChats?: readonly OpenTodoChat[];
  /** Computers are still answering, so an empty list is not final yet. */
  loading?: boolean;
  teamInvitations?: ReturnType<typeof useTeamInvitations>;
  notice?: string;
  onDecision: (row: OversightApproval, action: 'approve' | 'reject', reason?: string) => Promise<OversightResult>;
  onResolved: (row: OversightItem) => void;
  onTodoChatChanged?: () => void;
}

/** Requests the viewer cannot decide (another person must) wait at the end of the list. */
const undecidable = (row: OversightItem) => 'canApprove' in row && row.canApprove === false;

const button = 'min-h-10 rounded-lg border border-[var(--aglit-color-border)] px-3 py-2 text-sm font-medium hover:enabled:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
const queueAction = `${secondaryApprovalActionClass} min-w-0 flex-1 basis-0`;

// One verified read per pending request, shared by the open card and the
// prefetch of its neighbours, so paging through Notifications does not wait.
const PREVIEW_REUSE_MS = 60_000;
type PendingRead = { approval: SessionPausedAction; streams: LiveStream[] };
const previewReads = new Map<string, { at: number; promise: Promise<PendingRead> }>();
function readPendingRequest(row: OversightItem, fresh = false): Promise<PendingRead> {
  const key = JSON.stringify([oversightKey(row), row.kind]);
  const now = Date.now();
  for (const [entryKey, entry] of previewReads) if (now - entry.at >= PREVIEW_REUSE_MS) previewReads.delete(entryKey);
  const cached = fresh ? undefined : previewReads.get(key);
  if (cached) return cached.promise;
  const { id, deviceId, employeeId, sessionId, kind } = row;
  const scope = { deviceId, employeeId, sessionId };
  const promise = runtimeAPI.instance.getChat(sessionId, employeeId,
    { includeMessages: false, includeToolExecutions: true, toolExecutionLimit: 1 }, deviceId,
    { revalidateAuthorization: true, timeoutMs: 10_000 })
    .then(response => {
      const chat = response.conversation;
      if (response.success === false || !chat) throw new Error('The original chat could not be verified.');
      const action = pendingApprovalItems(chat, scope)
        .find(item => item.approval.id === id &&
          (kind === 'approval' ? isNativeApprovalPausedAction(item.approval) : item.approval.type === 'manual'));
      if (!action) throw new Error('This request is no longer pending. Reopen Notifications to check for new requests.');
      const streams = Object.values(chat.liveStreamSnapshots ?? {})
        .filter((stream): stream is LiveStream => Boolean(stream && typeof stream === 'object'));
      return { approval: action.approval, streams };
    });
  const entry = { at: now, promise };
  previewReads.set(key, entry);
  promise.catch(() => { if (previewReads.get(key) === entry) previewReads.delete(key); });
  return promise;
}

/** One card at a time: previous, position and next, as a small pill centred in the footer. */
function NotificationPager({ index, total, disabled, onNavigate }: {
  index: number; total: number; disabled: boolean; onNavigate: (offset: -1 | 1) => void;
}) {
  return <span className={`inline-flex shrink-0 items-center rounded-full text-[11px] tabular-nums ${glassPillClass}`}>
    {total > 1 && <button type="button" className="inline-flex size-7 items-center justify-center rounded-full disabled:opacity-40" aria-label="Previous"
      disabled={disabled} onClick={() => onNavigate(-1)}>
      <ChevronLeft size={15} aria-hidden="true" />
    </button>}
    <span aria-live="polite" className={`whitespace-nowrap ${total > 1 ? '' : 'px-3 py-1.5'}`}>{index + 1} / {total}</span>
    {total > 1 && <button type="button" className="inline-flex size-7 items-center justify-center rounded-full disabled:opacity-40" aria-label="Next"
      disabled={disabled} onClick={() => onNavigate(1)}>
      <ChevronRight size={15} aria-hidden="true" />
    </button>}
  </span>;
}

/** The card's first line: the original chat and its to-dos. */
/** How long ago, short: "Just now", "12m ago", "3h ago", "2d ago". */
export function ageLabel(at: string | number | undefined, now = Date.now()) {
  const time = typeof at === 'number' ? at : at ? Date.parse(at) : NaN;
  if (!Number.isFinite(time)) return null;
  const minutes = Math.floor(Math.max(0, now - time) / 60_000);
  return minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes}m ago`
    : minutes < 1_440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1_440)}d ago`;
}

/**
 * The card's age; refreshes each minute while shown. The full date and time is on hover.
 * A computer that does not send the time yet: the chat's last activity stands in.
 */
function NotificationAge({ at, scope }: { at?: string; scope?: { deviceId: string; employeeId: string; sessionId: string } }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 60_000); return () => window.clearInterval(timer); }, []);
  const activity = useQuery({
    queryKey: ['notification-chat-age', scope?.deviceId, scope?.employeeId, scope?.sessionId],
    queryFn: ({ signal }) => readChatActivity(scope!, signal),
    enabled: !at && Boolean(scope), staleTime: 60_000, retry: false,
  });
  const time = at ?? (activity.data || undefined);
  const label = ageLabel(time, now);
  if (!label || !time) return null;
  return <time dateTime={time} title={new Date(time).toLocaleString()} className="block whitespace-nowrap tabular-nums">{label}</time>;
}

function StageHeader({ chat, error, at, scope, row }: {
  chat: ReactNode; error?: string;
  /** The notification's row: its reason label sits beside the age, its ids go on the header. */
  row?: Parameters<typeof notificationDataAttributes>[0];
  /** When this needed the person: the request time, or the Employee's last message. */
  at?: string;
  /** The chat, to read its last activity when the computer sent no time. */
  scope?: { deviceId: string; employeeId: string; sessionId: string };
}) {
  return <div className="space-y-1">
    <div className="text-xs text-[var(--aglit-color-secondary)]" {...(row ? notificationDataAttributes(row) : {})}>
      {chat}
      <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
        {row && <NotificationReasonTag reason={notificationReasonOf(row)} />}
        <NotificationAge at={at} scope={scope} />
      </div>
    </div>
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
  </div>;
}

/**
 * A short notice when the card being looked at leaves the queue without this
 * person acting on it: a teammate approved, answered or reviewed it first.
 */
function useTeammateNotice(keys: readonly string[], currentKey: string | undefined, handled: { current: Set<string> }) {
  const [notice, setNotice] = useState('');
  const shown = useRef<string | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);
  const flash = (text: string) => {
    setNotice(text);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNotice(''), 4_000);
  };
  const keyList = keys.join('\n');
  useEffect(() => {
    const previous = shown.current;
    shown.current = currentKey;
    if (previous && previous !== currentKey && !keys.includes(previous) && !handled.current.has(previous)) {
      flash('A teammate already handled the last one.');
    }
    // keys is identified by keyList.
  }, [currentKey, keyList]);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);
  return { notice, flash };
}

type AttentionEntry =
  | { kind: 'request'; key: string; row: OversightItem }
  | { kind: 'stuck'; key: string; row: OpenTodoChat }
  | { kind: 'review'; key: string; row: ReviewChat };

const stuckKey = (row: OpenTodoChat) => JSON.stringify(['stuck', row.deviceId, row.employeeId, row.sessionId]);
const reviewKey = (row: ReviewChat) => JSON.stringify(['review', row.deviceId, row.employeeId, row.sessionId, row.taskId]);

/** How long the card on screen stays when it drops out of a refresh, in case it was only a blip. */
const HOLD_MS = 2_500;

/**
 * A steady queue: entries keep the order they first arrived in, so new ones join
 * at the end and a refresh never shuffles the list. If the card on screen drops
 * out without this person acting, it stays for HOLD_MS: a blip in a computer's
 * feed comes back in place; one a teammate cleared then disappears.
 */
function useSteadyQueue<T extends { key: string }>(entries: readonly T[], handled: { current: Set<string> }) {
  const arrival = useRef(new Map<string, number>());
  for (const entry of entries) if (!arrival.current.has(entry.key)) arrival.current.set(entry.key, arrival.current.size);
  /** The card on screen; the caller records it after choosing. */
  const shown = useRef<T | undefined>(undefined);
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

/**
 * Show the first entry until the person pages or acts, so computers answering
 * late do not move the list under them; after that keep their selection, and
 * when it leaves the queue stay at the same position.
 */
function usePagedSelection<T extends { key: string }>(entries: readonly T[]) {
  const [selectedKey, setSelectedKey] = useState<string>();
  const [chosen, setChosen] = useState(false);
  const lastIndex = useRef(0);
  const found = chosen ? entries.findIndex(entry => entry.key === selectedKey) : entries.length ? 0 : -1;
  const index = found >= 0 ? found : Math.min(lastIndex.current, entries.length - 1);
  const selected = index >= 0 ? entries[index] : undefined;
  lastIndex.current = Math.max(index, 0);
  const currentKey = selected?.key;
  useEffect(() => {
    if (currentKey && currentKey !== selectedKey) setSelectedKey(currentKey);
  }, [currentKey, selectedKey]);
  const adjacent = (offset: -1 | 1) => index >= 0 && entries.length > 1
    ? entries[(index + offset + entries.length) % entries.length]
    : undefined;
  return { selected, index, currentKey, adjacent, select: (key: string | undefined) => { setChosen(true); setSelectedKey(key); } };
}


function OversightRequest({ row, busy, chrome, onDecision, onReplyBusyChange, onResolved, onSend }: {
  row: OversightItem;
  onSend: (task: () => Promise<void>) => void;
  busy: 'approve' | 'reject' | null;
  chrome: StageChrome;
  onClose: () => void;
  onDecision: (row: OversightApproval, action: 'approve' | 'reject', reason?: string) => Promise<void>;
  onReplyBusyChange: (value: boolean) => void;
  onResolved: () => void;
}) {
  const { id, deviceId, employeeId, sessionId, kind } = row;
  const scope = { deviceId, employeeId, sessionId };
  const [read, setRead] = useState<PendingRead>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [details, setDetails] = useState(false);

  useEffect(() => {
    if (kind === 'reply') return;
    let current = true;
    setError('');
    setRead(undefined);
    // A retry must not reuse the failed or outdated read.
    readPendingRequest(row, retry > 0).then(
      value => { if (current) setRead(value); },
      failure => { if (current) setError(failure instanceof Error ? failure.message : 'Unable to load the request.'); },
    );
    return () => { current = false; };
    // row is identified by these fields.
  }, [id, deviceId, employeeId, sessionId, kind, retry]);

  const scopeAsset = (value: string) => {
    const scoped = appendSessionAssetDeviceScope(value, { deviceId, employeeId });
    return resolveSessionAssetSrc([scoped]) ?? scoped;
  };
  // A request is one card: approvals carry the tool's own preview (and the click
  // target on the screen, when there is one), so no screen sits above it.
  const stage = (card: ReactNode) =>
    <ChatScreenStage scope={scope} top={chrome.top} onOpenScreen={chrome.onOpenScreen} card={card} cardOnly />;

  if (row.kind === 'reply') return stage(<>{chrome.header}<OversightReply row={row} onBusyChange={onReplyBusyChange} onAnswered={onResolved} onSend={onSend} /></>);
  if (error) return stage(<>{chrome.header}<div className="space-y-2">
    <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">{error}</p>
    <button type="button" className={queueAction} onClick={() => setRetry(count => count + 1)}>Retry request</button>
  </div></>);
  if (!read) return stage(<>{chrome.header}<p role="status" className="text-sm text-neutral-600">Loading request…</p></>);
  const pending = read.approval;

  if (row.kind === 'clarification') return stage(<>{chrome.header}{pending.userInputRequest
    ? <OversightClarification row={row} action={pending} onBusyChange={onReplyBusyChange} onAnswered={onResolved} onSend={onSend} />
    : <p className="whitespace-pre-wrap break-words text-[15px] font-medium">{row.question}</p>}</>);

  const question = resolvePendingApprovalRequest(pending) || pending.message || 'Approve this action?';
  const preview = resolveApprovalPreview(pending, { sessionIdForStreams: sessionId, liveStreams: read.streams, resolveFrame: scopeAsset });
  return <>
    <ApprovalCard approval={pending} question={question} preview={preview} header={chrome.header}
      canDecide={row.canApprove} busy={busy} denialReason={row.denialReason}
      onApprove={() => void onDecision(row, 'approve')} onReject={reason => void onDecision(row, 'reject', reason)}
      onDetails={() => setDetails(true)}
      frame={stage} />
    {details && <ToolDetailDialog execution={buildExecutionFromPendingApprovalModel(pending)}
      pendingApproval={pending} approvalRequest={question} sessionId={sessionId} employeeId={employeeId} deviceId={deviceId}
      onClose={() => setDetails(false)} canDecide={false} resolveAssetUrl={scopeAsset}
      streamPreview={preview ? { ...preview } : null} />}
  </>;
}

export function ApprovalOversightDialog({
  isOpen, onClose, items, todoChats = [], reviewChats = [], loading = false, teamInvitations, notice, onDecision, onResolved, onTodoChatChanged,
}: ApprovalOversightDialogProps) {
  const [tab, setTab] = useState<'attention' | 'deploys' | 'updates' | 'settings'>('attention');
  const [listMode, setListMode] = useState(true);
  const [showCard, setShowCard] = useState(false);
  const [now, setNow] = useState(Date.now);
  const reviewMutation = useUpdateTask();
  const cardVisible = !listMode || showCard;
  useEffect(() => {
    if (!isOpen) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [isOpen]);
  const [settingsOpened, setSettingsOpened] = useState(false);
  const [resolved, setResolved] = useState<Set<string>>(() => new Set());
  // Decisions run behind the next card, so no card waits on a send.
  const busy: 'approve' | 'reject' | null = null;
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const [sendingReply, setSendingReply] = useState(false);
  const [invitationBusy, setInvitationBusy] = useState<string | null>(null);
  const [invitationError, setInvitationError] = useState('');
  const invitations = teamInvitations?.invitations ?? [];
  const decideInvitation = async (teamId: string, action: 'accept' | 'reject') => {
    if (inFlight.current || !teamInvitations) return;
    inFlight.current = true;
    setInvitationBusy(teamId);
    setInvitationError('');
    try { await teamInvitations.decide(teamId, action); }
    catch { setInvitationError('Unable to resolve this invitation. Reopen Notifications and try again.'); }
    finally { inFlight.current = false; setInvitationBusy(null); }
  };

  const requests = items.filter(item => !resolved.has(oversightKey(item)))
    .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  const [hiddenStuck, setHiddenStuck] = useState<Set<string>>(() => new Set());
  const request = (row: OversightItem) => ({ kind: 'request' as const, key: oversightKey(row), row });
  const [hiddenReviews, setHiddenReviews] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const present = new Set(reviewChats.map(reviewKey));
    setHiddenReviews(previous => {
      const next = new Set([...previous].filter(key => present.has(key)));
      return next.size === previous.size ? previous : next;
    });
  }, [reviewChats]);
  // Everything waiting on you, in one queue. The first load is ordered: what you
  // can decide, stopped employees, finished work to review, then requests another
  // person must decide; anything arriving later joins the end.
  const handled = useRef(new Set<string>());
  const arrived: AttentionEntry[] = [
    ...requests.filter(row => !undecidable(row)).map(request),
    ...todoChats.filter(row => !hiddenStuck.has(stuckKey(row))).map(row => ({ kind: 'stuck' as const, key: stuckKey(row), row })),
    ...reviewChats.filter(row => !hiddenReviews.has(reviewKey(row))).map(row => ({ kind: 'review' as const, key: reviewKey(row), row })),
    ...requests.filter(undecidable).map(request),
  ];
  const { queue: attention, shown: onScreen } = useSteadyQueue(arrived, handled);
  const { selected, index: selectedIndex, currentKey, adjacent: adjacentRequest, select: setSelectedKey } =
    usePagedSelection(attention);
  onScreen.current = cardVisible ? selected : undefined;

  // Load the neighbouring requests while this one is read, so Next shows them at once.
  const neighbours = selectedIndex >= 0 && attention.length > 1
    ? [...new Set([1, 2, -1].map(offset => attention[(selectedIndex + offset + attention.length) % attention.length]))]
      .filter(entry => entry.key !== currentKey) : [];
  const neighbourKey = neighbours.map(entry => entry.key).join('\n');
  useEffect(() => {
    if (!isOpen || tab !== 'attention' || !cardVisible) return;
    for (const entry of neighbours) {
      if (entry.kind === 'request' && entry.row.kind !== 'reply') void readPendingRequest(entry.row).catch(() => undefined);
    }
    // neighbours is identified by neighbourKey.
  }, [neighbourKey, isOpen, tab, cardVisible]);

  const navigateRequest = (offset: -1 | 1) => {
    if (inFlight.current) return;
    const target = adjacentRequest(offset);
    if (!target) return;
    setSelectedKey(target.key);
    setError('');
  };
  // ← and → page through For You, except while typing a reply.
  const pageRef = useRef(navigateRequest);
  pageRef.current = navigateRequest;
  useEffect(() => {
    if (!isOpen || tab !== 'attention' || !cardVisible) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') || event.defaultPrevented ||
          event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="slider"]'))) return;
      event.preventDefault();
      pageRef.current(event.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, tab, cardVisible]);

  const attentionNotice = useTeammateNotice(attention.map(entry => entry.key), currentKey, handled);
  const finish = (row: OversightItem) => {
    const key = oversightKey(row);
    handled.current.add(key);
    setResolved(previous => new Set(previous).add(key));
    if (key === currentKey) setSelectedKey(adjacentRequest(1)?.key);
    setError('');
    onResolved(row);
  };
  /** Moves to the next card at once and sends behind it; a failure puts the card back. */
  const sendInBackground = (row: OversightItem, task: () => Promise<void>) => {
    const key = oversightKey(row);
    handled.current.add(key);
    setResolved(previous => new Set(previous).add(key));
    if (key === currentKey) setSelectedKey(adjacentRequest(1)?.key);
    setError('');
    task().then(() => onResolved(row), failure => {
      handled.current.delete(key);
      setResolved(previous => { const next = new Set(previous); next.delete(key); return next; });
      attentionNotice.flash(`Not sent (${failure instanceof Error ? failure.message : 'unknown error'}). It is back in the list.`);
    });
  };

  const decide = async (row: OversightApproval, action: 'approve' | 'reject', reason?: string) => {
    if (inFlight.current || oversightKey(row) !== currentKey || !row.canApprove) return;
    playHaptic(action === 'approve' ? 'success' : 'warning');
    sendInBackground(row, async () => {
      const outcome = await onDecision(row, action, reason);
      if (outcome.id !== row.id) throw new Error('The approval response did not match this request.');
      if (outcome.status === 'already_resolved' || outcome.status === 'approved' || outcome.status === 'rejected') return;
      throw new Error(outcome.message || 'The request could not be resolved.');
    });
  };

  const markReplyBusy = (value: boolean) => {
    inFlight.current = value;
    setSendingReply(value);
  };
  const close = () => { if (!inFlight.current) onClose(); };
  const openListEntry = (key: string) => {
    setSelectedKey(key);
    setError('');
    setShowCard(true);
  };
  const listRows: ForYouRow[] = arrived.map(entry => {
    const { row, key } = entry;
    const scope = { deviceId: row.deviceId, employeeId: row.employeeId, sessionId: row.sessionId };
    const actions: ForYouRow['actions'] = [];
    const complete = async () => {
      if (entry.kind !== 'review' || !row.taskId) return;
      const checklist = entry.row.todos ?? await (async () => {
        const result = await p1_todoTools.todo({ action: 'view' }, 'Load session todos for review', {
          ...scope, source: 'user', userInitiated: true, persistExecution: false,
        });
        const data = result.success && result.data ? result.data as { todos?: unknown; items?: unknown } : null;
        const raw = Array.isArray(data?.todos) ? data.todos : data?.items;
        if (!Array.isArray(raw)) throw new Error('To-dos could not be loaded.');
        return raw;
      })();
      if (!hasReviewableTodos(normalizeTodos(checklist).filter(item => !item.type || item.type === 'todo'))) {
        throw new Error('This task is not ready to review.');
      }
      const result = await executeTool({ toolName: 'p1_task', args: { action: 'get', taskId: row.taskId }, ...scope,
        persistExecution: false, x_aglit_ai_tool_reason: 'Check the task is still waiting for review' });
      const task = result.success && result.data ? result.data as { task?: { status?: string } } : null;
      if (!task?.task?.status) throw new Error('The task could not be verified.');
      if (task.task.status !== 'completed' && task.task.status !== 'cancelled') {
        await reviewMutation.mutateAsync({ taskId: row.taskId, employeeId: row.employeeId, deviceId: row.deviceId || undefined,
          updates: humanReviewCompletion });
      }
      handled.current.add(key);
      setHiddenReviews(previous => new Set(previous).add(key));
      onTodoChatChanged?.();
    };
    const cancel = async () => {
      if (!row.taskId) return;
      const result = await executeTool({ toolName: 'p1_task', args: {
        action: 'cancel', taskId: row.taskId, complete_session_id: row.sessionId,
      }, ...scope, x_aglit_ai_tool_reason: 'Cancel the task the person chose to cancel' });
      if (!result.success || result.data?.taskId !== row.taskId) throw actionFailure(result.error || 'Task cancellation could not be confirmed.');
      handled.current.add(key);
      setHiddenStuck(previous => new Set(previous).add(key));
      onTodoChatChanged?.();
    };
    if (row.taskId && entry.kind === 'review') actions.push({ label: 'Mark complete', bulk: 'complete', run: complete });
    if (row.taskId && entry.kind === 'stuck') actions.push({ label: 'Cancel task', bulk: 'cancel', run: cancel });
    const reassign = entry.kind === 'stuck' && row.taskId && scope.deviceId && scope.employeeId && scope.sessionId ? {
      scope: { deviceId: scope.deviceId, employeeId: scope.employeeId, sessionId: scope.sessionId },
      taskId: row.taskId,
      onCompleted: () => {
        handled.current.add(key);
        setHiddenStuck(previous => new Set(previous).add(key));
        onTodoChatChanged?.();
      },
    } : undefined;
    if (entry.kind === 'request' && entry.row.kind === 'approval' && entry.row.canApprove) {
      actions.push({ label: 'Review approval', run: () => openListEntry(key) });
    }
    const group = entry.kind === 'review' ? 'Ready for review' : entry.kind === 'stuck' ? 'Stopped'
      : entry.row.kind === 'approval' ? 'Needs approval' : 'Needs a reply';
    const reason = entry.kind === 'stuck'
      ? `Stopped with ${entry.row.openTodoCount} unfinished ${entry.row.openTodoCount === 1 ? 'to-do' : 'to-dos'}`
      : group;
    const at = entry.kind === 'request' ? entry.row.requestedAt : entry.row.lastReplyAt;
    return { key, group, reason, data: notificationDataAttributes(row, now), age: ageLabel(at, now), reassign,
      title: [row.ticketId, row.taskName || 'Chat'].filter(Boolean).join(' · '),
      employee: 'employeeName' in row && typeof row.employeeName === 'string' ? row.employeeName : undefined, actions };
  });
  return (
    <Dialog isOpen={isOpen} onClose={close} title="Notifications"
      showHeaderIcon={false} maxWidth={!cardVisible && tab === 'attention' ? '3xl' : 'xl'} zIndex={100140} sheetOnCompact
      // Anchored to the top: the dialog hugs each card, and a taller or shorter card
      // only moves the bottom edge, so the tabs and pager stay put while paging.
      className="sm:mt-[8vh] sm:self-start"
      contentScrollable={false} contentClassName="flex flex-col px-4 pb-4 sm:px-6"
      // Paging sits centred at the bottom, out of the crowded tab row.
      // A passing notice ("Not sent…") takes the pager's place for a moment, below the card,
      // so the card and its title never move when it comes and goes.
      footer={tab !== 'attention' || !selected || !cardVisible ? undefined
        : attentionNotice.notice ? <p role="status" className="flex min-h-7 max-w-full items-center truncate px-2 text-xs font-medium text-[var(--aglit-color-secondary)]">{attentionNotice.notice}</p>
        : attention.length > 1 ? <NotificationPager index={selectedIndex} total={attention.length}
          disabled={Boolean(busy || sendingReply || invitationBusy)} onNavigate={navigateRequest} /> : undefined}
      footerClassName="flex justify-center !border-t-0 !bg-transparent pb-3 pt-1">
      <DialogTabs compact scrollPanel label="Notifications" value={tab} onChange={value => {
        setTab(value as typeof tab);
        if (value === 'settings') setSettingsOpened(true);
      }} items={[
        { id: 'attention', label: <span className="inline-flex items-center gap-2">For You <CountBadge count={attention.length + invitations.length} /></span>, icon: <Inbox className="h-3.5 w-3.5 shrink-0" /> },
        { id: 'deploys', label: 'Deploys', icon: <Rocket className="h-3.5 w-3.5 shrink-0" /> },
        { id: 'updates', label: 'Updates', icon: <Bell className="h-3.5 w-3.5 shrink-0" /> },
        { id: 'settings', label: 'Settings', icon: <Settings className="h-3.5 w-3.5 shrink-0" /> },
      ]}>
      <div hidden={tab !== 'settings'}>
        {settingsOpened && <NotificationPreferencesSettings />}
      </div>
      <div hidden={tab !== 'deploys'}>
        {tab === 'deploys' && <DeploysTab onNavigate={close} />}
      </div>
      <div hidden={tab !== 'updates'}>
        {tab === 'updates' && <NotificationUpdates />}
      </div>
      <div hidden={tab !== 'attention'} className={`${tab === 'attention' ? 'flex' : 'hidden'} min-h-full flex-col gap-3 pt-1`}>
        <div className="flex items-center justify-between gap-2">
          {listMode && showCard ? <button type="button" className={button} disabled={sendingReply || Boolean(invitationBusy)} onClick={() => setShowCard(false)}>Back to list</button>
            : <NotificationReasonSummary className="min-w-0 flex-1" counts={countNotificationReasons(attention.map(entry => entry.kind === 'review' ? {} : entry.row), invitations.length)} />}
          <button type="button" className={button} disabled={sendingReply || Boolean(invitationBusy)} onClick={() => { setListMode(value => !value); setShowCard(false); }}>
            {listMode ? 'Pager view' : 'List view'}
          </button>
        </div>
        {invitations.map(invitation => <section key={invitation.teamId} className="space-y-3 rounded-xl border border-[var(--aglit-color-border)] p-4">
          <h3 className="text-sm font-semibold">Invitation to {invitation.teamName}</h3>
          <p className="text-sm text-[var(--aglit-color-secondary)]">{invitation.managerName} invited you to join this team.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={Boolean(invitationBusy || busy || sendingReply)} onClick={() => void decideInvitation(invitation.teamId, 'accept')}>Accept invitation</button>
            <button type="button" className={button} disabled={Boolean(invitationBusy || busy || sendingReply)} onClick={() => void decideInvitation(invitation.teamId, 'reject')}>Reject invitation</button>
          </div>
          {invitationBusy === invitation.teamId && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">Saving decision…</p>}
        </section>)}
        {(invitationError || teamInvitations?.error) && <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">{invitationError || teamInvitations?.error}</p>}
        {listMode && <div hidden={showCard}>
          <ForYouList rows={listRows} onOpen={openListEntry} disabled={sendingReply || Boolean(invitationBusy)} />
        </div>}
        {selected && cardVisible ? (() => {
          const chat = <NotificationChatLink compact {...selected.row} onOpen={close} href={selected.kind === 'request' ? selected.row.chatPath
            : buildEmployeeChatPath(selected.row.employeeId, selected.row)} />;
          if (selected.kind === 'review') {
            const current = selected;
            const hide = (completed: boolean) => {
              handled.current.add(current.key);
              setSelectedKey(adjacentRequest(1)?.key);
              setHiddenReviews(previous => new Set(previous).add(current.key));
              if (completed) onTodoChatChanged?.();
            };
            const sendReview = (task: () => Promise<void>) => {
              hide(false);
              task().then(() => onTodoChatChanged?.(), failure => {
                handled.current.delete(current.key);
                setHiddenReviews(previous => { const next = new Set(previous); next.delete(current.key); return next; });
                attentionNotice.flash(`Not sent (${failure instanceof Error ? failure.message : 'unknown error'}). It is back in the list.`);
              });
            };
            return <OversightReviewChat key={currentKey} row={current.row}
              onUnavailable={() => hide(false)} onCompleted={() => hide(true)} onSend={sendReview}
              chrome={{ onOpenScreen: close, header: <StageHeader chat={chat} row={current.row} at={current.row.lastReplyAt} scope={current.row} /> }} />;
          }
          if (selected.kind === 'stuck') {
            const stuck = selected;
            const sendStuck = (task: () => Promise<void>) => {
              handled.current.add(stuck.key);
              setHiddenStuck(previous => new Set(previous).add(stuck.key));
              setSelectedKey(adjacentRequest(1)?.key);
              task().then(() => onTodoChatChanged?.(), failure => {
                handled.current.delete(stuck.key);
                setHiddenStuck(previous => { const next = new Set(previous); next.delete(stuck.key); return next; });
                attentionNotice.flash(`Not sent (${failure instanceof Error ? failure.message : 'unknown error'}). It is back in the list.`);
              });
            };
            return <OversightStuckEmployee key={currentKey} row={stuck.row} onSend={sendStuck}
              chrome={{ onOpenScreen: close, header: <StageHeader chat={chat} row={stuck.row} at={stuck.row.lastReplyAt} scope={stuck.row} /> }}
              onResolved={() => { handled.current.add(stuck.key); onTodoChatChanged?.(); }} />;
          }
          return <OversightRequest key={currentKey} row={selected.row} onClose={close} busy={busy}
            chrome={{ onOpenScreen: close, header: <StageHeader chat={chat} row={selected.row} error={error} at={selected.row.requestedAt} /> }}
            onDecision={decide} onReplyBusyChange={markReplyBusy} onResolved={() => finish(selected.row)}
            onSend={task => sendInBackground(selected.row, task)} />;
        })() : !selected && !notice && !invitations.length && !teamInvitations?.loading && !teamInvitations?.error && <p className="py-6 text-sm text-[var(--aglit-color-secondary)]">
          {attentionNotice.notice || (loading ? 'Loading…' : 'Nothing needs you right now.')}
        </p>}
        {/* A loading or partial-check notice only matters when the queue looks empty. */}
        {notice && !selected && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">{notice}</p>}
      </div>
      </DialogTabs>
    </Dialog>
  );
}
