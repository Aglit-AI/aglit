import * as fs from 'fs';
import * as path from 'path';
import { formatAttributedUserInput, type DeviceLoadPromptSnapshot } from '@aglit-ai/runtime-api/provider/prompt';
import { matchesAgentHintCondition, type AgentHint } from '@aglit-ai/types';
import type { MessageAuthor } from '@aglit-ai/types/generated/runtime-api-types';

/** Read the current conversation, never todos from another task or employee. */
export function hasUnresolvedSessionTodos(sessionPath: string | null): boolean {
  if (!sessionPath) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(sessionPath, 'todo-list.json'), 'utf-8')) as {
      items?: Array<{ status?: unknown }>;
    };
    return Array.isArray(parsed.items) && parsed.items.some(item => {
      const status = typeof item?.status === 'string' ? item.status.trim().toLowerCase() : '';
      return status !== 'completed' && status !== 'done' && status !== 'cancelled';
    });
  } catch {
    return false;
  }
}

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
  author: MessageAuthor | undefined,
  requestedByEmail: string | null,
  senderEmail?: string,
  delegatedManagerDecision = false,
  hints: readonly AgentHint[] = [],
  hasUnresolvedTodos = false,
  deviceLoad?: DeviceLoadPromptSnapshot
): string {
  const sender = author ?? createAuthenticatedUserAuthor(senderEmail);
  if (!sender?.displayName && !requestedByEmail) return message;
  const context = {
    sender: sender?.displayName
      ? sender.kind === 'user'
        ? { kind: 'user', name: sender.displayName, email: sender.id, ...(sender.role ? { role: sender.role } : {}), ...(sender.origin ? { origin: sender.origin } : {}) }
        : { kind: sender.kind, name: sender.displayName, ...(sender.kind === 'agent' ? { role: sender.role ?? 'agent' } : {}), ...(sender.origin ? { origin: sender.origin } : {}) }
      : { kind: 'unknown' },
    ...(requestedByEmail ? { originalRequester: { kind: 'user', email: requestedByEmail } } : {}),
    ...(sender?.kind === 'user' && deviceLoad ? { deviceLoad } : {}),
  };
  return formatAttributedUserInput(message, context, delegatedManagerDecision && author?.role === 'manager',
    hints.filter(hint => matchesAgentHintCondition(hint, hasUnresolvedTodos)));
}
