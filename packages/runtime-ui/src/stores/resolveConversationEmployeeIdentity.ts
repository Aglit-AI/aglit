import type { SessionConversation } from '@aglit-ai/types';

export const resolveConversationEmployeeIdentity = (
  existing: SessionConversation,
  incoming: SessionConversation
): Pick<SessionConversation, 'employeeId' | 'agentName'> => ({
  employeeId: incoming.employeeId?.trim() || existing.employeeId?.trim() || '',
  agentName: incoming.agentName?.trim() || existing.agentName?.trim() || '',
});
