import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runGetTranscriptionAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_youtube:get_transcription is not implemented yet.',
  };
};
