import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSearchEventsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_calendar:search_events is not implemented yet.',
  };
};
