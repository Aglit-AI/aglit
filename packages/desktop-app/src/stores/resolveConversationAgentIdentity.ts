import type { SessionConversation } from '@aglit-ai/types';

export const resolveConversationAgentIdentity = (
  existing: SessionConversation,
  incoming: SessionConversation
): Pick<SessionConversation, 'agentId' | 'agentName'> => ({
  agentId: incoming.agentId?.trim() || existing.agentId?.trim() || '',
  agentName: incoming.agentName?.trim() || existing.agentName?.trim() || '',
});
