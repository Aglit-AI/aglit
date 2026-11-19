import { isNativeApprovalPausedAction, type SessionPausedAction } from '@aglit-ai/types';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

import { runtimeAPI } from '../api/runtime-api';
import { usePersistedTaskMetadata } from '../hooks/usePersistedTaskTitle';
import { buildExecutionFromPendingApprovalModel } from '../stores/toolPresentationStore';
import { pendingApprovalItems } from '../utils/pendingApprovalGroups';
import { CountBadge } from './CountBadge';
import { Dialog } from './Dialog';
import { NotificationUpdates } from './NotificationUpdates';
import { OversightClarification } from './OversightClarification';
import { OversightReply } from './OversightReply';
import {
  type OversightApproval,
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
  hasMoreChats?: boolean;
  loadingChats?: boolean;
  notice?: string;
  onLoadMoreChats?: () => void;
  onDecision: (row: OversightApproval, action: 'approve' | 'reject', reason?: string) => Promise<OversightResult>;
  onResolved: (row: OversightItem) => void;
  onRefresh: () => void;
}

function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const current = tabs.findIndex(button => button === event.target);
  if (current < 0) return;
  let next: number;
  switch (event.key) {
    case 'ArrowLeft': next = (current + tabs.length - 1) % tabs.length; break;
    case 'ArrowRight': next = (current + 1) % tabs.length; break;
    case 'Home': next = 0; break;
    case 'End': next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}

const button = 'min-h-10 rounded-lg border border-neutral-300 px-3 py-2 text-sm font-medium hover:enabled:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
const tabButton = `${button} shrink-0 whitespace-nowrap aria-selected:border-neutral-950 aria-selected:bg-neutral-950 aria-selected:text-white`;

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
      { includeMessages: false, includeToolExecutions: false }, deviceId,
      { revalidateAuthorization: true, timeoutMs: 10_000, signal: controller.signal })
      .then(response => {
        if (controller.signal.aborted) return;
        const chat = response.conversation;
        if (response.success === false || !chat) throw new Error('The original chat could not be verified.');
        const action = pendingApprovalItems(chat, scope)
          .find(item => item.approval.id === id &&
            (kind === 'approval' ? isNativeApprovalPausedAction(item.approval) : item.approval.type === 'manual'));
        if (!action) throw new Error('This request is no longer pending. Refresh to check for new requests.');
        setPending(action.approval);
      })
      .catch(failure => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Unable to load the request.');
      });
    return () => controller.abort();
  }, [id, deviceId, employeeId, sessionId, kind, retry]);

  const { data: task } = usePersistedTaskMetadata({
    taskId: row.taskId, sessionId, employeeId, deviceId,
    enabled: !row.ticketId || !row.taskName,
  });
  const taskContext = [row.ticketId || task?.ticketLabel || row.taskId, row.taskName || task?.title]
    .filter(Boolean).join(' · ');
  if (row.kind === 'reply') return (
    <>
      {taskContext && <p className="text-sm font-semibold">{taskContext}</p>}
      <OversightReply row={row} onBusyChange={onReplyBusyChange} onAnswered={onResolved} />
    </>
  );
  if (error) return (
    <div className="space-y-2">
      {taskContext && <p className="text-sm font-medium">{taskContext}</p>}
      <p role="alert" className="text-sm text-red-700">{error}</p>
      <button type="button" className={button} onClick={() => setRetry(count => count + 1)}>Retry request</button>
    </div>
  );
  if (!pending) return <p role="status" className="text-sm text-neutral-600">Loading request…</p>;

  if (row.kind === 'clarification') return (
    <>
      {taskContext && <p className="text-sm font-medium">{taskContext}</p>}
      {pending.userInputRequest ? <OversightClarification row={row} action={pending} onBusyChange={onReplyBusyChange} onAnswered={onResolved} /> :
        <p className="whitespace-pre-wrap break-words text-sm">{row.question}</p>}
    </>
  );

  return (
    <>
      {!row.canApprove && row.denialReason && <p className="text-sm text-neutral-600">{row.denialReason}</p>}
      <ToolDetailDialog
        inlineApproval
        approvalContext={taskContext}
        execution={buildExecutionFromPendingApprovalModel(pending)}
        pendingApproval={pending}
        approvalRequest={resolvePendingApprovalRequest(pending) || row.reason}
        sessionId={sessionId}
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
  isOpen, onClose, items, notice, hasMoreChats, loadingChats, onLoadMoreChats, onDecision, onResolved, onRefresh,
}: ApprovalOversightDialogProps) {
  const [tab, setTab] = useState<'attention' | 'updates'>('attention');
  const id = useId();
  const [selectedKey, setSelectedKey] = useState<string>();
  const [resolved, setResolved] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const [sendingReply, setSendingReply] = useState(false);

  const requests = items.filter(item => !resolved.has(oversightKey(item)))
    .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  const selected = requests.find(item => oversightKey(item) === selectedKey) ?? requests[0];
  const currentKey = selected && oversightKey(selected);
  useEffect(() => {
    if (currentKey && currentKey !== selectedKey) setSelectedKey(currentKey);
  }, [currentKey, selectedKey]);
  const nextRequest = selected && requests.length > 1
    ? requests[(requests.indexOf(selected) + 1) % requests.length]
    : undefined;

  const finish = (row: OversightItem) => {
    const key = oversightKey(row);
    setResolved(previous => new Set(previous).add(key));
    if (key === currentKey) setSelectedKey(nextRequest && oversightKey(nextRequest));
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
      showHeaderIcon={false} maxWidth="3xl" zIndex={100140} fullScreenOnCompact contentClassName="px-4 sm:px-6">
      <div className="sticky top-0 z-10 border-b border-neutral-200 bg-white py-3">
        <div role="tablist" aria-label="Notifications" className="flex gap-2 overflow-x-auto px-0.5 py-0.5" onKeyDown={navigateTabs}>
          {(['attention', 'updates'] as const).map(value => (
            <button key={value} type="button" role="tab" id={`${id}-${value}-tab`}
              aria-selected={tab === value} aria-controls={`${id}-${value}`} tabIndex={tab === value ? 0 : -1}
              className={tabButton} onClick={() => setTab(value)}>
              {value === 'attention' ? <span className="inline-flex items-center gap-2">
                Needs Attention <CountBadge count={requests.length} />
              </span> : 'Updates'}
            </button>
          ))}
        </div>
      </div>
      <div id={`${id}-updates`} role="tabpanel" aria-labelledby={`${id}-updates-tab`} hidden={tab !== 'updates'} className="py-4">
        {tab === 'updates' && <NotificationUpdates />}
      </div>
      <div id={`${id}-attention`} role="tabpanel" aria-labelledby={`${id}-attention-tab`} hidden={tab !== 'attention'} className="space-y-4 py-4">
        {notice && <p role="status" className="text-sm text-neutral-600">{notice}</p>}
        {selected ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <a className="text-sm font-medium text-neutral-700 underline" href={selected.chatPath}>Open original chat</a>
              {nextRequest && <button type="button" className={button} disabled={Boolean(busy || sendingReply)} onClick={() => {
                setSelectedKey(oversightKey(nextRequest));
                setError('');
              }}>Skip for now</button>}
            </div>
            <OversightRequest key={currentKey} row={selected} onClose={close} busy={busy}
              onDecision={decide} onReplyBusyChange={markReplyBusy} onResolved={() => finish(selected)} />
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          </>
        ) : !notice && <p className="py-6 text-sm text-neutral-600">Nothing needs attention.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={button} disabled={Boolean(busy || sendingReply || loadingChats)} onClick={() => {
            setError('');
            onRefresh();
          }}>Refresh</button>
          {hasMoreChats && onLoadMoreChats &&
            <button type="button" className={button} disabled={Boolean(busy || sendingReply || loadingChats)} onClick={onLoadMoreChats}>Load more requests</button>}
        </div>
      </div>
    </Dialog>
  );
}
