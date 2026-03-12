import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runAppendRowsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_sheets:append_rows is not implemented yet.',
  };
};
