import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenAssetAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_meshy_ai:open_asset is not implemented yet.',
  };
};
