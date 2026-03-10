type SendPromptResult = {
  sent?: boolean;
};

type SendPrompt = (windowId: string, prompt: string) => Promise<SendPromptResult | undefined>;

export const runSubmitPromptAction = async (
  windowId: string,
  prompt: string | undefined,
  sendPrompt: SendPrompt
) => {
  if (!prompt) {
    throw new Error('prompt is required for type_message action.');
  }
  const sendResult = await sendPrompt(windowId, prompt);
  if (!sendResult || sendResult.sent !== true) {
    throw new Error(
      `Failed to submit prompt in ChatGPT type_message flow: ${JSON.stringify(sendResult || {}).slice(0, 500)}`
    );
  }
  return {
    action: 'type_message',
    sendResult: JSON.stringify(sendResult),
  };
};
