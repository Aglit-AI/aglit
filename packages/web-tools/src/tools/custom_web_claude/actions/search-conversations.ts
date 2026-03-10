import type { ClaudeToolOutput } from '../shared/action-tool-types';

type SearchConversations = (
  windowId: string,
  query: string,
  openFirst: boolean
) => Promise<ClaudeToolOutput['data']>;

export const runSearchConversationsAction = async (
  windowId: string,
  query: string | undefined,
  openFirst: boolean,
  searchConversations: SearchConversations
) => {
  if (!query) throw new Error('query is required for search_conversations action.');
  return searchConversations(windowId, query, openFirst);
};
