import { useEffect, useRef, useState } from 'react';
import { buildEmployeeChatPath, isNativeApprovalPausedAction } from '@aglit-ai/types';
import { runtimeAPI } from '../../api/runtime-api';
import { NativeUserInputCard } from './NativeUserInputCard';
import { clearAnsweredNativeInput } from './nativeUserInputReply';

import { usePersistedTaskMetadata } from '../../hooks/usePersistedTaskTitle';
import { useProviderSettingsStore } from '../../stores/providerSettingsStore';
import { buildExecutionFromPendingApprovalModel } from '../../stores/toolPresentationStore';
import {
  approvePendingToolRequest,
  rejectPendingToolRequest,
} from '../../utils/chatApprovalRequests';
import {
  type PendingApprovalItem,
  approvalItemKey,
  approvalOwnerScope,
  decideApprovalSnapshot,
} from '../../utils/pendingApprovalGroups';
import { requireTouchId, shouldRequireTouchId } from '../../utils/touchId';
import { detectMobileEmbed } from '../../utils/mobileEmbed';
import { Dialog } from '../Dialog';
import { resolveSessionAssetSrc } from '../shared/SecureMedia';
import { ToolDetailDialog } from './ToolDetailDialog';
import { rememberApprovalDialogDismissals } from './dialog/useToolApprovalUI';
import { ToolPillDisplay } from './shared/ToolPillDisplay';

export function PendingToolApprovalsDialog({
  items,
  onClose,
  identity,
  loading = false,
  error = '',
  onRetry,
  onReplyInChat,
  onResolved,
  onApproveAll,
}: {
  items: PendingApprovalItem[];
  onClose: () => void;
  identity: string;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onReplyInChat?: (item: PendingApprovalItem) => boolean;
  onResolved?: (item: PendingApprovalItem) => void;
  onApproveAll?: () => void;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [resolved, setResolved] = useState<string[]>([]);
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [decisionError, setDecisionError] = useState('');
  const inFlight = useRef(false);
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    if (detectMobileEmbed() && document.activeElement instanceof HTMLElement &&
        document.activeElement.matches('textarea, input, [contenteditable="true"]')) {
      document.activeElement.blur();
    }
    return () => {
      mounted.current = false;
    };
  }, []);
  const biometricEnabled = useProviderSettingsStore(state => state.biometricToolApprovalEnabled);
  const visible = items.filter(item => !resolved.includes(approvalItemKey(item)));
  const close = () => {
    for (const item of visible)
      rememberApprovalDialogDismissals(item.sessionId, [item.approval.id]);
    onClose();
  };
  const selected = visible.find(item => approvalItemKey(item) === selectedKey) ?? visible[0];
  const { data: task } = usePersistedTaskMetadata({
    taskId: selected?.taskId,
    employeeId: selected?.employeeId,
    deviceId: selected?.deviceId,
  });
  const decide = async (snapshot: PendingApprovalItem[], action: 'approve' | 'reject') => {
    if (inFlight.current || !snapshot.length || loading) return;
    inFlight.current = true;
    for (const item of snapshot)
      rememberApprovalDialogDismissals(item.sessionId, [item.approval.id]);
    setBusy(action);
    setDecisionError('');
    const startedIdentity = identity;
    try {
      if (
        action === 'approve' &&
        biometricEnabled &&
        shouldRequireTouchId() &&
        /windows/i.test(navigator.userAgent)
      ) {
        const auth = await requireTouchId('Approve tool execution');
        if (!auth.success) throw new Error('Biometric approval was cancelled.');
      }
      const result = await decideApprovalSnapshot(
        snapshot,
        async item => {
          const options = {
            toolExecutionId: item.approval.id,
            sessionId: item.sessionId,
            employeeId: item.employeeId,
            ownerScope: approvalOwnerScope(item),
          };
          const response =
            action === 'approve'
              ? await approvePendingToolRequest(options)
              : await rejectPendingToolRequest({
                  ...options,
                  reason: 'Rejected by user from approval dialog',
                });
          if (!response.success || response.isError) {
            throw new Error(response.error || 'The approval service could not confirm the decision. Open the original chat to check the request.');
          }
          if (mounted.current && currentIdentity.current === startedIdentity) {
            setResolved(previous => [...previous, approvalItemKey(item)]);
            onResolved?.(item);
          }
        },
        () => mounted.current && currentIdentity.current === startedIdentity
      );
      if (result.failed.length && mounted.current && currentIdentity.current === startedIdentity)
        setDecisionError(
          result.failed.length === 1 && result.firstError
            ? result.firstError
            : `${result.failed.length} requests could not be resolved. Open the original chats to check the remaining requests.`
        );
    } catch (failure) {
      if (mounted.current && currentIdentity.current === startedIdentity)
        setDecisionError(
          failure instanceof Error ? failure.message : 'Unable to approve tool. Please try again.'
        );
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(null);
    }
  };
  const feedback = (
    <>
      {error || decisionError ? (
        <p role="alert" className="text-[11px] text-red-700">
          {decisionError || error}
        </p>
      ) : null}
      {onRetry && error ? (
        <button type="button" onClick={onRetry} disabled={Boolean(busy)}>
          Retry
        </button>
      ) : null}
    </>
  );
  if (!selected)
    return (
      <Dialog isOpen onClose={close} title="Needs Attention" maxWidth="md" fullScreenOnCompact>
        <p role="status">{loading ? 'Loading requests…' : error ? 'Requests could not be fully checked.' : 'Nothing needs attention.'}</p>
        {feedback}
      </Dialog>
    );
  const execution = buildExecutionFromPendingApprovalModel(selected.approval);
  const navigation = (
    <div className="-mx-1 overflow-x-auto px-1 pb-1">
      <div role="tablist" aria-label="Needs Attention" className="flex w-max min-w-full gap-2">
        {visible.map(item => (
          <button
            key={approvalItemKey(item)}
            type="button"
            role="tab"
            aria-selected={approvalItemKey(item) === approvalItemKey(selected)}
            onClick={() => setSelectedKey(approvalItemKey(item))}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${approvalItemKey(item) === approvalItemKey(selected) ? 'border-neutral-950 bg-neutral-950 text-white' : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-400'}`}
          >
            {item.approval.type === 'manual' ? <span>{item.ticketId || item.title || 'Chat'} · Needs input</span> : <ToolPillDisplay
              tool={buildExecutionFromPendingApprovalModel(item.approval)!}
              maxLabelLength={56}
            />}
          </button>
        ))}
      </div>
      {onReplyInChat ? <button
        type="button"
        onClick={() => {
          close();
          if (!onReplyInChat(selected)) window.location.assign(buildEmployeeChatPath(selected.employeeId, {
            sessionId: selected.sessionId, deviceId: selected.deviceId,
          }));
        }}
        className="mt-2 inline-flex min-h-10 items-center text-xs font-medium underline underline-offset-2"
      >
        Reply in chat
      </button> : <a
        href={buildEmployeeChatPath(selected.employeeId, {
          sessionId: selected.sessionId,
          deviceId: selected.deviceId,
        })}
        onClick={close}
        className="mt-2 inline-flex min-h-10 items-center text-xs font-medium underline underline-offset-2"
      >
        Reply in chat
      </a>}
      {feedback}
    </div>
  );
  if (selected.approval.type === 'manual') {
    const action = selected.approval;
    return (
      <Dialog isOpen onClose={close} title="Needs Attention" maxWidth="md" fullScreenOnCompact>
        {navigation}
        <p className="mt-3 text-sm font-medium">{task?.ticketLabel || selected.ticketId} {task?.title || selected.title}</p>
        {action.userInputRequest ? <NativeUserInputCard key={approvalItemKey(selected)} request={action.userInputRequest}
          onAnswer={async answers => {
            const result = await runtimeAPI.instance.approvePendingTool(action.id, {
              employeeId: selected.employeeId, sessionId: selected.sessionId,
              ownerScope: approvalOwnerScope(selected), userInputAnswers: answers,
            });
            if (!result.success) throw new Error('The question is no longer waiting for an answer.');
            clearAnsweredNativeInput(action, selected.deviceId ?? null);
            setResolved(previous => [...previous, approvalItemKey(selected)]);
            onResolved?.(selected);
          }} /> : <p className="mt-3 whitespace-pre-wrap text-sm">{action.message || 'Open the original chat to continue this request.'}</p>}
      </Dialog>
    );
  }
  return (
    <ToolDetailDialog
      key={approvalItemKey(selected)}
      execution={execution}
      pendingApproval={selected.approval}
      sessionId={selected.sessionId}
      approvalRequest={selected.approval.approvalRequest ?? selected.approval.message}
      approvalContext={[task?.ticketLabel || selected.ticketId, task?.title || selected.title]
        .filter(Boolean)
        .join(' · ')}
      approvalNavigation={navigation}
      onClose={close}
      onApprove={() => void decide([selected], 'approve')}
      onReject={() => void decide([selected], 'reject')}
      onApproveAll={
        onApproveAll ??
        (visible.filter(item => isNativeApprovalPausedAction(item.approval)).length > 1
          ? () => void decide(visible.filter(item => isNativeApprovalPausedAction(item.approval)), 'approve') : undefined)
      }
      isApproving={busy === 'approve'}
      isRejecting={busy === 'reject'}
      resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
      allowBackgroundInteraction
    />
  );
}
