type AskDeps = {
  ensureActiveConversation: (windowId: string) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  sendPrompt: (windowId: string, prompt: string, appId?: string) => Promise<unknown>;
};

export const runAskAction = async (
  windowId: string,
  prompt: string | undefined,
  appId: string | undefined,
  waitMs: number,
  deps: AskDeps
) => {
  if (!prompt) {
    throw new Error('prompt is required for ask action.');
  }
  await deps.ensureActiveConversation(windowId);
  await deps.sleep(waitMs);
  return deps.sendPrompt(windowId, prompt, appId);
};
