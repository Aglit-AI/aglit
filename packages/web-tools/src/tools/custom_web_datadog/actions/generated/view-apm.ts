import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewApmAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:view_apm is not implemented yet.',
  };
};
