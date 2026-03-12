import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runEnableGeminiAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_sheets:enable_gemini is not implemented yet.',
  };
};
