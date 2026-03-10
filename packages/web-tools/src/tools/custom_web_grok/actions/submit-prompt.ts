type StartImagine = (args: {
  windowId: string;
  prompt: string;
  imagineType: 'image' | 'video';
}) => Promise<Record<string, unknown>>;

export const runSubmitPromptAction = async (
  windowId: string,
  prompt: string | undefined,
  imagineType: 'image' | 'video',
  startImagine: StartImagine
) => {
  if (!prompt) {
    throw new Error('prompt is required for submit_prompt action.');
  }
  const started = await startImagine({
    windowId,
    prompt,
    imagineType,
  });
  return {
    action: 'submit_prompt',
    imagineType,
    started,
  };
};
