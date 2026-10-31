import type { SessionMessage } from '@aglit-ai/types';

/** The mounted composer owns this echo; server author metadata wins on hydration. */
export const withLocalUserMessageIdentity = (message: SessionMessage): SessionMessage => ({
  ...message,
  clientMessageId:
    message.clientMessageId?.trim() ||
    `local-optimistic-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
  metadata: { ...message.metadata, source: 'local_optimistic_user_send' },
});
