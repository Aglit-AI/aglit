type SendPromptResult = {
  sent?: boolean;
};

type SendPrompt = (
  windowId: string,
  prompt: string,
  options?: { submit?: boolean }
) => Promise<SendPromptResult | undefined>;

export const runSubmitPromptAction = async (
  windowId: string,
  prompt: string | undefined,
  sendPrompt: SendPrompt
) => {
  if (!prompt) {
    throw new Error('prompt is required for submit_prompt action.');
  }
  const sendResult = await sendPrompt(windowId, prompt, { submit: true });
  return {
    action: 'submit_prompt',
    ...sendResult,
  };
};
