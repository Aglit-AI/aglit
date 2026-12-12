export const disconnectedApprovalMessage =
  'This tool call ended. Reject this request, then ask the agent to try again.';

// Older devices return this message without a disconnected flag on the pending
// request. It is still pending, so it must not be treated as already resolved.
export function isDisconnectedApprovalError(value: unknown): boolean {
  const message = value instanceof Error ? value.message : value;
  return typeof message === 'string' && message.includes('The original tool call is no longer waiting');
}
