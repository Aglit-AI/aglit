import type { ClaudeToolOutput } from '../shared/action-tool-types';

type SendPrompt = (windowId: string, prompt: string) => Promise<ClaudeToolOutput['data']>;

export const runAskAction = async (
  windowId: string,
  prompt: string | undefined,
  sendPrompt: SendPrompt
) => {
  if (!prompt) throw new Error('prompt is required for ask action.');
  return sendPrompt(windowId, prompt);
};
