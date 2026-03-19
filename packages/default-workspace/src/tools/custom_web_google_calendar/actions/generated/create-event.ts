import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runCreateEventAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_calendar:create_event is not implemented yet.',
  };
};
