import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runPlayAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_smarttv_crunchyroll:play is not implemented yet.',
  };
};
