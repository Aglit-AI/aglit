import { createHash, randomBytes } from 'crypto';

// Attribution only: this ticket never grants access or replaces authentication.
export const BACKGROUND_MESSAGE_AUTHOR_HEADER = 'x-aglit-background-message-author';
const TTL_MS = 30_000;
const MAX_PENDING = 256;
type Scope = { employeeId: string; sessionId: string; body: unknown };
const pending = new Map<string, { email: string; scope: string; expiresAt: number }>();
const scopeKey = ({ employeeId, sessionId, body }: Scope): string =>
  createHash('sha256')
    .update(JSON.stringify([employeeId, sessionId, body]))
    .digest('hex');

/** Call only with identity already established by the request authentication boundary. */
export function retainBackgroundMessageAuthor(scope: Scope, verifiedEmail: unknown): string | null {
  if (typeof verifiedEmail !== 'string' || !verifiedEmail.trim()) return null;
  const now = Date.now();
  for (const [ticket, entry] of pending) {
    if (entry.expiresAt <= now) pending.delete(ticket);
  }
  if (pending.size >= MAX_PENDING) return null;
  const ticket = randomBytes(32).toString('hex');
  pending.set(ticket, {
    email: verifiedEmail.trim(),
    scope: scopeKey(scope),
    expiresAt: now + TTL_MS,
  });
  return ticket;
}

export function consumeBackgroundMessageAuthor(
  scope: Scope,
  ticket: unknown,
  remoteAddress: string | undefined
): string | null {
  if (
    remoteAddress !== '127.0.0.1' &&
    remoteAddress !== '::1' &&
    remoteAddress !== '::ffff:127.0.0.1'
  )
    return null;
  if (typeof ticket !== 'string') return null;
  const entry = pending.get(ticket);
  pending.delete(ticket);
  if (!entry || entry.expiresAt <= Date.now() || entry.scope !== scopeKey(scope)) return null;
  return entry.email;
}

export function releaseBackgroundMessageAuthor(ticket: string | null): void {
  if (ticket) pending.delete(ticket);
}
