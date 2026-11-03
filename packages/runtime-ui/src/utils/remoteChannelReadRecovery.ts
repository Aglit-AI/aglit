/** Retry only idempotent reads, through a fresh verified handshake. Never accept
 * the failed frame or replay a mutation whose acceptance is unknown. */
export function canRepairRemoteChannelRead(method: string, error: unknown, attempted: boolean): boolean {
  return !attempted && (method === 'GET' || method === 'HEAD') &&
    !!error && typeof error === 'object' &&
    (error as { message?: unknown }).message === 'Remote channel authentication failed';
}
