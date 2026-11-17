import type { CallToolResult } from '@aglit-ai/types';
import type { PendingApprovalEntry } from '../../runtime/desktop-approvals';

import { unwrapInternalFollowUpEnvelope } from '../chat/pending-user-message-service';

const REJECTION_FOLLOW_UP_INSTRUCTION =
  "A pending tool request was declined. Continue with the user's latest direction and do not retry the declined tool unless they ask.";

export function buildApprovalRejectionFollowUpMessage(
  reason?: string,
  source?: PendingApprovalEntry['rejectionSource']
): string {
  const trimmedReason = typeof reason === 'string' ? unwrapInternalFollowUpEnvelope(reason).trim() : '';
  if (source) {
    return [
      source.kind === 'agent'
        ? `The pending tool request was withdrawn by ${source.displayName}. This is an agent decision, not a user rejection.`
        : 'The pending tool request was cancelled by the runtime. This is not a user rejection.',
      ...(trimmedReason ? ['', trimmedReason] : []),
    ].join('\n');
  }
  return [
    `[INSTRUCTIONS] ${REJECTION_FOLLOW_UP_INSTRUCTION}`,
    ...(trimmedReason ? ['', `[USER MESSAGE] ${trimmedReason}`] : []),
  ].join('\n');
}

export function buildApprovalRejectionFollowUpResult(
  reason?: string,
  source?: PendingApprovalEntry['rejectionSource']
): CallToolResult {
  const trimmedReason = typeof reason === 'string' ? unwrapInternalFollowUpEnvelope(reason).trim() : '';
  const followUpNotice = buildApprovalRejectionFollowUpMessage(trimmedReason, source);

  return {
    content: [
      {
        type: 'text',
        text: followUpNotice,
      },
    ],
    // Approval rejection is control flow (user changed direction), not a tool execution failure.
    // Keeping this non-error prevents provider-level retry/error handling from hiding the follow-up.
    isError: false,
    _meta: {
      approvalRejected: true,
      ...(source ? { rejectionSource: source } : {}),
      ...(!source && trimmedReason ? { x_aglit_user_msg: trimmedReason } : {}),
    },
  };
}
