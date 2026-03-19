import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runLaunchAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_smarttv_crunchyroll:launch is not implemented yet.',
  };
};
