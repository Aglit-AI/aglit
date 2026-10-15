import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewErrorMetricsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:view_error_metrics is not implemented yet.',
  };
};
