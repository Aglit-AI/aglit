import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewTimelineAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_facebook:view_timeline is not implemented yet.',
  };
};
