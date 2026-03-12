import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runMacroAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_smarttv_crunchyroll:macro is not implemented yet.',
  };
};
