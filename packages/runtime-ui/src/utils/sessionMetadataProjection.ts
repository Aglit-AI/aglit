import type { SessionConversation } from '@aglit-ai/types';

import { resolveConversationDisplayTitle } from './conversationDisplayTitle';

export type CanonicalSessionMetadataInput = {
  sessionId: string;
  title?: string | null;
  messages?: SessionConversation['messages'] | null;
  sessionContext?: SessionConversation['sessionContext'] | null;
  taskId?: string | null;
  fallbackTitle?: string | null;
  employeeId?: string | null;
  agentName?: string | null;
};

export type CanonicalSessionMetadata = {
  sessionId: string;
  title: string;
  hasExplicitTitle: boolean;
  employeeId: string;
  agentName: string;
};

export const projectCanonicalSessionMetadata = (
  input: CanonicalSessionMetadataInput
): CanonicalSessionMetadata => {
  const resolvedTitle = resolveConversationDisplayTitle({
    title: input.title,
    messages: input.messages,
    sessionContext: input.sessionContext,
    taskId: input.taskId,
    fallback: input.fallbackTitle,
  });
  return {
    sessionId: input.sessionId.trim(),
    title: resolvedTitle.title.trim(),
    hasExplicitTitle: resolvedTitle.hasExplicitTitle,
    employeeId: input.employeeId?.trim() || '',
    agentName: input.agentName?.trim() || '',
  };
};
