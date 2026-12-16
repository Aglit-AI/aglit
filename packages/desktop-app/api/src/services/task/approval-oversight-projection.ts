import type { RuntimeApi, SessionPausedAction } from '@aglit-ai/types';

type Context = RuntimeApi.ApprovalOversightContext;
type Eligibility = { canApprove: boolean; canBatchApprove?: boolean; denialReason?: string };

/** Serialization only. The caller must authorize inventory access through the consolidated
 * boundary and resolve canonical task/chat metadata before calling. This grants no authority.
 * No arguments, previews, secrets, or guessed ticket/chat identifiers leave this projection.
 */
export function projectApprovalOversight(
  context: Context,
  actions: readonly SessionPausedAction[],
  policy: {
    eligibility: (action: SessionPausedAction) => Eligibility;
    sanitizedReason: (action: SessionPausedAction) => string;
  }
): RuntimeApi.ApprovalOversightItem[] {
  if (
    ![context.deviceId, context.employeeId, context.sessionId].every(
      value => typeof value === 'string' && value.trim().length > 0
    ) ||
    !isOriginalChatPath(context.chatPath)
  ) {
    throw new Error('Original authorized chat scope is required.');
  }
  // Explicitly select contract fields. Do not spread storage or authorization records.
  const owner: Context = {
    deviceId: context.deviceId,
    employeeId: context.employeeId,
    sessionId: context.sessionId,
    chatPath: context.chatPath,
    ...(context.taskId ? { taskId: context.taskId } : {}),
    ...(context.ticketId ? { ticketId: context.ticketId } : {}),
    ...(context.taskName ? { taskName: context.taskName } : {}),
  };
  const seen = new Set<string>();
  const items: RuntimeApi.ApprovalOversightItem[] = [];
  for (const action of actions) {
    if (
      action.status !== 'pending' ||
      action.employeeId !== owner.employeeId ||
      action.sessionId !== owner.sessionId ||
      !action.id ||
      seen.has(action.id)
    )
      continue;
    const createdAt = new Date(
      action.createdAt instanceof Date ? action.createdAt.getTime() : action.createdAt
    );
    if (!Number.isFinite(createdAt.getTime())) continue;
    const base = { ...owner, id: action.id, requestedAt: createdAt.toISOString() };
    if (action.type === 'manual') {
      // Preserve the original user-input message exactly; never substitute a tool reason
      // or convert a missing question into an approval request.
      if (typeof action.message !== 'string' || !action.message.trim()) continue;
      items.push({ ...base, kind: 'clarification', question: action.message });
    } else if (action.type === 'tool' || action.type === 'permission') {
      // A retained request without a waiting tool has no decision to make.
      if (action.executionDisconnected) continue;
      const eligibility = policy.eligibility(action);
      items.push({
        ...base,
        kind: 'approval',
        toolName: action.tool?.presentation?.displayName ?? action.permission?.title ?? '',
        reason: policy.sanitizedReason(action),
        canApprove: eligibility.canApprove === true,
        canBatchApprove: eligibility.canApprove === true && eligibility.canBatchApprove === true,
        ...(eligibility.denialReason ? { denialReason: eligibility.denialReason } : {}),
      });
    } else continue;
    seen.add(action.id);
  }
  return items;
}

export function isOriginalChatPath(value: unknown): value is string {
  // Backslashes, control characters and scheme-relative paths can escape an in-product link.
  return typeof value === 'string' && /^\/(?![\/\\])[^\\\u0000-\u0020]*$/.test(value);
}
