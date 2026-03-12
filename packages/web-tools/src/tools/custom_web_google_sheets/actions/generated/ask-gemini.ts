import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runAskGeminiAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_sheets:ask_gemini is not implemented yet.',
  };
};
