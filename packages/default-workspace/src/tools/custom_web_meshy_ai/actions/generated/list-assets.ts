import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runListAssetsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_meshy_ai:list_assets is not implemented yet.',
  };
};
