import { buildEmployeeChatPath, isNativeApprovalPausedAction, type LiveStream, type SessionPausedAction } from '@aglit-ai/types';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Bell, ChevronLeft, ChevronRight, CircleAlert, ClipboardCheck, Settings } from 'lucide-react';
import { DialogTabs } from './DialogTabs';
import type { useTeamInvitations } from '../hooks/useTeamInvitations';

import { runtimeAPI } from '../api/runtime-api';
import { NotificationChatLink } from './NotificationChatLink';
import { buildExecutionFromPendingApprovalModel } from '../stores/toolPresentationStore';
import { pendingApprovalItems } from '../utils/pendingApprovalGroups';
import { CountBadge } from './CountBadge';
import { Dialog } from './Dialog';
import { NotificationUpdates } from './NotificationUpdates';
import { NotificationPreferencesSettings } from './settings/NotificationPreferencesSettings';
import { OversightClarification } from './OversightClarification';
import { OversightReply } from './OversightReply';
import { OversightReviewChat } from './OversightReviewChat';
import { OversightStuckEmployee } from './OversightStuckEmployee';
import { ChatScreenStage, glassPillClass, type StageChrome } from './notifications/ChatScreenStage';
import { ChatTodoButton } from './notifications/ChatTodoButton';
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

/** One card at a time: previous, position and next, as a glass pill over the screen. */
function NotificationPager({ index, total, disabled, onNavigate }: {
  index: number; total: number; disabled: boolean; onNavigate: (offset: -1 | 1) => void;
}) {
  return <span className={`inline-flex shrink-0 items-center rounded-full text-[11px] tabular-nums ${glassPillClass}`}>
    {total > 1 && <button type="button" className="inline-flex size-9 items-center justify-center rounded-full disabled:opacity-40" aria-label="Previous"
      disabled={disabled} onClick={() => onNavigate(-1)}>
      <ChevronLeft size={15} aria-hidden="true" />
    </button>}
    <span aria-live="polite" className={`whitespace-nowrap ${total > 1 ? '' : 'px-3 py-2'}`}>{index + 1} / {total}</span>
    {total > 1 && <button type="button" className="inline-flex size-9 items-center justify-center rounded-full disabled:opacity-40" aria-label="Next"
      disabled={disabled} onClick={() => onNavigate(1)}>
      <ChevronRight size={15} aria-hidden="true" />
    </button>}
  </span>;
}

const cardKinds = {
  approval: { label: 'Approval', dot: 'bg-amber-500' },
  clarification: { label: 'Question', dot: 'bg-sky-500' },
  reply: { label: 'Reply', dot: 'bg-sky-500' },
  stuck: { label: 'Stuck', dot: 'bg-red-500' },
  review: { label: 'Review', dot: 'bg-emerald-500' },
} as const;

/** The card's first line: what kind of card it is and the original chat. */
function StageHeader({ kind, chat, error, todos }: {
  kind: keyof typeof cardKinds; chat: ReactNode; error?: string;
  /** The chat's to-do checklist, to see what was done before answering. */
  todos?: ReactNode;
}) {
  const meta = cardKinds[kind];
  return <div className="space-y-1">
    <div className="flex min-h-7 items-center gap-2 text-xs text-[var(--aglit-color-secondary)]">
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--aglit-color-raised)] px-2 py-0.5 text-[11px] font-semibold text-[var(--aglit-color-text)]">
        <span aria-hidden="true" className={`size-1.5 rounded-full ${meta.dot}`} />{meta.label}
      </span>
      <div className="min-w-0 flex-1">{chat}</div>
      {todos}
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
  | { kind: 'stuck'; key: string; row: OpenTodoChat };

const stuckKey = (row: OpenTodoChat) => JSON.stringify(['stuck', row.deviceId, row.employeeId, row.sessionId]);
const reviewKey = (row: ReviewChat) => JSON.stringify([row.deviceId, row.employeeId, row.sessionId, row.taskId]);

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
  const stage = (card: ReactNode) =>
    <ChatScreenStage scope={scope} top={chrome.top} notice={chrome.notice} onOpenScreen={chrome.onOpenScreen} card={card}
      chatOnly={row.kind === 'clarification' || row.kind === 'reply'} />;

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
    <ApprovalCard approval={pending} question={question} preview={preview} showPreview="click" header={chrome.header}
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
  const [tab, setTab] = useState<'attention' | 'review' | 'updates' | 'settings'>('attention');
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
  // Requests another person must decide wait at the very end, after stopped employees.
  const attention: AttentionEntry[] = [
    ...requests.filter(row => !undecidable(row)).map(request),
    ...todoChats.filter(row => !hiddenStuck.has(stuckKey(row))).map(row => ({ kind: 'stuck' as const, key: stuckKey(row), row })),
    ...requests.filter(undecidable).map(request),
  ];
  const { selected, index: selectedIndex, currentKey, adjacent: adjacentRequest, select: setSelectedKey } =
    usePagedSelection(attention);

  // Load the neighbouring requests while this one is read, so Next shows them at once.
  const neighbours = selectedIndex >= 0 && attention.length > 1
    ? [...new Set([1, 2, -1].map(offset => attention[(selectedIndex + offset + attention.length) % attention.length]))]
      .filter(entry => entry.key !== currentKey) : [];
  const neighbourKey = neighbours.map(entry => entry.key).join('\n');
  useEffect(() => {
    for (const entry of neighbours) {
      if (entry.kind === 'request' && entry.row.kind !== 'reply') void readPendingRequest(entry.row).catch(() => undefined);
    }
    // neighbours is identified by neighbourKey.
  }, [neighbourKey]);

  const navigateRequest = (offset: -1 | 1) => {
    if (inFlight.current) return;
    const target = adjacentRequest(offset);
    if (!target) return;
    setSelectedKey(target.key);
    setError('');
  };

  const handled = useRef(new Set<string>());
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

  const [hiddenReviews, setHiddenReviews] = useState<Set<string>>(() => new Set());
  const reviews = reviewChats.filter(row => !hiddenReviews.has(reviewKey(row)))
    .map(row => ({ key: reviewKey(row), row }));
  const review = usePagedSelection(reviews);
  const reviewHandled = useRef(new Set<string>());
  const reviewNotice = useTeammateNotice(reviews.map(entry => entry.key), review.currentKey, reviewHandled);
  useEffect(() => {
    const present = new Set(reviewChats.map(reviewKey));
    setHiddenReviews(previous => {
      const next = new Set([...previous].filter(key => present.has(key)));
      return next.size === previous.size ? previous : next;
    });
  }, [reviewChats]);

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
  return (
    <Dialog isOpen={isOpen} onClose={close} title="Notifications"
      showHeaderIcon={false} maxWidth="xl" zIndex={100140} fullScreenOnCompact
      contentScrollable={false} contentClassName="flex flex-col px-4 pb-5 sm:px-6">
      <DialogTabs compact scrollPanel label="Notifications" value={tab} onChange={value => {
        setTab(value as typeof tab);
        if (value === 'settings') setSettingsOpened(true);
      }} items={[
        { id: 'attention', label: <span className="inline-flex items-center gap-2">Needs Attention <CountBadge count={requests.length + invitations.length + todoChats.length} /></span>, icon: <CircleAlert className="h-3.5 w-3.5 shrink-0" /> },
        { id: 'review', label: <span className="inline-flex items-center gap-2">Ready for Review <CountBadge count={reviews.length} /></span>, icon: <ClipboardCheck className="h-3.5 w-3.5 shrink-0" /> },
        { id: 'updates', label: 'Updates', icon: <Bell className="h-3.5 w-3.5 shrink-0" /> },
        { id: 'settings', label: 'Settings', icon: <Settings className="h-3.5 w-3.5 shrink-0" /> },
      ]}>
      <div hidden={tab !== 'settings'}>
        {settingsOpened && <NotificationPreferencesSettings />}
      </div>
      {tab === 'review' && <div className="flex min-h-full flex-col gap-3 py-2">
        {review.selected && (() => {
          const current = review.selected;
          const hide = (completed: boolean) => {
            reviewHandled.current.add(current.key);
            review.select(review.adjacent(1)?.key);
            setHiddenReviews(previous => new Set(previous).add(current.key));
            if (completed) onTodoChatChanged?.();
          };
          const sendReview = (task: () => Promise<void>) => {
            hide(false);
            task().then(() => onTodoChatChanged?.(), failure => {
              reviewHandled.current.delete(current.key);
              setHiddenReviews(previous => { const next = new Set(previous); next.delete(current.key); return next; });
              reviewNotice.flash(`Not sent (${failure instanceof Error ? failure.message : 'unknown error'}). It is back in the list.`);
            });
          };
          return <OversightReviewChat key={review.currentKey} row={current.row}
            onUnavailable={() => hide(false)} onCompleted={() => hide(true)} onSend={sendReview}
            chrome={{
              top: <NotificationPager index={review.index} total={reviews.length} disabled={false}
                onNavigate={offset => review.select(review.adjacent(offset)?.key)} />,
              header: <StageHeader kind="review" chat={<NotificationChatLink compact {...current.row} onOpen={close}
                href={buildEmployeeChatPath(current.row.employeeId, { deviceId: current.row.deviceId, sessionId: current.row.sessionId })} />}
                todos={<ChatTodoButton deviceId={current.row.deviceId} employeeId={current.row.employeeId} sessionId={current.row.sessionId} />} />,
              onOpenScreen: close,
              notice: reviewNotice.notice || undefined,
            }} />;
        })()}
        {notice && <p role="status">{notice}</p>}
        {!review.selected && reviewNotice.notice && <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">{reviewNotice.notice}</p>}
        {!notice && !reviews.length && <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">
          {loading ? 'Loading tasks ready for review…' : 'No tasks are ready for review.'}
        </p>}
      </div>}
      <div hidden={tab !== 'updates'}>
        {tab === 'updates' && <NotificationUpdates />}
      </div>
      <div hidden={tab !== 'attention'} className={`${tab === 'attention' ? 'flex' : 'hidden'} min-h-full flex-col gap-3 py-2`}>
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
        {selected ? (() => {
          const pagerDisabled = Boolean(busy || sendingReply || invitationBusy);
          const top = <NotificationPager index={selectedIndex} total={attention.length}
            disabled={pagerDisabled} onNavigate={navigateRequest} />;
          const chat = <NotificationChatLink compact {...selected.row} onOpen={close} href={selected.kind === 'request' ? selected.row.chatPath
            : buildEmployeeChatPath(selected.row.employeeId, selected.row)} />;
          const teammate = attentionNotice.notice || undefined;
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
              chrome={{ top, notice: teammate, onOpenScreen: close, header: <StageHeader kind="stuck" chat={chat}
                todos={<ChatTodoButton deviceId={stuck.row.deviceId} employeeId={stuck.row.employeeId} sessionId={stuck.row.sessionId} />} /> }}
              onResolved={() => { handled.current.add(stuck.key); onTodoChatChanged?.(); }} />;
          }
          return <OversightRequest key={currentKey} row={selected.row} onClose={close} busy={busy}
            chrome={{ top, notice: teammate, onOpenScreen: close, header: <StageHeader kind={selected.row.kind} chat={chat} error={error}
              todos={<ChatTodoButton deviceId={selected.row.deviceId} employeeId={selected.row.employeeId} sessionId={selected.row.sessionId} />} /> }}
            onDecision={decide} onReplyBusyChange={markReplyBusy} onResolved={() => finish(selected.row)}
            onSend={task => sendInBackground(selected.row, task)} />;
        })() : !notice && !invitations.length && !teamInvitations?.loading && !teamInvitations?.error && <p className="py-6 text-sm text-[var(--aglit-color-secondary)]">
          {attentionNotice.notice || 'No requests to show.'}
        </p>}
        {notice && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">{notice}</p>}
      </div>
      </DialogTabs>
    </Dialog>
  );
}
