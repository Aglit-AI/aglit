import type { PublicApiSchema, User } from '@aglit-ai/types';

export type PublicUserProfileUpdate =
  PublicApiSchema.components['schemas']['PublicApiUpdateUserProfileRequest'];

export class InvalidPublicUserProfileUpdate extends Error {}

/** Validate the complete input before a lookup, migration or user write can occur. */
export const parsePublicUserProfileUpdate = (input: unknown): PublicUserProfileUpdate => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidPublicUserProfileUpdate('Profile update must be a JSON object');
  }
  const fields = new Set(['firstName', 'lastName']);
  if (Object.keys(input).some(key => !fields.has(key))) {
    throw new InvalidPublicUserProfileUpdate('Only firstName and lastName can be updated');
  }
  const result: PublicUserProfileUpdate = {};
  for (const key of ['firstName', 'lastName'] as const) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = (input as Record<string, unknown>)[key];
    if (typeof value !== 'string' || Array.from(value).length > 128) {
      throw new InvalidPublicUserProfileUpdate(key + ' must be a string of at most 128 characters');
    }
    result[key] = value;
  }
  return result;
};

/** Public responses never serialize the stored provider credentials or billing identifiers. */
export const toPublicUserProfile = (
  user: User
): PublicApiSchema.components['schemas']['PublicApiUser'] => ({
  id: user.id,
  userId: user.userId,
  email: user.email,
  firstName: user.firstName,
  lastName: user.lastName,
  ...(user.picture ? { picture: user.picture, profilePicture: user.picture } : {}),
  ...(user.plan ? { plan: user.plan } : {}),
  hasSubscription: Boolean(user.stripeWebBilling?.active && user.stripeWebBilling.expiresAt > Date.now() || Object.values(user.mobileSubscriptions ?? {}).some(record => record?.active && record.expiresAt > Date.now())),
});
