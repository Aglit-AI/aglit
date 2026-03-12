import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runCreate3dFromImageAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_meshy_ai:create_3d_from_image is not implemented yet.',
  };
};
