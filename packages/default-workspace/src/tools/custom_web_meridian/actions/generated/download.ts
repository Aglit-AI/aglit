import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runDownloadAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_meridian:download is not implemented yet.',
  };
};
