import { NotificationCardHeader, NotificationCardShell, NotificationHeaderContext, notificationAgeLabel } from './notifications/NotificationCardShell';
import { Loader2 } from 'lucide-react';
import { hasNativeNotificationAttention } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { PublicApiClientError } from '@aglit-ai/public-api-client';
import { getPublicAppOrigin } from '../config/service-endpoints';
import { NotificationActions, NotificationActionsContext } from './notifications/NotificationActions';
import { buildEmployeeChatPath, isNativeApprovalPausedAction, type LiveStream, type SessionConversation, type SessionPausedAction } from '@aglit-ai/types';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Bell, ChevronLeft, ChevronRight, Inbox, PartyPopper, Rocket, Settings } from 'lucide-react';
import { DialogTabs } from './DialogTabs';
import type { useTeamInvitations } from '../hooks/useTeamInvitations';

import { tools } from '../generated/tool-client';
import { runtimeAPI } from '../api/runtime-api';
import { NotificationChatLink, NotificationChatTitleLink } from './NotificationChatLink';
import { isTeamRole, teamRoleLabel, teamRoleDescription } from '@aglit-ai/types';
import { useNotificationAttention, type AttentionEntry } from './useNotificationAttention';
import { pendingApprovalItems } from '../utils/pendingApprovalGroups';
import { CountBadge } from './CountBadge';
import { Dialog } from './Dialog';
import { NotificationUpdates } from './NotificationUpdates';
import { notificationDataAttributes, notificationReasonLabel } from './notifications/notificationReasons';
import { isMobileNativeRuntimeView } from '../api/private-native-runtime';
import { DeploysTab, useBlockedPipelines } from './notifications/DeploysTab';
import { NotificationPreferencesSettings } from './settings/NotificationPreferencesSettings';
import { OversightClarification } from './OversightClarification';
import { OversightReply } from './OversightReply';
import { OversightReviewChat } from './OversightReviewChat';
import { OversightStuckEmployee } from './OversightStuckEmployee';
import { useTaskMoreActions } from './notifications/TaskMoreActions';
import { ChatScreenStage, glassPillClass, type StageChrome } from './notifications/ChatScreenStage';
import { playHaptic } from '../utils/haptics';
import { secondaryApprovalActionClass } from './approvalActionStyles';
import {
  type OversightApproval,
  type OpenTodoChat,
  type ReviewChat,
  type OversightItem,
  type OversightResult,
  type SendNotificationAction,
  oversightKey,
} from './approvalOversightModel';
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
  phoneOnly?: boolean;
  onRetryChecks?: () => void;
  onDecision: (row: OversightApproval, action: 'approve' | 'reject', reason?: string) => Promise<OversightResult>;
  onResolved: (row: OversightItem) => void;
  onTodoChatChanged?: () => void;
}

const button = 'min-h-10 rounded-lg border border-[var(--aglit-color-border)] px-3 py-2 text-sm font-medium hover:enabled:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
const primaryButton = 'min-h-10 rounded-lg bg-[var(--aglit-color-primary)] px-3 py-2 text-sm font-medium text-[var(--aglit-color-on-primary)] hover:enabled:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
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
    { revalidateAuthorization: true, notificationRead: true, timeoutMs: 10_000 })
    .then(response => {
      if (response.success === false || !response.conversation) throw new Error('The original chat could not be verified.');
      return response.conversation;
    })
    .catch(async error => {
      // Old Windows hosts can verify pending questions in their own index even
      // when their native reader rejects the path spelling of the transcript.
      if (kind !== 'clarification' || !(error instanceof Error) ||
          error.message !== 'Native history belongs to another home') throw error;
      const result = await tools.p1_chat({
        action: 'list_pending_requests', targets: [{ employee_id: employeeId, session_id: sessionId }],
      }, 'Verify the current question in the original chat', { employeeId, deviceId, persistExecution: false });
      const data = result.data;
      if (!result.success || data?.action !== 'list_pending_requests' || !data.success ||
          !Array.isArray(data.conversations)) throw error;
      if (!data.conversations.length) throw new Error('This request is no longer pending. Reopen Notifications to check for new requests.');
      if (data.conversations.length !== 1) throw error;
      return data.conversations[0] as unknown as SessionConversation;
    })
    .then(chat => {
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
export const ageLabel = notificationAgeLabel;

function StageHeader({ chat, error, at, scope, row, status }: {
  chat: ReactNode; error?: string; at?: string;
  scope?: { deviceId: string; employeeId: string; sessionId: string; taskId?: string };
  row?: Parameters<typeof notificationDataAttributes>[0]; status: string;
}) {
  return <NotificationCardHeader title={chat} status={status} at={at} scope={scope} error={error}
    attributes={row ? notificationDataAttributes(row) : undefined} />;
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


function OversightRequest({ row, busy, chrome, onClose, onDecision, onReplyBusyChange, onResolved, onSend }: {
  row: OversightItem;
  onSend: SendNotificationAction;
  busy: 'approve' | 'reject' | null;
  chrome: StageChrome;
  onClose: () => void;
  onDecision: (row: OversightApproval, action: 'approve' | 'reject', reason?: string) => Promise<void>;
  onReplyBusyChange: (value: boolean) => void;
  onResolved: () => void;
}) {
  const { id, deviceId, employeeId, sessionId, kind } = row;
  const scope = { deviceId, employeeId, sessionId };
  const more = useTaskMoreActions({ row, disabled: Boolean(busy), onResolved, onSend });
  const originalChat = row.kind === 'approval' && !row.canApprove
    ? <NotificationChatTitleLink href={row.chatPath} label="Open original chat" onOpen={onClose} />
    : null;
  const [read, setRead] = useState<PendingRead>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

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
  if (error) {
    // Older Windows hosts can return the question in the authorized inventory
    // while failing to open its transcript. Answers still need a fresh action.
    const reportedQuestion = row.kind === 'clarification' && error === 'Native history belongs to another home'
      ? row.question.trim() : '';
    return stage(<>{chrome.header}<div className="space-y-2">
      {reportedQuestion && <p className="whitespace-pre-wrap break-words text-sm font-semibold leading-snug">{reportedQuestion}</p>}
      <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">
        {reportedQuestion ? 'The computer could not verify the pending request. Retry to answer.' : error}
      </p>
      <button type="button" className={queueAction} onClick={() => setRetry(count => count + 1)}>Retry request</button>
    </div></>);
  }
  if (!read) return stage(<>{chrome.header}<p role="status" className="text-sm text-[var(--aglit-color-secondary)]">Loading request…</p>
    <NotificationActions><div aria-busy="true" className="flex flex-wrap items-center justify-end gap-2">
      <Loader2 size={16} className="mr-auto animate-spin" aria-label="Loading actions" />
      {originalChat ?? (row.kind === 'approval' ? ['Reject', 'Approve'] : ['Answer']).map(label =>
        <button key={label} type="button" disabled className={button}>{label}</button>)}
    </div></NotificationActions></>);
  const pending = read.approval;

  if (row.kind === 'clarification') return stage(<>{chrome.header}{pending.userInputRequest
    ? <OversightClarification row={row} action={pending} onBusyChange={onReplyBusyChange} onAnswered={onResolved} onSend={onSend} />
    : <p className="whitespace-pre-wrap break-words text-sm font-semibold leading-snug">{row.question}</p>}</>);

  const question = resolvePendingApprovalRequest(pending) || pending.message || 'Approve this action?';
  const preview = resolveApprovalPreview(pending, { sessionIdForStreams: sessionId, liveStreams: read.streams, resolveFrame: scopeAsset });
  return <>
    <ApprovalCard approval={pending} question={question} preview={preview} header={chrome.header}
      canDecide={row.canApprove} busy={busy} denialReason={row.denialReason}
      onApprove={() => void onDecision(row, 'approve')} onReject={reason => void onDecision(row, 'reject', reason)}
      moreActions={originalChat ? <>{more.trigger}{originalChat}</> : more.trigger} belowActions={more.panel}
      frame={stage} />
  </>;
}

export function ApprovalOversightDialog({ items, todoChats, reviewChats, ...props }: ApprovalOversightDialogProps) {
  const attentionState = useNotificationAttention({ items, todoChats, reviewChats, teamInvitations: props.teamInvitations, isOpen: props.isOpen });
  return <NotificationAttentionDialog {...props} attentionState={attentionState} />;
}

export function NotificationAttentionDialog({
  isOpen, onClose, loading = false, phoneOnly, teamInvitations, notice, onRetryChecks, onDecision, onResolved, onTodoChatChanged, attentionState,
}: Omit<ApprovalOversightDialogProps, 'items' | 'todoChats' | 'reviewChats'> & { attentionState: ReturnType<typeof useNotificationAttention> }) {
  const { attention, onScreen, handled, pendingActions, retryRequests, setResolved, setHiddenTasks, dismissTaskNotice, invitations, actionCount } = attentionState;
  const [tab, setTab] = useState<'attention' | 'deploys' | 'updates' | 'settings'>('attention');
  const privatePhone = isMobileNativeRuntimeView();
  const blockedPipelines = useBlockedPipelines(isOpen && !privatePhone);
  const [settingsOpened, setSettingsOpened] = useState(false);
  // Decisions run behind the next card, so no card waits on a send.
  const busy: 'approve' | 'reject' | null = null;
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const [sendingReply, setSendingReply] = useState(false);
  const [invitationBusy, setInvitationBusy] = useState<string | null>(null);
  const [invitationError, setInvitationError] = useState<ReactNode>('');
  const decideOwnership = async (request: { teamId: string; requestId: string }, action: 'accept' | 'reject') => {
    if (inFlight.current || !teamInvitations) return;
    inFlight.current = true;
    setInvitationBusy(request.requestId);
    setInvitationError('');
    try { await teamInvitations.decideOwnership(request, action); }
    catch (failure) { setInvitationError(failure instanceof Error ? failure.message : 'Unable to answer this ownership request. Reopen Notifications and try again.'); }
    finally { inFlight.current = false; setInvitationBusy(null); }
  };
  const decideInvitation = async (teamId: string, action: 'accept' | 'reject') => {
    if (inFlight.current || !teamInvitations) return;
    inFlight.current = true;
    setInvitationBusy(teamId);
    setInvitationError('');
    try { await teamInvitations.decide(teamId, action); }
    catch (failure) {
      if (failure instanceof PublicApiClientError && failure.status === 403 &&
          failure.payload && typeof failure.payload === 'object' && 'code' in failure.payload &&
          failure.payload.code === 'human_team_session_required') {
        setInvitationError(<>Your invitation is still pending. Open <a className="underline" href={`${getPublicAppOrigin()}/chats?settings=teams`} target="_blank" rel="noopener noreferrer">Team settings</a>, choose “Confirm it’s you”, then return to Notifications in that browser to accept or reject.</>);
        return;
      }
      if (failure instanceof PublicApiClientError && failure.status === 409) {
        void teamInvitations.refresh();
        setInvitationError('The invitation changed. Review the current role before accepting.');
        return;
      }
      // Show the account server's reason (for example, the team's computers are offline).
      const reason = failure instanceof Error && failure.message.trim() ? failure.message.trim() : '';
      setInvitationError(reason ? 'Could not ' + action + ' this invitation: ' + reason : 'Unable to resolve this invitation. Reopen Notifications and try again.');
    }
    finally { inFlight.current = false; setInvitationBusy(null); }
  };
  const { selected, index: selectedIndex, currentKey, adjacent: adjacentRequest, select: setSelectedKey } =
    usePagedSelection(attention);
  onScreen.current = isOpen ? selected : undefined;

  // Load the neighbouring requests while this one is read, so Next shows them at once.
  const neighbours = selectedIndex >= 0 && attention.length > 1
    ? [...new Set([1, 2, -1].map(offset => attention[(selectedIndex + offset + attention.length) % attention.length]))]
      .filter(entry => entry.key !== currentKey) : [];
  const neighbourKey = neighbours.map(entry => entry.key).join('\n');
  useEffect(() => {
    if (!isOpen || tab !== 'attention') return;
    // A phone shares four native slots across the entire fleet.
    if (hasNativeNotificationAttention()) return;
    for (const entry of neighbours) {
      if (entry.kind === 'request' && entry.row.kind !== 'reply') void readPendingRequest(entry.row).catch(() => undefined);
    }
    // neighbours is identified by neighbourKey.
  }, [neighbourKey, isOpen, tab]);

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
    if (!isOpen || tab !== 'attention') return;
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
  }, [isOpen, tab]);

  const attentionNotice = useTeammateNotice(attention.map(entry => entry.key), currentKey, handled);
  type TaskCard = Exclude<AttentionEntry, { kind: 'invitation' | 'ownership' | 'operational' }>;
  const hiddenSetter = (entry: TaskCard) => entry.kind === 'request' ? setResolved
    : setHiddenTasks;
  const hideCard = (entry: TaskCard) => {
    handled.current.add(entry.key);
    hiddenSetter(entry)(previous => new Set(previous).add(entry.key));
    if (entry.key === onScreen.current?.key) setSelectedKey(adjacentRequest(1)?.key);
    setError('');
  };
  const refreshCard = (entry: TaskCard) => {
    if (entry.kind === 'request') onResolved(entry.row);
    else onTodoChatChanged?.();
  };
  const finish = (entry: TaskCard) => { hideCard(entry); refreshCard(entry); };
  /** The action owns its card until its outcome is known, even when the next card is already visible. */
  const sendInBackground = (entry: TaskCard, work: Parameters<SendNotificationAction>[0], failureLabel = 'Not sent', retryKey?: string) => {
    const { key } = entry;
    if (pendingActions.current.has(key)) return;
    pendingActions.current.add(key);
    const retry = retryKey ? JSON.stringify([key, retryKey]) : null;
    const requestId = (retry && retryRequests.current.get(retry)) || crypto.randomUUID();
    if (retry) retryRequests.current.set(retry, requestId);
    hideCard(entry);
    void Promise.resolve().then(() => work(requestId)).then(() => {
      pendingActions.current.delete(key);
      if (retry) retryRequests.current.delete(retry);
      refreshCard(entry);
    }, failure => {
      pendingActions.current.delete(key);
      handled.current.delete(key);
      hiddenSetter(entry)(previous => { const next = new Set(previous); next.delete(key); return next; });
      const ticket = entry.row.ticketId?.trim().toUpperCase();
      attentionNotice.flash(`${failureLabel}${ticket ? ` (${ticket})` : ''}: ${failure instanceof Error ? failure.message : 'Unknown error'}`);
    });
  };

  const decide = async (row: OversightApproval, action: 'approve' | 'reject', reason?: string) => {
    if (!row.canApprove || inFlight.current || oversightKey(row) !== currentKey) return;
    playHaptic(action === 'approve' ? 'success' : 'warning');
    sendInBackground({ kind: 'request', key: currentKey, row }, async () => {
      const outcome = await onDecision(row, action, reason);
      if (outcome.id !== row.id) throw new Error('The approval response did not match this request.');
      if (outcome.status === 'already_resolved' || outcome.status === 'approved' || outcome.status === 'rejected') return;
      if (outcome.status === 'denied') onResolved(row);
      throw new Error(outcome.message || 'The request could not be resolved.');
    });
  };

  const markReplyBusy = (value: boolean) => {
    inFlight.current = value;
    setSendingReply(value);
  };
  const [actionFooter, setActionFooter] = useState<HTMLDivElement | null>(null);
  const [cardHeader, setCardHeader] = useState<HTMLDivElement | null>(null);
  const close = () => { if (!inFlight.current) onClose(); };
  return (
    <NotificationHeaderContext.Provider value={tab === 'attention' ? cardHeader : null}>
    <NotificationActionsContext.Provider value={tab === 'attention' ? actionFooter : null}>
    <Dialog isOpen={isOpen} onClose={close} title="Notifications"
      showHeaderIcon={false} maxWidth="xl" zIndex={100140} sheetOnCompact
      // Anchored to the top: the dialog hugs each card, and a taller or shorter card
      // only moves the bottom edge, so the tabs and pager stay put while paging.
      className="sm:mt-[8vh] sm:self-start !h-[min(82dvh,48rem)]"
      contentScrollable={false} contentClassName="flex flex-col px-4 !pb-2 sm:px-6"
      // Paging sits centred at the bottom, out of the crowded tab row.
      footer={tab === 'attention' ? <>
        <div ref={setActionFooter} className="empty:hidden px-4 pb-2 sm:px-6" />
        {attentionNotice.notice && <p role="status" className="min-h-7 max-w-full break-words px-4 text-xs font-medium text-[var(--aglit-color-secondary)]">{attentionNotice.notice}</p>}
        {phoneOnly && <p className="px-4 text-xs text-[var(--aglit-color-secondary)]">
          Showing this phone only. Switch to a team computer to see team notifications, or update Aglit.
        </p>}
        {notice && <p role="status" className="max-w-full break-words px-4 text-xs text-[var(--aglit-color-secondary)]">
          {notice}
          {selected && onRetryChecks && <button type="button" onClick={onRetryChecks}
            className="ml-1 min-h-8 px-1 font-medium underline">Check again</button>}
        </p>}
        {selected && attention.length > 1 && <NotificationPager index={selectedIndex} total={attention.length}
          disabled={Boolean(busy || sendingReply || invitationBusy)} onNavigate={navigateRequest} />}
        <p className="px-4 text-center text-xs text-[var(--aglit-color-secondary)]">
          <a href="/tasks" className="font-medium underline" onClick={close}>
            View the whole team&apos;s Tasks board
          </a>
        </p>
      </> : undefined}
      footerClassName="flex shrink-0 flex-col items-stretch !pb-[calc(0.75rem+var(--aglit-native-safe-area-bottom,env(safe-area-inset-bottom)))] pt-3 [&>span]:self-center [&>p]:self-center">
      <DialogTabs compact scrollPanel panelHeader={tab === 'attention' && <div ref={setCardHeader} className="shrink-0 px-4 empty:hidden" />} label="Notifications" value={tab} onChange={value => {
        setTab(value as typeof tab);
        if (value === 'settings') setSettingsOpened(true);
      }} items={[
        { id: 'attention', label: <span className="inline-flex items-center gap-2">For You <CountBadge count={actionCount} /></span>, icon: <Inbox className="h-3.5 w-3.5 shrink-0" /> },
        { id: 'deploys', label: <span className="inline-flex items-center gap-2">Releases <CountBadge count={blockedPipelines.length} /></span>, icon: <Rocket className="h-3.5 w-3.5 shrink-0" /> },
        { id: 'updates', label: 'Updates', icon: <Bell className="h-3.5 w-3.5 shrink-0" /> },
        { id: 'settings', label: 'Settings', icon: <Settings className="h-3.5 w-3.5 shrink-0" /> },
      ]}>
      <div hidden={tab !== 'settings'}>
        {settingsOpened && <NotificationPreferencesSettings />}
      </div>
      <div hidden={tab !== 'deploys'}>
        {tab === 'deploys' && (privatePhone
          ? <p role="status" className="p-6 text-center text-sm">Switch to a team computer to check releases.</p>
          : <DeploysTab blockedPipelines={blockedPipelines} onNavigate={close} />)}
      </div>
      <div hidden={tab !== 'updates'}>
        {tab === 'updates' && <NotificationUpdates />}
      </div>
      <div hidden={tab !== 'attention'} className={`${tab === 'attention' ? 'flex' : 'hidden'} min-h-0 flex-col gap-3 pt-1`}>
        {(invitationError || teamInvitations?.error) && <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">{invitationError || teamInvitations?.error}</p>
          {!invitationError && teamInvitations?.error && (
            <button type="button" className={button} disabled={teamInvitations.loading}
              onClick={() => void teamInvitations.refresh()}>Retry invitations</button>
          )}
        </div>}
        {selected ? (() => {
          if (selected.kind === 'operational') {
            const { row } = selected;
            return <NotificationCardShell key={selected.key}>
              <NotificationCardHeader title={<span className="break-words">{row.title}</span>}
                status={notificationReasonLabel(row.kind)} at={row.requestedAt} attributes={notificationDataAttributes(row)} />
              <p className="break-words text-sm leading-6">{row.detail}</p>
              <NotificationActions>
                <a className={`inline-flex items-center ${button}`} href={row.href} onClick={event => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  close();
                  if (row.open) { event.preventDefault(); row.open(); }
                }}>{row.action}</a>
              </NotificationActions>
            </NotificationCardShell>;
          }
          if (selected.kind === 'invitation') {
            const invitation = selected.row;
            return <NotificationCardShell key={selected.key}>
              <NotificationCardHeader
                title={<span className="block truncate">{invitation.conversation?.ticketId ? `${invitation.conversation.ticketId} · ` : ''}{invitation.teamName}</span>}
                status="Invited you" identity={invitation.invitedBy || invitation.managerName} scope={invitation.conversation}
                at={invitation.invitedAt} />
              <p className="text-sm leading-6">{invitation.invitedBy || invitation.managerName} invited you to join <span className="font-medium">{invitation.teamName}</span>.</p>
              <p className="text-sm leading-6">{isTeamRole(invitation.role)
                ? <><strong>Your role · {teamRoleLabel[invitation.role]}</strong> {teamRoleDescription[invitation.role]}</>
                : 'Role unavailable. Refresh your invitations to check your role.'}</p>
              <NotificationActions><div className="flex flex-wrap gap-2">
                <button type="button" className={primaryButton} disabled={!isTeamRole(invitation.role) || Boolean(invitationBusy || busy || sendingReply)} onClick={() => void decideInvitation(invitation.teamId, 'accept')}>{isTeamRole(invitation.role) ? 'Join as ' + teamRoleLabel[invitation.role] : 'Role unavailable'}</button>
                <button type="button" className={button} disabled={Boolean(invitationBusy || busy || sendingReply)} onClick={() => void decideInvitation(invitation.teamId, 'reject')}>Reject invitation</button>
              </div>
              {invitationBusy === invitation.teamId && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">Saving decision…</p>}
              </NotificationActions>
            </NotificationCardShell>;
          }
          if (selected.kind === 'ownership') {
            const request = selected.row;
            const text = request.requesterEmail === request.recipientEmail
              ? `${request.requesterEmail} has requested to become the owner of ${request.teamName}.`
              : `${request.requesterEmail} has requested to transfer ownership of ${request.teamName} to you.`;
            return <NotificationCardShell key={selected.key}>
              <NotificationCardHeader title={<span className="block truncate">{request.teamName}</span>}
                status="Team ownership" identity={request.requesterEmail} at={request.requestedAt} />
              <p className="text-sm leading-6">{text} The previous owner stays an admin.</p>
              <NotificationActions><div className="flex flex-wrap gap-2">
                <button type="button" className={button} disabled={Boolean(invitationBusy || busy || sendingReply)} onClick={() => void decideOwnership(request, 'accept')}>Accept</button>
                <button type="button" className={button} disabled={Boolean(invitationBusy || busy || sendingReply)} onClick={() => void decideOwnership(request, 'reject')}>Reject</button>
              </div>
              {invitationBusy === request.requestId && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">Saving decision…</p>}
              </NotificationActions>
            </NotificationCardShell>;
          }
          const onSend: SendNotificationAction = (work, label, retryKey) => sendInBackground(selected, work, label, retryKey);
          const chat = <NotificationChatLink compact {...selected.row} onOpen={close} href={selected.kind === 'request' ? selected.row.chatPath
            : buildEmployeeChatPath(selected.row.employeeId, selected.row)} />;
          const dismissNotification = selected.kind === 'request' ? undefined : () => {
            if (inFlight.current || pendingActions.current.has(selected.key) || onScreen.current?.key !== selected.key) return;
            dismissTaskNotice(selected);
            setSelectedKey(adjacentRequest(1)?.key);
            attentionNotice.flash('Notification dismissed on this device.');
          };
          if (selected.kind === 'review') {
            const { row } = selected;
            return <OversightReviewChat key={currentKey} row={row}
              onUnavailable={() => hideCard(selected)} onCompleted={() => finish(selected)} onSend={onSend}
              onDismissNotification={dismissNotification}
              chrome={{ onOpenScreen: close, header: <StageHeader chat={chat} row={row} at={row.raisedAt ?? row.lastReplyAt} status="Ready for review" scope={row} /> }} />;
          }
          if (selected.kind === 'stuck') {
            const { row } = selected;
            const status = row.stopReason === 'reminder' ? 'Paused after reminder'
              : row.stopReason === 'reassignment' ? 'Reassignment pending' : 'Unfinished work';
            return <OversightStuckEmployee key={currentKey} row={row} onSend={onSend} onDismissNotification={dismissNotification}
              chrome={{ onOpenScreen: close, header: <StageHeader chat={chat} row={row} at={row.raisedAt ?? row.lastReplyAt} status={status} scope={row} /> }}
              onResolved={() => finish(selected)} />;
          }
          return <OversightRequest key={currentKey} row={selected.row} onClose={close} busy={busy}
            chrome={{ onOpenScreen: close, header: <StageHeader chat={chat} row={selected.row} error={error} at={selected.row.requestedAt} scope={selected.row} status={selected.row.kind === 'approval' ? selected.row.canApprove ? 'Needs approval' : 'Review in original chat' : selected.row.kind === 'clarification' ? 'Needs input' : 'Needs a reply'} /> }}
            onDecision={decide} onReplyBusyChange={markReplyBusy} onResolved={() => finish(selected)}
            onSend={onSend} />;
        })() : loading || teamInvitations?.loading ? (
          <p role="status" className="py-6 text-center text-sm text-[var(--aglit-color-secondary)]">Loading notifications…</p>
        ) : notice ? (
          <div className="flex flex-col items-center gap-3 px-4 py-6 text-center">
            <p role="status" className="text-sm">The notification check is incomplete.</p>
            {onRetryChecks && <button type="button" className={button} onClick={onRetryChecks}>Check again</button>}
          </div>
        ) : phoneOnly ? (
          <p role="status" className="p-6 text-center text-sm">No pending requests on this phone.</p>
        ) : !invitations.length && !teamInvitations?.error && (
            <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
                <PartyPopper aria-hidden="true" size={32} strokeWidth={1.6} className="text-[var(--aglit-color-secondary)]" />
                <p className="text-sm font-medium">Good job! Nothing for you to do here.</p>
              </div>
        )}
      </div>
      </DialogTabs>
    </Dialog>
    </NotificationActionsContext.Provider>
    </NotificationHeaderContext.Provider>
  );
}
