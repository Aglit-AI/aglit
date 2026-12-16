import { isNativeApprovalPausedAction, type SessionPausedAction } from '@aglit-ai/types';

// Informational only. Decisions stay on the selected execution's approval card.
export function OtherChatRequests({ current, requests }: {
  current: SessionPausedAction;
  requests: SessionPausedAction[];
}) {
  if (!current.sessionId || !current.employeeId) return null;
  const others = requests.filter(request =>
    isNativeApprovalPausedAction(request) && request.status === 'pending' &&
    request.sessionId === current.sessionId && request.employeeId === current.employeeId &&
    request.id !== current.id
  );
  if (!others.length) return null;
  return <details className="mt-2 border-t border-[var(--aglit-color-border)] text-sm">
    <summary className="cursor-pointer py-3 font-medium">
      {others.length === 1 ? '1 other request in this chat' : `${others.length} other requests in this chat`}
    </summary>
    <ul className="max-h-56 space-y-3 overflow-y-auto pb-2">
      {others.map(request => <li key={request.id} className="break-words">
        <p className="text-xs font-medium text-[var(--aglit-color-secondary)]">
          {request.executionDisconnected ? 'Ended' : 'Pending'}
          {' · '}{new Date(request.createdAt).toLocaleString()}
        </p>
        <p>{request.approvalRequest || request.message || request.tool?.presentation?.displayName ||
          request.tool?.name || 'Permission request'}</p>
      </li>)}
    </ul>
  </details>;
}
