import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewAlertsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:view_alerts is not implemented yet.',
  };
};
