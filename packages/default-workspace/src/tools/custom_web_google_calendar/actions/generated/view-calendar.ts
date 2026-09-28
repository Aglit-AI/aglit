import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewCalendarAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_calendar:view_calendar is not implemented yet.',
  };
};
