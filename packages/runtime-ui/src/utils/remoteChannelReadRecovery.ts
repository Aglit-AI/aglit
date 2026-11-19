/** Retry only idempotent reads, through a fresh verified handshake. Never accept
 * the failed frame or replay a mutation whose acceptance is unknown. */
export function canRepairRemoteChannelRead(method: string, error: unknown, attempted: boolean): boolean {
  if (attempted || (method !== 'GET' && method !== 'HEAD') || !error || typeof error !== 'object') {
    return false;
  }
  const { message } = error as { message?: unknown };
  return message === 'Remote channel authentication failed' ||
    message === 'Unauthenticated remote response refused';
}
