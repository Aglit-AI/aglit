import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewCreateChatMetricsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:view_create_chat_metrics is not implemented yet.',
  };
};
