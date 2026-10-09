import type { SessionConversation } from '@aglit-ai/types';

/** A stale snapshot must never initialize another remote employee's chat. */
export const matchesSessionConversationScope = (
  conversation: SessionConversation,
  deviceId?: string | null,
  agentId?: string | null
): boolean =>
  !deviceId ||
  ((!conversation.sessionContext?.deviceId || conversation.sessionContext.deviceId === deviceId) &&
    (!agentId || !conversation.agentId || conversation.agentId === agentId));
