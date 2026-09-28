import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runCreateApiKeyAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:create_api_key is not implemented yet.',
  };
};
