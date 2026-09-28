import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewWeekAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_calendar:view_week is not implemented yet.',
  };
};
