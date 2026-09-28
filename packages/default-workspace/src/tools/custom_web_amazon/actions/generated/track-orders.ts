import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runTrackOrdersAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_amazon:track_orders is not implemented yet.',
  };
};
