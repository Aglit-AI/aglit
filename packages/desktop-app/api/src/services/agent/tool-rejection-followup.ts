import type { CallToolResult } from '@aglit-ai/types';

import { unwrapInternalFollowUpEnvelope } from '../chat/pending-user-message-service';

const REJECTION_FOLLOW_UP_INSTRUCTION =
  "A pending tool request was declined. Continue with the user's latest direction and do not retry the declined tool unless they ask.";

export function buildApprovalRejectionFollowUpMessage(reason?: string): string {
  const trimmedReason = typeof reason === 'string' ? unwrapInternalFollowUpEnvelope(reason).trim() : '';
  return [
    `[INSTRUCTIONS] ${REJECTION_FOLLOW_UP_INSTRUCTION}`,
    ...(trimmedReason ? ['', `[USER MESSAGE] ${trimmedReason}`] : []),
  ].join('\n');
}

export function buildApprovalRejectionFollowUpResult(reason?: string): CallToolResult {
  const trimmedReason = typeof reason === 'string' ? unwrapInternalFollowUpEnvelope(reason).trim() : '';
  const followUpNotice = buildApprovalRejectionFollowUpMessage(trimmedReason);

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
      ...(trimmedReason ? { x_aglit_user_msg: trimmedReason } : {}),
    },
  };
}
