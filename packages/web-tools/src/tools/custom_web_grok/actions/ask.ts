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
  const sendResult = await deps.sendPrompt(windowId, prompt, appId);
  if (!sendResult || typeof sendResult !== 'object') {
    throw new Error('Grok ask could not confirm prompt submission (unexpected_send_result).');
  }
  const sent = (sendResult as Record<string, unknown>).sent;
  if (sent === false) {
    const err = (sendResult as Record<string, unknown>).error;
    throw new Error(
      `Grok ask could not confirm prompt submission (${typeof err === 'string' ? err : 'send_failed'}).`
    );
  }
  return sendResult;
};
