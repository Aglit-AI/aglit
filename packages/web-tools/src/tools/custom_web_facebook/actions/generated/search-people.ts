import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSearchPeopleAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_facebook:search_people is not implemented yet.',
  };
};
