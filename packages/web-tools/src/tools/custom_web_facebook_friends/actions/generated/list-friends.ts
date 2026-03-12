import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runListFriendsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_facebook_friends:list_friends is not implemented yet.',
  };
};
