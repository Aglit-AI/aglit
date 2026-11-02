import type { SessionConversation } from '@aglit-ai/types';

import type { GetChatResponse } from '../../../api/runtime-api';

/**
 * Runtime chat history has shipped under both `conversation` and `chat`.
 * Normalize the response before hydration so either server shape paints the
 * persisted transcript instead of being mistaken for a successful empty chat.
 */
export const resolveRuntimeChatConversation = (
  result: GetChatResponse | null | undefined
): SessionConversation | undefined => {
  return (result?.conversation ?? result?.chat) as SessionConversation | undefined;
};
