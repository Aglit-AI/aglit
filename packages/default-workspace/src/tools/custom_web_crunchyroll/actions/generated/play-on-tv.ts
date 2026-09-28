import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runPlayOnTvAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_crunchyroll:play_on_tv is not implemented yet.',
  };
};
