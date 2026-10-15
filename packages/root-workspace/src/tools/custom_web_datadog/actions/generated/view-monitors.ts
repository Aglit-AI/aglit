import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewMonitorsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:view_monitors is not implemented yet.',
  };
};
