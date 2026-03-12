import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runInsertRowsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_sheets:insert_rows is not implemented yet.',
  };
};
