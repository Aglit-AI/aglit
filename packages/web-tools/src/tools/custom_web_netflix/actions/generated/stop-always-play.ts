import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runStopAlwaysPlayAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_netflix:stop_always_play is not implemented yet.',
  };
};
