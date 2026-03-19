import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runDownloadAllAssetsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_meshy_ai:download_all_assets is not implemented yet.',
  };
};
