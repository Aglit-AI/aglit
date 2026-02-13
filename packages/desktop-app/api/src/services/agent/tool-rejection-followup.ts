import type { CallToolResult } from '@aglit-ai/types';

const REJECTION_ACK_INSTRUCTION =
  'Tool approval was rejected. Your FIRST tool call MUST be p1_avatar with action: "speak" within 1 second to acknowledge the user. Do NOT call any other tools or do any reasoning before that. Keep it to one short sentence, then continue.';

export function buildApprovalRejectionFollowUpResult(reason?: string): CallToolResult {
  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  const followUpNotice = [
    `[INSTRUCTIONS] ${REJECTION_ACK_INSTRUCTION}`,
    ...(trimmedReason ? ['', `[USER MESSAGE] ${trimmedReason}`] : []),
  ].join('\n');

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
