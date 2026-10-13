import type { Context } from 'hono';
import type { UserInformationService } from '../core/services/user-information-service';
import {
  InvalidPublicUserProfileUpdate,
  toPublicUserProfile,
} from '../core/services/public-user-profile';

export const handleUpdateUserProfile = async (c: Context): Promise<Response> => {
  const authenticatedUser = c.get('authenticatedUser') as { id?: string } | undefined;
  if (!authenticatedUser?.id) {
    return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  }

  let input: unknown;
  try {
    input = await c.req.json();
  } catch {
    return c.json({ error: 'Bad Request', message: 'Profile update must be valid JSON' }, 400);
  }

  try {
    const userService = c.get('userService') as UserInformationService;
    const result = await userService.updatePublicProfile(authenticatedUser.id, input);
    return c.json({ user: toPublicUserProfile(result.user), message: result.message });
  } catch (error) {
    if (error instanceof InvalidPublicUserProfileUpdate) {
      return c.json({ error: 'Bad Request', message: error.message }, 400);
    }
    if (error instanceof Error && error.message.includes('not found')) {
      return c.json({ error: 'Not Found', message: 'User not found' }, 404);
    }
    console.error('Update user profile error:', error);
    return c.json({ error: 'Internal Server Error', message: 'Unable to update profile' }, 500);
  }
};
