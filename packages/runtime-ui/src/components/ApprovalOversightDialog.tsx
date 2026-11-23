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
import { OversightStuckEmployee } from './OversightStuckEmployee';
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

const button = 'min-h-10 rounded-lg border border-neutral-300 px-3 py-2 text-sm font-medium hover:enabled:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
const queueAction = `${secondaryApprovalActionClass} min-w-0 flex-1 basis-0`;
const pagerButton = 'inline-flex size-9 items-center justify-center rounded-full border border-neutral-300 text-neutral-700 hover:enabled:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';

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

  useEffect(() => {
    if (kind === 'reply') return;
    const controller = new AbortController();
    setError('');
    setPending(undefined);
    const scope = { deviceId, employeeId, sessionId };
    void runtimeAPI.instance.getChat(sessionId, employeeId,
      { includeMessages: false, includeToolExecutions: true, toolExecutionLimit: 1 }, deviceId,
      { revalidateAuthorization: true, timeoutMs: 10_000, signal: controller.signal })
      .then(response => {
        if (controller.signal.aborted) return;
        const chat = response.conversation;
        if (response.success === false || !chat) throw new Error('The original chat could not be verified.');
        const action = pendingApprovalItems(chat, scope)
          .find(item => item.approval.id === id &&
            (kind === 'approval' ? isNativeApprovalPausedAction(item.approval) : item.approval.type === 'manual'));
        if (!action) throw new Error('This request is no longer pending. Reopen Notifications to check for new requests.');
        setPending(action.approval);
      })
      .catch(failure => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Unable to load the request.');
      });
    return () => controller.abort();
  }, [id, deviceId, employeeId, sessionId, kind, retry]);

  if (row.kind === 'reply') return (
    <>
      <OversightReply row={row} onBusyChange={onReplyBusyChange} onAnswered={onResolved} />
    </>
  );
  if (error) return (
    <div className="space-y-2">
      <p role="alert" className="text-sm text-red-700">{error}</p>
      <div className="flex items-center gap-2">
        <button type="button" className={queueAction} onClick={() => setRetry(count => count + 1)}>Retry request</button>
      </div>
    </div>
  );
  if (!pending) return (
    <div className="space-y-2">
      <p role="status" className="text-sm text-neutral-600">Loading request…</p>
    </div>
  );

  if (row.kind === 'clarification') return (
    <>
      {pending.userInputRequest ? <OversightClarification row={row} action={pending} onBusyChange={onReplyBusyChange} onAnswered={onResolved} /> :
        <p className="whitespace-pre-wrap break-words text-sm">{row.question}</p>}
    </>
  );

  return (
    <>
      {!row.canApprove && row.denialReason && <p className="text-sm text-neutral-600">{row.denialReason}</p>}
      <ToolDetailDialog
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
    </>
  );
}

export function ApprovalOversightDialog({
  isOpen, onClose, items, todoChats = [], reviewChats = [], teamInvitations, notice, onDecision, onResolved, onTodoChatChanged,
}: ApprovalOversightDialogProps) {
  const [tab, setTab] = useState<'attention' | 'review' | 'updates' | 'settings'>('attention');
  const [settingsOpened, setSettingsOpened] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string>();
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
  const selected = requests.find(item => oversightKey(item) === selectedKey) ?? requests[0];
  const currentKey = selected && oversightKey(selected);
  useEffect(() => {
    if (currentKey && currentKey !== selectedKey) setSelectedKey(currentKey);
  }, [currentKey, selectedKey]);
  const selectedIndex = selected ? requests.indexOf(selected) : -1;
  const adjacentRequest = (offset: -1 | 1) => selectedIndex >= 0 && requests.length > 1
    ? requests[(selectedIndex + offset + requests.length) % requests.length]
    : undefined;

  const navigateRequest = (offset: -1 | 1) => {
    if (inFlight.current) return;
    const target = adjacentRequest(offset);
    if (!target) return;
    setSelectedKey(oversightKey(target));
    setError('');
  };

  const finish = (row: OversightItem) => {
    const key = oversightKey(row);
    setResolved(previous => new Set(previous).add(key));
    if (key === currentKey) {
      const nextRequest = adjacentRequest(1);
      setSelectedKey(nextRequest && oversightKey(nextRequest));
    }
    setError('');
    onResolved(row);
  };

  const decide = async (row: OversightApproval, action: 'approve' | 'reject', reason?: string) => {
    if (inFlight.current || oversightKey(row) !== currentKey || !row.canApprove) return;
    inFlight.current = true;
    setBusy(action);
    setError('');
    try {
      const outcome = await onDecision(row, action, reason);
      if (outcome.id !== row.id) throw new Error('The approval response did not match this request.');
      if (outcome.status === 'approved' || outcome.status === 'rejected' || outcome.status === 'already_resolved') {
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
      showHeaderIcon={false} maxWidth="xl" zIndex={100140} fullScreenOnCompact contentClassName="px-4 pb-5 sm:px-6">
      <DialogTabs compact label="Notifications" value={tab} onChange={value => {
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
        {reviewChats.map(row => <div key={JSON.stringify([row.deviceId, row.employeeId, row.taskId])}>
          <NotificationChatLink {...row} href={buildEmployeeChatPath(row.employeeId, { deviceId: row.deviceId, sessionId: row.sessionId })} onOpen={close} />
        </div>)}
        {notice && <p role="status">{notice}</p>}
        {!notice && !reviewChats.length && <p className="text-sm text-neutral-600">No tasks are ready for review.</p>}
      </div>}
      <div hidden={tab !== 'updates'}>
        {tab === 'updates' && <NotificationUpdates onOpenChat={close} />}
      </div>
      <div hidden={tab !== 'attention'} className="space-y-3">
        {invitations.map(invitation => <section key={invitation.teamId} className="space-y-3 rounded-xl border border-neutral-200 p-4">
          <h3 className="text-sm font-semibold">Invitation to {invitation.teamName}</h3>
          <p className="text-sm text-neutral-600">{invitation.managerName} invited you to join this team.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={Boolean(invitationBusy || busy || sendingReply)} onClick={() => void decideInvitation(invitation.teamId, 'accept')}>Accept invitation</button>
            <button type="button" className={button} disabled={Boolean(invitationBusy || busy || sendingReply)} onClick={() => void decideInvitation(invitation.teamId, 'reject')}>Reject invitation</button>
          </div>
          {invitationBusy === invitation.teamId && <p role="status" className="text-xs text-neutral-500">Saving decision…</p>}
        </section>)}
        {(invitationError || teamInvitations?.error) && <p role="alert" className="text-sm text-red-700">{invitationError || teamInvitations?.error}</p>}
        {selected ? (
          <>
            <div className="flex items-start justify-between gap-3">
              <NotificationChatLink {...selected} href={selected.chatPath} onOpen={close} />
              <div className="flex shrink-0 items-center gap-2">
                {requests.length > 1 && <button type="button" className={pagerButton} aria-label="Previous request"
                  disabled={Boolean(busy || sendingReply || invitationBusy)} onClick={() => navigateRequest(-1)}>
                  <ChevronLeft size={16} aria-hidden="true" />
                </button>}
                <span aria-live="polite" className="whitespace-nowrap text-xs tabular-nums text-neutral-600">{selectedIndex + 1} / {requests.length}</span>
                {requests.length > 1 && <button type="button" className={pagerButton} aria-label="Next request"
                  disabled={Boolean(busy || sendingReply || invitationBusy)} onClick={() => navigateRequest(1)}>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>}
              </div>
            </div>
            <OversightRequest key={currentKey} row={selected} onClose={close} busy={busy}
              onDecision={decide} onReplyBusyChange={markReplyBusy} onResolved={() => finish(selected)} />
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          </>
        ) : !notice && !invitations.length && !todoChats.length && !teamInvitations?.loading && !teamInvitations?.error && <p className="py-6 text-sm text-neutral-600">No requests to show.</p>}
        {todoChats.length > 0 && <section className="space-y-2" aria-label="Stuck employees">
          {todoChats.map(row => <OversightStuckEmployee key={JSON.stringify([row.deviceId, row.employeeId, row.sessionId])}
            row={row} onOpen={close} onResolved={() => onTodoChatChanged?.()} />)}
        </section>}
        {notice && <p role="status" className="text-xs text-neutral-500">{notice}</p>}
      </div>
      </DialogTabs>
    </Dialog>
  );
}
