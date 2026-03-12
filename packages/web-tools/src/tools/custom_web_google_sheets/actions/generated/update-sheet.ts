import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runUpdateSheetAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_sheets:update_sheet is not implemented yet.',
  };
};
