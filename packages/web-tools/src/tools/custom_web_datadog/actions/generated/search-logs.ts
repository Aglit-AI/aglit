import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSearchLogsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:search_logs is not implemented yet.',
  };
};
