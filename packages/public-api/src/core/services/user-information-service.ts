/**
 * User Information Service - CRUD operations for user data using Cloudflare KV storage
 */

import type {
  User,
  CreateUserRequest,
  UpdateUserRequest,
  CreateUserResponse,
  UpdateUserResponse,
  GetUserResponse,
  DeleteUserResponse,
  OAuthProvider,
} from '@aglit-ai/types';

// Import Cloudflare Workers types
import type { DurableObjectNamespace, KVNamespace } from '@cloudflare/workers-types';
import type { InvitedAccountRecord, TeamAccessDurableObject } from '../../worker/team-access-durable-object';

import { parsePublicUserProfileUpdate } from './public-user-profile';

import { NEW_ACCOUNT_TRIAL_POLICY, NEW_ACCOUNT_TRIAL_DURATION_MS } from './account-trial-policy';

export function pendingAccountStore(namespace: DurableObjectNamespace, email: string) {
  return namespace.get(namespace.idFromName(`pending-account:v1:${email}`)) as unknown as Pick<TeamAccessDurableObject, 'pendingAccount'>;
}

/**
 * The identity reserved for an invited address, or null when there is none.
 *
 * One RPC answers with the reserved id, the whole record or nothing depending on the
 * action, so the read action's own shape is asserted here instead of at each caller.
 */
export async function invitedAccount(
  namespace: DurableObjectNamespace,
  email: string
): Promise<InvitedAccountRecord | null> {
  return (await pendingAccountStore(namespace, email).pendingAccount(email, 'read')) as InvitedAccountRecord | null;
}

export class UserInformationService {
  private kv: KVNamespace;
  private emailToUserIdKv: KVNamespace;

  constructor(kv: KVNamespace, emailToUserIdKv?: KVNamespace, private readonly accounts?: DurableObjectNamespace) {
    this.kv = kv;
    // If EMAIL_TO_USER_ID KV is not provided, fall back to using the main KV
    // with the legacy 'user_email:' prefix (for backwards compatibility during migration)
    this.emailToUserIdKv = emailToUserIdKv ?? kv;
  }

  /**
   * Generate the internal user ID (provider-prefixed).
   * @deprecated This ID should not be exposed publicly. Use generatePublicUserId() for public identifiers.
   */
  private generateInternalId(provider: OAuthProvider, externalId: string): string {
    // Safeguard: if externalId already has the provider prefix, don't add it again
    const providerPrefix = `${provider}_`;
    if (externalId.startsWith(providerPrefix)) {
      console.warn(
        `⚠️ [UserService] ExternalId already has provider prefix, stripping it: ${externalId}`
      );
      return externalId;
    }
    return `${provider}_${externalId}`;
  }

  /**
   * Generate a public user ID (UUID v4).
   * This ID is safe to share and doesn't leak provider information.
   */
  private generatePublicUserId(): string {
    return crypto.randomUUID();
  }

  /**
   * Create a new user
   */
  async createUser(
    request: CreateUserRequest,
    provider: OAuthProvider,
    externalId: string,
    emailVerified = false,
    signupDeclaration?: 'age-and-terms-2026-12-14'
  ): Promise<CreateUserResponse> {
    const { email, firstName, lastName } = request;

    // Check if user with email already exists
    const existingUser = await this.getUserByEmail(email);
    if (existingUser) {
      throw new Error(`User with email ${email} already exists`);
    }

    const now = new Date().toISOString();
    const internalId = this.generateInternalId(provider, externalId);
    const pending = emailVerified && this.accounts ? pendingAccountStore(this.accounts, email) : undefined;
    // One RPC answers with the reserved id, the whole record or nothing, by action.
    const reservedId = (await pending?.pendingAccount(email, 'lookup')) as string | null | undefined;
    const publicUserId = reservedId ?? this.generatePublicUserId();

    const user: User = {
      id: internalId,
      userId: publicUserId,
      email,
      firstName,
      lastName,
      createdAt: now,
      // Clients that show the sign-up Terms notice send the declaration; keep the
      // receipt on the account so creation and deletion cover it in one write.
      ...(signupDeclaration === 'age-and-terms-2026-12-14' ? {
        signupAcceptance: { termsVersion: '2026-12-14', acceptedAt: now },
      } : {}),
      accountTrialPolicy: NEW_ACCOUNT_TRIAL_POLICY,
      updatedAt: now,
      provider, // Store the OAuth provider
      // Initialize with Free plan
      plan: 'Free',
      planExpirationDate: Date.parse(now) + NEW_ACCOUNT_TRIAL_DURATION_MS,
      isAutomaticRenewalDisabled: false,
    };

    // Store user record and lookups concurrently to minimise round trips
    // - user:{internalId} -> full user record (primary storage) in USER_REGISTRY
    // - {email} -> internalId in EMAIL_TO_USER_ID KV
    // - user_public:{publicUserId} -> internalId (lookup by public userId) in USER_REGISTRY
    await Promise.all([
      this.kv.put(`user:${user.id}`, JSON.stringify(user)),
      this.emailToUserIdKv.put(email, user.id),
      this.kv.put(`user_public:${publicUserId}`, user.id),
    ]);
    if (reservedId) await pending?.pendingAccount(email, 'activate', reservedId);

    return {
      user,
      message: 'User created successfully',
    };
  }

  /**
   * Get user by internal ID (provider-prefixed ID).
   * Automatically migrates users without a public userId.
   */
  async getUser(internalId: string): Promise<GetUserResponse> {
    const userData = await this.kv.get(`user:${internalId}`, 'text');

    if (!userData) {
      throw new Error(`User with ID ${internalId} not found`);
    }

    let user: User = JSON.parse(userData);

    // Migration: Generate userId for existing users who don't have one
    if (!user.userId) {
      const publicUserId = this.generatePublicUserId();
      user = { ...user, userId: publicUserId, updatedAt: new Date().toISOString() };

      // Persist the migration
      await Promise.all([
        this.kv.put(`user:${internalId}`, JSON.stringify(user)),
        this.kv.put(`user_public:${publicUserId}`, internalId),
      ]);
    }

    return {
      user,
    };
  }

  /**
   * Get user by public userId (UUID).
   * Use this for public-facing lookups (e.g., shared agent configs).
   */
  async getUserByPublicId(publicUserId: string): Promise<User | null> {
    const internalId = await this.kv.get(`user_public:${publicUserId}`, 'text');

    if (!internalId) {
      return null;
    }

    const userData = await this.kv.get(`user:${internalId}`, 'text');

    if (!userData) {
      return null;
    }

    return JSON.parse(userData) as User;
  }

  async getUserByOAuthSubject(provider: OAuthProvider, subject: string): Promise<User | null> {
    const internalId = this.generateInternalId(provider, subject);
    const userData = await this.kv.get(`user:${internalId}`, 'text');
    if (!userData) return null;
    const user = JSON.parse(userData) as User;
    return user.id === internalId && user.provider === provider ? user : null;
  }

  /**
   * Get user by email.
   * Automatically migrates users without a public userId.
   */
  async getUserByEmail(email: string): Promise<User | null> {
    const internalId = await this.emailToUserIdKv.get(email, 'text');

    if (!internalId) {
      return null;
    }

    const userData = await this.kv.get(`user:${internalId}`, 'text');

    if (!userData) {
      return null;
    }

    let user: User = JSON.parse(userData);

    // Migration: Generate userId for existing users who don't have one
    if (!user.userId) {
      const publicUserId = this.generatePublicUserId();
      user = { ...user, userId: publicUserId, updatedAt: new Date().toISOString() };

      // Persist the migration
      await Promise.all([
        this.kv.put(`user:${internalId}`, JSON.stringify(user)),
        this.kv.put(`user_public:${publicUserId}`, internalId),
      ]);
    }

    return user;
  }

  /** Public self-service updates must never inherit the trusted billing/OAuth input contract. */
  async updatePublicProfile(userId: string, input: unknown): Promise<UpdateUserResponse> {
    const profile = parsePublicUserProfileUpdate(input);
    return this.updateUser(userId, profile);
  }

  /**
   * Update an existing user
   */
  async updateUser(userId: string, request: UpdateUserRequest): Promise<UpdateUserResponse> {
    // Get existing user
    const { user: existingUser } = await this.getUser(userId);

    // If email is being updated, check for conflicts
    if (request.email && request.email !== existingUser.email) {
      const existingUserWithEmail = await this.getUserByEmail(request.email);
      if (existingUserWithEmail && existingUserWithEmail.id !== userId) {
        throw new Error(`User with email ${request.email} already exists`);
      }
    }

    // Update user data
    const updatedUser: User = {
      ...existingUser,
      ...(request.email && { email: request.email }),
      ...(request.firstName !== undefined && { firstName: request.firstName }),
      ...(request.lastName !== undefined && { lastName: request.lastName }),
      ...(request.plan && { plan: request.plan }),
      ...(request.stripeWebBilling !== undefined && { stripeWebBilling: request.stripeWebBilling }),
      ...(request.mobileSubscriptions !== undefined && { mobileSubscriptions: request.mobileSubscriptions }),
      ...(request.hasSubscription !== undefined && { hasSubscription: request.hasSubscription }),
      ...(request.subscriptionID !== undefined && { subscriptionID: request.subscriptionID }),
      ...(request.planExpirationDate !== undefined && {
        planExpirationDate: request.planExpirationDate,
      }),
      ...(request.isAutomaticRenewalDisabled !== undefined && {
        isAutomaticRenewalDisabled: request.isAutomaticRenewalDisabled,
      }),
      ...(request.enableAnywhereAccess !== undefined && {
        enableAnywhereAccess: request.enableAnywhereAccess,
      }),
      // Google OAuth tokens
      ...(request.googleRefreshToken !== undefined && {
        googleRefreshToken: request.googleRefreshToken || undefined,
      }),
      ...(request.googleAccessToken !== undefined && {
        googleAccessToken: request.googleAccessToken || undefined,
      }),
      ...(request.googleAccessTokenExpiresAt !== undefined && {
        googleAccessTokenExpiresAt: request.googleAccessTokenExpiresAt || undefined,
      }),
      // Apple OAuth tokens
      ...(request.appleRefreshToken !== undefined && {
        appleRefreshToken: request.appleRefreshToken || undefined,
      }),
      ...(request.appleAccessToken !== undefined && {
        appleAccessToken: request.appleAccessToken || undefined,
      }),
      ...(request.appleAccessTokenExpiresAt !== undefined && {
        appleAccessTokenExpiresAt: request.appleAccessTokenExpiresAt || undefined,
      }),
      ...(request.appleSignInClientId !== undefined && {
        appleSignInClientId: request.appleSignInClientId || undefined,
      }),
      // Facebook OAuth tokens
      ...(request.facebookAccessToken !== undefined && {
        facebookAccessToken: request.facebookAccessToken || undefined,
      }),
      ...(request.facebookAccessTokenExpiresAt !== undefined && {
        facebookAccessTokenExpiresAt: request.facebookAccessTokenExpiresAt || undefined,
      }),
      // X OAuth tokens
      ...(request.xRefreshToken !== undefined && {
        xRefreshToken: request.xRefreshToken || undefined,
      }),
      ...(request.xAccessToken !== undefined && {
        xAccessToken: request.xAccessToken || undefined,
      }),
      ...(request.xAccessTokenExpiresAt !== undefined && {
        xAccessTokenExpiresAt: request.xAccessTokenExpiresAt || undefined,
      }),
      ...(request.xUsername !== undefined && {
        xUsername: request.xUsername || undefined,
      }),
      // Microsoft OAuth tokens
      ...(request.microsoftRefreshToken !== undefined && {
        microsoftRefreshToken: request.microsoftRefreshToken || undefined,
      }),
      ...(request.microsoftAccessToken !== undefined && {
        microsoftAccessToken: request.microsoftAccessToken || undefined,
      }),
      ...(request.microsoftAccessTokenExpiresAt !== undefined && {
        microsoftAccessTokenExpiresAt: request.microsoftAccessTokenExpiresAt || undefined,
      }),
    };

    // Compare persisted content after a fresh read. Repeated profile/token syncs
    // must not pay for a write or advance updatedAt when no field changed.
    if (JSON.stringify(updatedUser) === JSON.stringify(existingUser)) {
      return { user: existingUser, message: 'User updated successfully' };
    }
    updatedUser.updatedAt = new Date().toISOString();

    // Persist updated user and adjust email mapping with minimal awaits
    const persistOperations: Promise<unknown>[] = [
      this.kv.put(`user:${userId}`, JSON.stringify(updatedUser)),
    ];

    if (request.email && request.email !== existingUser.email) {
      persistOperations.push(
        this.emailToUserIdKv.delete(existingUser.email),
        this.emailToUserIdKv.put(request.email, userId)
      );
    }

    await Promise.all(persistOperations);

    return {
      user: updatedUser,
      message: 'User updated successfully',
    };
  }

  /**
   * Delete a user
   */
  async deleteUser(internalId: string): Promise<DeleteUserResponse> {
    // Get existing user to get email and userId for cleanup
    const { user: existingUser } = await this.getUser(internalId);

    // Delete user data and all lookup mappings concurrently
    const deleteOperations: Promise<unknown>[] = [
      this.kv.delete(`user:${internalId}`),
      this.emailToUserIdKv.delete(existingUser.email),
    ];

    // Clean up public userId mapping if it exists
    if (existingUser.userId) {
      deleteOperations.push(this.kv.delete(`user_public:${existingUser.userId}`));
    }

    await Promise.all(deleteOperations);

    return {
      message: 'User deleted successfully',
      deletedUserId: internalId,
    };
  }

  /**
   * List all users (for admin purposes)
   * Note: This is a simple implementation. For production, you'd want pagination.
   */
  async listUsers(): Promise<User[]> {
    const list = await this.kv.list({ prefix: 'user:' });
    const users: User[] = [];

    for (const key of list.keys) {
      const userData = await this.kv.get(key.name, 'text');
      if (userData) {
        users.push(JSON.parse(userData) as User);
      }
    }

    return users.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }
}
