import type { SessionConversation } from '@aglit-ai/types';
import { customerHostChatDeviceMatches } from '../../../api/customer-host-transport';

/** A stale snapshot must never initialize another remote employee's chat. */
export const matchesSessionConversationScope = (
  conversation: SessionConversation,
  deviceId?: string | null,
  agentId?: string | null
): boolean =>
  !deviceId ||
  (customerHostChatDeviceMatches(deviceId, conversation.sessionContext?.deviceId, conversation.agentId) &&
    (!agentId || !conversation.agentId || conversation.agentId === agentId));
