import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSearchIssuesAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_linear:search_issues is not implemented yet.',
  };
};
