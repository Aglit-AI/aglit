import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runModifySheetAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_sheets:modify_sheet is not implemented yet.',
  };
};
