import type { SessionConversation } from '@aglit-ai/types';
import { customerHostChatDeviceMatches } from '../../../api/customer-host-transport';

/** A stale snapshot must never initialize another remote employee's chat. */
export const matchesSessionConversationScope = (
  conversation: SessionConversation,
  deviceId?: string | null,
  employeeId?: string | null
): boolean =>
  !deviceId ||
  (customerHostChatDeviceMatches(deviceId, conversation.sessionContext?.deviceId, conversation.employeeId) &&
    (!employeeId || !conversation.employeeId || conversation.employeeId === employeeId));
