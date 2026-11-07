/** Only closed, authenticated host categories enter user-facing voice diagnostics. */
export function mobileVoiceConnectionError(status: number, payload: unknown): string {
  const category = payload && typeof payload === 'object' ? (payload as { category?: unknown }).category : undefined;
  if (status === 401 || status === 403 || category === 'authorization') return 'Voice access to this chat was rejected. Reopen the selected device chat and try again.';
  if (category === 'not_ready') return 'This chat’s model session is not ready for Voice yet. Try again after the chat connects.';
  if (category === 'unsupported') return 'The selected device’s model runtime does not support Voice yet.';
  if (category === 'feature_disabled') return 'Voice is not enabled for this chat’s model account.';
  if (category === 'timeout' || status === 408 || status === 504) return 'The selected device took too long to connect Voice. Try again shortly.';
  if (category === 'cancelled') return 'Voice start was cancelled.';
  return 'Unable to connect this chat’s model account to Voice (HTTP ' + status + ').';
}
