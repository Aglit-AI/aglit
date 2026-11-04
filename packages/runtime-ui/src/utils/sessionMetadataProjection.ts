import type { SessionConversation } from '@aglit-ai/types';

import { resolveConversationDisplayTitle } from './conversationDisplayTitle';

export type CanonicalSessionMetadataInput = {
  sessionId: string;
  title?: string | null;
  sessionContext?: SessionConversation['sessionContext'] | null;
  taskId?: string | null;
  fallbackTitle?: string | null;
  agentId?: string | null;
  agentName?: string | null;
};

export type CanonicalSessionMetadata = {
  sessionId: string;
  title: string;
  hasExplicitTitle: boolean;
  agentId: string;
  agentName: string;
};

export const projectCanonicalSessionMetadata = (
  input: CanonicalSessionMetadataInput
): CanonicalSessionMetadata => {
  const resolvedTitle = resolveConversationDisplayTitle({
    title: input.title,
    sessionContext: input.sessionContext,
    taskId: input.taskId,
    fallback: input.fallbackTitle,
  });
  return {
    sessionId: input.sessionId.trim(),
    title: resolvedTitle.title.trim(),
    hasExplicitTitle: resolvedTitle.hasExplicitTitle,
    agentId: input.agentId?.trim() || '',
    agentName: input.agentName?.trim() || '',
  };
};
