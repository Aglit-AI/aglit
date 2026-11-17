import type { SessionMessage, UserMessageInput } from '@aglit-ai/types';
import { getAuthenticatedUser } from '../../../hooks/useAuth';
import { getRemoteUserEmail } from '../../../config/api';

/** The mounted composer owns this echo; server author metadata wins on hydration. */
export const withLocalUserMessageIdentity = (message: SessionMessage): SessionMessage & Pick<UserMessageInput, 'metadata'> => {
  const user = getAuthenticatedUser();
  const email = user?.email || getRemoteUserEmail();
  const author = message.metadata?.author ?? (email ? {
    kind: 'user' as const,
    id: email,
    displayName: [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim() || email,
  } : { kind: 'unknown' as const, id: 'unresolved-local-sender', displayName: 'Unknown sender' });
  return {
    ...message,
    clientMessageId:
      message.clientMessageId?.trim() ||
      `local-optimistic-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    metadata: { ...message.metadata, author, source: 'local_optimistic_user_send' },
  };
};
