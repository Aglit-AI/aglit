export const disconnectedApprovalMessage =
  'The tool stopped waiting for approval. Reject this request to close it. Check the chat for a result before retrying.';

// Older devices return this message without a disconnected flag on the pending
// request. It is still pending, so it must not be treated as already resolved.
export function isDisconnectedApprovalError(value: unknown): boolean {
  const message = value instanceof Error ? value.message : value;
  return typeof message === 'string' && message.includes('The original tool call is no longer waiting');
}
