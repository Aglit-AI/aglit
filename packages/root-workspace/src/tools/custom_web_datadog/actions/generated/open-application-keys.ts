import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenApplicationKeysAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_datadog:open_application_keys is not implemented yet.',
  };
};
