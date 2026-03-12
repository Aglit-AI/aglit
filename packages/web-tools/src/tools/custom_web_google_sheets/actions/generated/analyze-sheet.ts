import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runAnalyzeSheetAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_sheets:analyze_sheet is not implemented yet.',
  };
};
