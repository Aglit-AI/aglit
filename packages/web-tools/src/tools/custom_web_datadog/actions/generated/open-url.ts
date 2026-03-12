import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenUrlAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:open_url is not implemented yet.',
  };
};
