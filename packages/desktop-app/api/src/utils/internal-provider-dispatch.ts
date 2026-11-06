import { createHash, randomBytes } from 'crypto';

// Routing provenance only: never authentication, authorization, or approval.
export const INTERNAL_PROVIDER_DISPATCH_HEADER = 'x-aglit-internal-provider-dispatch';
const TTL_MS = 30_000;
const MAX_PENDING = 256;
type DispatchScope = { employeeId: string; sessionId?: string; body: unknown };
const pending = new Map<string, { scope: string; expiresAt: number }>();
const scopeKey = ({ employeeId, sessionId, body }: DispatchScope): string =>
  createHash('sha256')
    .update(JSON.stringify([employeeId, sessionId ?? '', body]))
    .digest('hex');

/** Retain only at the process-owned dispatch boundary, after its ordinary guards. */
export function registerInternalProviderDispatch(scope: DispatchScope): string {
  const now = Date.now();
  for (const [ticket, entry] of pending) {
    if (entry.expiresAt <= now) pending.delete(ticket);
  }
  if (pending.size >= MAX_PENDING) {
    throw new Error('Internal provider dispatch capacity exceeded');
  }
  const ticket = randomBytes(32).toString('hex');
  pending.set(ticket, { scope: scopeKey(scope), expiresAt: now + TTL_MS });
  return ticket;
}

/** A valid receipt exempts internal routing only; all native guards still apply. */
export function consumeInternalProviderDispatch(
  scope: DispatchScope,
  ticket: unknown,
  remoteAddress: unknown
): boolean {
  if (
    remoteAddress !== '127.0.0.1' &&
    remoteAddress !== '::1' &&
    remoteAddress !== '::ffff:127.0.0.1'
  ) {
    return false;
  }
  if (typeof ticket !== 'string') return false;
  const entry = pending.get(ticket);
  pending.delete(ticket);
  return Boolean(entry && entry.expiresAt > Date.now() && entry.scope === scopeKey(scope));
}

export function releaseInternalProviderDispatch(ticket: string): void {
  pending.delete(ticket);
}
