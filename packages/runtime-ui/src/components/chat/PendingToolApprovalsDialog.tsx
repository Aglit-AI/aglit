import { useEffect, useRef, useState } from 'react';
import { buildEmployeeChatPath } from '@aglit-ai/types';
import { NativeUserInputCard } from './NativeUserInputCard';
import { submitNativeInputAnswer } from './nativeUserInputReply';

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
} from '../../utils/pendingApprovalGroups';
import { requireTouchId, shouldRequireTouchId } from '../../utils/touchId';
import { detectMobileEmbed } from '../../utils/mobileEmbed';
import { navigateWithinApp } from '../../utils/appNavigation';
import { Dialog } from '../Dialog';
import { resolveSessionAssetSrc } from '../shared/SecureMedia';
import { appendSessionAssetDeviceScope } from '../shared/secureMediaRouting';
import { ToolDetailDialog } from './ToolDetailDialog';
import { rememberApprovalDialogDismissals } from './dialog/useToolApprovalUI';
import { isDisconnectedApprovalError } from '../../utils/disconnectedApproval';

export function PendingToolApprovalsDialog({
  items,
  onClose,
  identity,
  loading = false,
  error = '',
  onRetry,
  onReplyInChat,
  onResolved,
}: {
  items: PendingApprovalItem[];
  onClose: () => void;
  identity: string;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onReplyInChat?: (item: PendingApprovalItem) => boolean;
  onResolved?: (item: PendingApprovalItem) => void;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [resolved, setResolved] = useState<string[]>([]);
  const [disconnected, setDisconnected] = useState<string[]>([]);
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
  const selected = visible.find(item => approvalItemKey(item) === selectedKey) ?? visible[0];
  const close = () => {
    if (inFlight.current) return;
    if (selected) rememberApprovalDialogDismissals(selected.sessionId, [selected.approval.id]);
    onClose();
  };
  const { data: task } = usePersistedTaskMetadata({
    taskId: selected?.taskId,
    sessionId: selected?.sessionId,
    employeeId: selected?.employeeId,
    deviceId: selected?.deviceId,
  });
  const decide = async (item: PendingApprovalItem, action: 'approve' | 'reject', reason = '') => {
    if (inFlight.current || loading) return;
    inFlight.current = true;
    setBusy(action);
    setDecisionError('');
    const startedIdentity = identity;
    try {
      if (action === 'approve' && biometricEnabled && shouldRequireTouchId() && /windows/i.test(navigator.userAgent)) {
        const auth = await requireTouchId('Approve tool execution');
        if (!auth.success) throw new Error('Biometric approval was cancelled.');
      }
      if (!mounted.current || currentIdentity.current !== startedIdentity) return;
      const options = {
        toolExecutionId: item.approval.id,
        sessionId: item.sessionId,
        employeeId: item.employeeId,
        ownerScope: approvalOwnerScope(item),
      };
      const response = action === 'approve'
        ? await approvePendingToolRequest(options)
        : await rejectPendingToolRequest({ ...options, reason });
      if (!response.success || response.isError) {
        throw new Error(response.error || 'The approval service could not confirm the decision.');
      }
      if (mounted.current && currentIdentity.current === startedIdentity) {
        rememberApprovalDialogDismissals(item.sessionId, [item.approval.id]);
        setResolved(previous => [...previous, approvalItemKey(item)]);
        setSelectedKey(null);
        onResolved?.(item);
      }
    } catch (failure) {
      if (mounted.current && currentIdentity.current === startedIdentity) {
        if (action === 'approve' && isDisconnectedApprovalError(failure)) {
          setDisconnected(previous => [...previous, approvalItemKey(item)]);
        } else {
          setDecisionError(failure instanceof Error ? failure.message : 'Unable to resolve this request.');
        }
      }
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
      <Dialog isOpen onClose={close} title="Needs Attention" maxWidth="md">
        <p role="status">{loading ? 'Loading requests…' : error ? 'Requests could not be fully checked.' : 'Nothing needs attention.'}</p>
        {feedback}
      </Dialog>
    );
  const execution = buildExecutionFromPendingApprovalModel(selected.approval);
  const navigation = (
    <div className="-mx-1 overflow-x-auto px-1 pb-1">
      {onReplyInChat ? <button
        type="button"
        onClick={() => {
          close();
          if (onReplyInChat(selected)) return;
          const chatPath = buildEmployeeChatPath(selected.employeeId, {
            sessionId: selected.sessionId, deviceId: selected.deviceId,
          });
          if (!navigateWithinApp(chatPath)) window.location.assign(chatPath);
        }}
        className="mt-2 inline-flex min-h-10 items-center text-xs font-medium underline underline-offset-2"
      >
        Open original chat
      </button> : <a
        href={buildEmployeeChatPath(selected.employeeId, {
          sessionId: selected.sessionId,
          deviceId: selected.deviceId,
        })}
        onClick={close}
        className="mt-2 inline-flex min-h-10 items-center text-xs font-medium underline underline-offset-2"
      >
        Open original chat
      </a>}
      {visible.length > 1 && (
        <button type="button" disabled={Boolean(busy)}
          className="ml-4 min-h-10 text-xs font-medium underline underline-offset-2"
          onClick={() => {
            setDecisionError('');
            setSelectedKey(approvalItemKey(visible[(visible.indexOf(selected) + 1) % visible.length]));
          }}>Skip for now</button>
      )}
      {feedback}
    </div>
  );
  if (selected.approval.type === 'manual') {
    const action = selected.approval;
    return (
      <Dialog isOpen onClose={close} title="Needs Attention" maxWidth="md">
        {navigation}
        <p className="mt-3 text-sm font-medium">{task?.ticketLabel || selected.ticketId || selected.taskId} {task?.title || selected.title}</p>
        {action.userInputRequest ? <NativeUserInputCard key={approvalItemKey(selected)} request={action.userInputRequest}
          takeover={{ resource: action.approvalResource, scope: { employeeId: selected.employeeId, sessionId: selected.sessionId, deviceId: selected.deviceId ?? undefined } }}
          onAnswer={async answers => {
            if (action.employeeId !== selected.employeeId || action.sessionId !== selected.sessionId) {
              throw new Error('The question no longer belongs to this chat.');
            }
            await submitNativeInputAnswer(action, answers, selected.deviceId ?? null);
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
      pendingApproval={disconnected.includes(approvalItemKey(selected))
        ? { ...selected.approval, executionDisconnected: true } : selected.approval}
      sessionId={selected.sessionId}
      employeeId={selected.employeeId}
      deviceId={selected.deviceId}
      approvalContext={[task?.ticketLabel || selected.ticketId || selected.taskId, task?.title || selected.title]
        .filter(Boolean)
        .join(' · ')}
      approvalNavigation={navigation}
      onClose={close}
      onApprove={() => void decide(selected, 'approve')}
      onReject={reason => void decide(selected, 'reject', reason)}
      isApproving={busy === 'approve'}
      isRejecting={busy === 'reject'}
      resolveAssetUrl={path => {
        const scoped = appendSessionAssetDeviceScope(path, selected);
        return resolveSessionAssetSrc([scoped]) ?? scoped;
      }}
      allowBackgroundInteraction
    />
  );
}
