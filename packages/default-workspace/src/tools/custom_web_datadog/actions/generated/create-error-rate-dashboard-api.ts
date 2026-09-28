import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runCreateErrorRateDashboardApiAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:create_error_rate_dashboard_api is not implemented yet.',
  };
};
