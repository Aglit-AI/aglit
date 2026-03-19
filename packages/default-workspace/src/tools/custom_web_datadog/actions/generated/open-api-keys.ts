import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenApiKeysAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:open_api_keys is not implemented yet.',
  };
};
