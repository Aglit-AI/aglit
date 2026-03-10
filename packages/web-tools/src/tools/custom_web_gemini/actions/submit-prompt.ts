type SendPromptResult = {
  sent?: boolean;
};

type SendPrompt = (
  windowId: string,
  prompt: string,
  options?: { useBrowserActions?: boolean }
) => Promise<SendPromptResult | undefined>;

export const runSubmitPromptAction = async (
  windowId: string,
  prompt: string | undefined,
  useBrowserActions: boolean,
  sendPrompt: SendPrompt
) => {
  if (!prompt) {
    throw new Error('prompt is required for submit_prompt action.');
  }
  const sendResult = await sendPrompt(windowId, prompt, { useBrowserActions });
  return {
    action: 'submit_prompt',
    ...sendResult,
  };
};
