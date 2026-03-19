import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenChannelAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_slack:open_channel is not implemented yet.',
  };
};
