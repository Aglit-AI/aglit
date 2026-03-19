import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenIssueAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_linear:open_issue is not implemented yet.',
  };
};
