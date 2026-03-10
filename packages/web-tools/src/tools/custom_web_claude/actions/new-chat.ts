import type { ClaudeToolOutput } from '../shared/action-tool-types';

type OpenNewChat = () => Promise<ClaudeToolOutput['data']>;

export const runNewChatAction = async (openNewChat: OpenNewChat) => openNewChat();
