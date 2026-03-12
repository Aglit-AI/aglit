import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSearchImagesAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google:search_images is not implemented yet.',
  };
};
