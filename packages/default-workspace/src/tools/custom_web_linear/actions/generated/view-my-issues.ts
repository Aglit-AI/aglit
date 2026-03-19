import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewMyIssuesAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_linear:view_my_issues is not implemented yet.',
  };
};
