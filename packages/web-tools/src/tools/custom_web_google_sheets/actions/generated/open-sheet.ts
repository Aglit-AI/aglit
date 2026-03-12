import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenSheetAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_sheets:open_sheet is not implemented yet.',
  };
};
