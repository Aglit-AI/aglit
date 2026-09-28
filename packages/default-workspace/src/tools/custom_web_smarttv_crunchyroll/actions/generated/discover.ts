import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runDiscoverAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_smarttv_crunchyroll:discover is not implemented yet.',
  };
};
