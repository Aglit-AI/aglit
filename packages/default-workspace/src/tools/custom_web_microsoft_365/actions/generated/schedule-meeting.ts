import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runScheduleMeetingAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_microsoft_365:schedule_meeting is not implemented yet.',
  };
};
