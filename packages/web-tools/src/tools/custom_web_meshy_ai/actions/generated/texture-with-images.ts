import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runTextureWithImagesAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_meshy_ai:texture_with_images is not implemented yet.',
  };
};
