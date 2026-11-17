import { formatAttributedUserInput } from '@aglit-ai/runtime-api/provider/prompt';
import type { MessageAuthor } from '@aglit-ai/types/generated/runtime-api-types';

export type AuthenticatedUserAuthor = MessageAuthor & { kind: 'user' };

/** Persist only identity supplied by the authenticated request boundary. */
export function createAuthenticatedUserAuthor(email: unknown, displayName?: unknown): AuthenticatedUserAuthor | null {
  if (typeof email !== 'string') return null;
  const normalizedEmail = email.trim();
  if (!normalizedEmail) return null;
  return {
    kind: 'user',
    id: normalizedEmail,
    displayName: typeof displayName === 'string' && displayName.trim()
      ? displayName.trim() : normalizedEmail,
  };
}

/** Provider context; scoped manager decisions require internal verified provenance.
 * Requester identity never implies message authorship or access.
 */
export function withMessageSenderContext(
  message: string,
  author: { kind?: 'user' | 'agent'; id?: string; displayName?: string; role?: string } | undefined,
  requestedByEmail: string | null,
  senderEmail?: string,
  delegatedManagerDecision = false
): string {
  const sender = author ?? createAuthenticatedUserAuthor(senderEmail);
  if (!sender?.displayName && !requestedByEmail) return message;
  const context = {
    sender: sender?.displayName
      ? sender.kind === 'user'
        ? { kind: 'user', name: sender.displayName, email: sender.id }
        : { kind: 'agent', name: sender.displayName, role: sender.role ?? 'agent' }
      : { kind: 'unknown' },
    ...(requestedByEmail ? { originalRequester: { kind: 'user', email: requestedByEmail } } : {}),
  };
  return formatAttributedUserInput(message, context, delegatedManagerDecision && author?.role === 'manager');
}
