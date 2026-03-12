import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenSettingsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_claude:open_settings is not implemented yet.',
  };
};
