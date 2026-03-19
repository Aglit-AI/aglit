import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSearchPrivateGroupsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_slack:search_private_groups is not implemented yet.',
  };
};
