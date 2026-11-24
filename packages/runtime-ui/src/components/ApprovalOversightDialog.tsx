import { buildEmployeeChatPath, isNativeApprovalPausedAction, type SessionPausedAction } from '@aglit-ai/types';
import { useEffect, useRef, useState } from 'react';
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
import { OversightOpenScreen } from './OversightOpenScreen';
import { SwipeDecision } from './SwipeDecision';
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
import { resolveSessionAssetSrc } from './shared/SecureMedia';
import { appendSessionAssetDeviceScope } from './shared/secureMediaRouting';

export interface ApprovalOversightDialogProps {
  isOpen: boolean;
  onClose: () => void;
  items: readonly OversightItem[];
  reviewChats?: readonly ReviewChat[];
  todoChats?: readonly OpenTodoChat[];
  teamInvitations?: ReturnType<typeof useTeamInvitations>;
  notice?: string;
  onDecision: (row: OversightApproval, action: 'approve' | 'reject', reason?: string) => Promise<OversightResult>;
  onResolved: (row: OversightItem) => void;
  onTodoChatChanged?: () => void;
}

const button = 'min-h-10 rounded-lg border border-[var(--aglit-color-border)] px-3 py-2 text-sm font-medium hover:enabled:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
const queueAction = `${secondaryApprovalActionClass} min-w-0 flex-1 basis-0`;
const pagerButton = 'inline-flex size-9 items-center justify-center rounded-full border border-[var(--aglit-color-border)] text-[var(--aglit-color-text)] hover:enabled:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';

// One verified read per pending request, shared by the open card and the
// prefetch of its neighbours, so paging through Notifications does not wait.
const PREVIEW_REUSE_MS = 60_000;
const previewReads = new Map<string, { at: number; promise: Promise<SessionPausedAction> }>();
function readPendingRequest(row: OversightItem, fresh = false): Promise<SessionPausedAction> {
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
      return action.approval;
    });
  const entry = { at: now, promise };
  previewReads.set(key, entry);
  promise.catch(() => { if (previewReads.get(key) === entry) previewReads.delete(key); });
  return promise;
}

/** One card at a time: previous, position and next. */
function NotificationPager({ index, total, disabled, onNavigate }: {
  index: number; total: number; disabled: boolean; onNavigate: (offset: -1 | 1) => void;
}) {
  return <div className="flex items-center justify-center gap-2">
    {total > 1 && <button type="button" className={pagerButton} aria-label="Previous"
      disabled={disabled} onClick={() => onNavigate(-1)}>
      <ChevronLeft size={16} aria-hidden="true" />
    </button>}
    <span aria-live="polite" className="whitespace-nowrap text-xs tabular-nums text-[var(--aglit-color-secondary)]">{index + 1} / {total}</span>
    {total > 1 && <button type="button" className={pagerButton} aria-label="Next"
      disabled={disabled} onClick={() => onNavigate(1)}>
      <ChevronRight size={16} aria-hidden="true" />
    </button>}
  </div>;
}

type AttentionEntry =
  | { kind: 'request'; key: string; row: OversightItem }
  | { kind: 'stuck'; key: string; row: OpenTodoChat };

const stuckKey = (row: OpenTodoChat) => JSON.stringify(['stuck', row.deviceId, row.employeeId, row.sessionId]);
const reviewKey = (row: ReviewChat) => JSON.stringify([row.deviceId, row.employeeId, row.sessionId, row.taskId]);

/** Keep the selection; when it leaves the queue, stay at the same position. */
function usePagedSelection<T extends { key: string }>(entries: readonly T[]) {
  const [selectedKey, setSelectedKey] = useState<string>();
  const lastIndex = useRef(0);
  const found = entries.findIndex(entry => entry.key === selectedKey);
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
  return { selected, index, currentKey, adjacent, select: (key: string | undefined) => setSelectedKey(key) };
}

function OversightRequest({ row, busy, onClose, onDecision, onReplyBusyChange, onResolved }: {
  row: OversightItem;
  busy: 'approve' | 'reject' | null;
  onClose: () => void;
  onDecision: (row: OversightApproval, action: 'approve' | 'reject', reason?: string) => Promise<void>;
  onReplyBusyChange: (value: boolean) => void;
  onResolved: () => void;
}) {
  const { id, deviceId, employeeId, sessionId, kind } = row;
  const [pending, setPending] = useState<SessionPausedAction>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [rejectRequestKey, setRejectRequestKey] = useState(0);

  useEffect(() => {
    if (kind === 'reply') return;
    let current = true;
    setError('');
    setPending(undefined);
    // A retry must not reuse the failed or outdated read.
    readPendingRequest(row, retry > 0).then(
      approval => { if (current) setPending(approval); },
      failure => { if (current) setError(failure instanceof Error ? failure.message : 'Unable to load the request.'); },
    );
    return () => { current = false; };
    // row is identified by these fields.
  }, [id, deviceId, employeeId, sessionId, kind, retry]);

  if (row.kind === 'reply') return (
    <>
      <OversightReply row={row} onBusyChange={onReplyBusyChange} onAnswered={onResolved} />
    </>
  );
  if (error) return (
    <div className="space-y-2">
      <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">{error}</p>
      <div className="flex items-center gap-2">
        <button type="button" className={queueAction} onClick={() => setRetry(count => count + 1)}>Retry request</button>
      </div>
    </div>
  );
  if (!pending) return (
    <div className="space-y-2">
      <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">Loading request…</p>
    </div>
  );

  if (row.kind === 'clarification') return (
    <>
      {pending.userInputRequest ? <OversightClarification row={row} action={pending} onBusyChange={onReplyBusyChange} onAnswered={onResolved} /> :
        <p className="whitespace-pre-wrap break-words text-sm">{row.question}</p>}
    </>
  );

  return (
    <SwipeDecision disabled={!row.canApprove || Boolean(busy)}
      onApprove={() => void onDecision(row, 'approve')} onReject={() => setRejectRequestKey(key => key + 1)}>
      {!row.canApprove && row.denialReason && <p className="text-sm text-[var(--aglit-color-secondary)]">{row.denialReason}</p>}
      <ToolDetailDialog
        requireRejectionReason
        rejectRequestKey={rejectRequestKey}
        inlineApproval
        execution={buildExecutionFromPendingApprovalModel(pending)}
        pendingApproval={pending}
        approvalRequest={resolvePendingApprovalRequest(pending)}
        sessionId={sessionId}
        employeeId={employeeId}
        deviceId={deviceId}
        onClose={onClose}
        onApprove={() => void onDecision(row, 'approve')}
        onReject={reason => void onDecision(row, 'reject', reason)}
        isApproving={busy === 'approve'}
        isRejecting={busy === 'reject'}
        canDecide={row.canApprove}
        resolveAssetUrl={value => {
          const scoped = appendSessionAssetDeviceScope(value, { deviceId, employeeId });
          return resolveSessionAssetSrc([scoped]) ?? scoped;
        }}
      />
    </SwipeDecision>
  );
}

export function ApprovalOversightDialog({
  isOpen, onClose, items, todoChats = [], reviewChats = [], teamInvitations, notice, onDecision, onResolved, onTodoChatChanged,
}: ApprovalOversightDialogProps) {
  const [tab, setTab] = useState<'attention' | 'review' | 'updates' | 'settings'>('attention');
  const [settingsOpened, setSettingsOpened] = useState(false);
  const [resolved, setResolved] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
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
  const attention: AttentionEntry[] = [
    ...requests.map(row => ({ kind: 'request' as const, key: oversightKey(row), row })),
    ...todoChats.map(row => ({ kind: 'stuck' as const, key: stuckKey(row), row })),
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

  const finish = (row: OversightItem) => {
    const key = oversightKey(row);
    setResolved(previous => new Set(previous).add(key));
    if (key === currentKey) setSelectedKey(adjacentRequest(1)?.key);
    setError('');
    onResolved(row);
  };

  const [hiddenReviews, setHiddenReviews] = useState<Set<string>>(() => new Set());
  const reviews = reviewChats.filter(row => !hiddenReviews.has(reviewKey(row)))
    .map(row => ({ key: reviewKey(row), row }));
  const review = usePagedSelection(reviews);
  useEffect(() => {
    const present = new Set(reviewChats.map(reviewKey));
    setHiddenReviews(previous => {
      const next = new Set([...previous].filter(key => present.has(key)));
      return next.size === previous.size ? previous : next;
    });
  }, [reviewChats]);

  const decide = async (row: OversightApproval, action: 'approve' | 'reject', reason?: string) => {
    if (inFlight.current || oversightKey(row) !== currentKey || !row.canApprove) return;
    inFlight.current = true;
    setBusy(action);
    setError('');
    try {
      const outcome = await onDecision(row, action, reason);
      if (outcome.id !== row.id) throw new Error('The approval response did not match this request.');
      if (outcome.status === 'approved' || outcome.status === 'rejected' || outcome.status === 'already_resolved') {
        if (outcome.status !== 'already_resolved') playHaptic(outcome.status === 'approved' ? 'success' : 'warning');
        finish(row);
      } else {
        setError(outcome.message || 'The request could not be resolved.');
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The request could not be resolved.');
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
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
        { id: 'review', label: 'Ready for Review', icon: <ClipboardCheck className="h-3.5 w-3.5 shrink-0" /> },
        { id: 'updates', label: 'Updates', icon: <Bell className="h-3.5 w-3.5 shrink-0" /> },
        { id: 'settings', label: 'Settings', icon: <Settings className="h-3.5 w-3.5 shrink-0" /> },
      ]}>
      <div hidden={tab !== 'settings'}>
        {settingsOpened && <NotificationPreferencesSettings />}
      </div>
      {tab === 'review' && <div className="space-y-3 py-2">
        {review.selected && <>
          <div>
            <NotificationChatLink {...review.selected.row} href={buildEmployeeChatPath(review.selected.row.employeeId,
              { deviceId: review.selected.row.deviceId, sessionId: review.selected.row.sessionId })} />
          </div>
          <OversightReviewChat key={review.currentKey} row={review.selected.row} onUnavailable={() => {
            const unavailable = review.selected;
            if (!unavailable) return;
            review.select(review.adjacent(1)?.key);
            setHiddenReviews(previous => new Set(previous).add(unavailable.key));
          }} onCompleted={() => {
            const completed = review.selected;
            if (!completed) return;
            review.select(review.adjacent(1)?.key);
            setHiddenReviews(previous => new Set(previous).add(completed.key));
            onTodoChatChanged?.();
          }} />
          <NotificationPager index={review.index} total={reviews.length} disabled={false}
            onNavigate={offset => review.select(review.adjacent(offset)?.key)} />
        </>}
        {notice && <p role="status">{notice}</p>}
        {!notice && !reviews.length && <p className="text-sm text-[var(--aglit-color-secondary)]">No tasks are ready for review.</p>}
      </div>}
      <div hidden={tab !== 'updates'}>
        {tab === 'updates' && <NotificationUpdates />}
      </div>
      <div hidden={tab !== 'attention'} className="space-y-3">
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
        {selected ? (
          <>
            <div className="flex min-w-0 items-start justify-between gap-2">
              <NotificationChatLink {...selected.row} href={selected.kind === 'request' ? selected.row.chatPath
                : buildEmployeeChatPath(selected.row.employeeId, selected.row)} />
              {selected.kind === 'request' && <OversightOpenScreen row={selected.row} onOpen={close} className="shrink-0" />}
            </div>
            {selected.kind === 'request' ? <>
              <OversightRequest key={currentKey} row={selected.row} onClose={close} busy={busy}
                onDecision={decide} onReplyBusyChange={markReplyBusy} onResolved={() => finish(selected.row)} />
              {error && <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">{error}</p>}
            </> : <OversightStuckEmployee key={currentKey}
              row={selected.row} onOpenScreen={close} onResolved={() => onTodoChatChanged?.()} />}
            <NotificationPager index={selectedIndex} total={attention.length}
              disabled={Boolean(busy || sendingReply || invitationBusy)} onNavigate={navigateRequest} />
          </>
        ) : !notice && !invitations.length && !teamInvitations?.loading && !teamInvitations?.error && <p className="py-6 text-sm text-[var(--aglit-color-secondary)]">No requests to show.</p>}
        {notice && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">{notice}</p>}
      </div>
      </DialogTabs>
    </Dialog>
  );
}
