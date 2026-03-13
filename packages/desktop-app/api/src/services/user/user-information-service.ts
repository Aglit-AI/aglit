import { container, inject, singleton } from 'tsyringe';
import {
  User,
  CreateUserRequest,
  UpdateUserRequest,
  CreateUserResponse,
  UpdateUserResponse,
  GetUserResponse,
  DeleteUserResponse,
  Plan,
  Provider,
  OAuthProvider,
  AnywhereAccessSharePlatform,
} from '@aglit-ai/types';
import { StorageInterface } from '@aglit-ai/types';
import { SystemSettingsService } from '../system-settings-service';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../core/oauth-storage-schema';

/**
 * User Information Service for API Package
 *
 * Provides CRUD operations for user data using the StorageInterface abstraction.
 * This adapter allows the API package to work with different storage backends
 * (file system, Cloudflare KV, etc.) while maintaining the same interface.
 */
@singleton()
export class UserInformationService {
  static readonly ANYWHERE_ACCESS_SHARE_UNLOCK_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

  constructor(@inject('StorageInterface') private storage: StorageInterface) {}

  private resolveSystemSettingsService(): SystemSettingsService | null {
    try {
      return container.resolve(SystemSettingsService);
    } catch (error) {
      console.warn(
        '⚠️ [UserInformationService] SystemSettingsService not available:',
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }

  /**
   * Generate a unique internal user ID
   */
  private generateUserId(): string {
    return `user_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Generate a public user ID (UUID v4)
   */
  private generatePublicUserId(): string {
    return crypto.randomUUID();
  }

  private async bootstrapUserFromOAuthSessions(userId: string): Promise<User | null> {
    try {
      const oauthStorage = await this.storage.get<UnifiedOAuthStorage | null>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (!oauthStorage || typeof oauthStorage !== 'object') {
        return null;
      }

      const sessions = Object.values(oauthStorage.userSessions ?? {}) as UserOAuthSession[];
      const matchingSession = sessions.find(session => session.user.id === userId);
      if (!matchingSession) {
        return null;
      }

      const existingUser = await this.storage.get<User>('users', userId);
      if (existingUser) {
        return existingUser;
      }

      const now = new Date().toISOString();
      const provider = this.normalizeOAuthProvider(matchingSession.user.provider);
      const user: User = {
        id: userId,
        userId: matchingSession.user.userId || this.generatePublicUserId(),
        email: matchingSession.user.email,
        firstName: matchingSession.user.firstName,
        lastName: matchingSession.user.lastName,
        createdAt: now,
        updatedAt: now,
        provider,
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      };

      await this.storage.put('users', userId, user);
      await this.storage.put('user-emails', matchingSession.user.email, userId);

      return user;
    } catch (error) {
      console.warn(
        '⚠️ [UserInformationService] Failed to bootstrap user from OAuth sessions:',
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }

  /**
   * Create a new user
   */
  async createUser(request: CreateUserRequest): Promise<CreateUserResponse> {
    const { email, firstName, lastName, provider } = request;

    // Check if user with email already exists
    const existingUser = await this.getUserByEmail(email);
    if (existingUser) {
      throw new Error(`User with email ${email} already exists`);
    }

    const now = new Date().toISOString();
    const user: User = {
      id: this.generateUserId(),
      userId: this.generatePublicUserId(),
      email,
      firstName,
      lastName,
      createdAt: now,
      updatedAt: now,
      provider: this.normalizeOAuthProvider(provider),
      // Initialize with Pro plan
      plan: 'Pro',
      isAutomaticRenewalDisabled: false,
    };

    // Store user in storage
    await this.storage.put('users', user.id, user);

    // Store email -> user ID mapping for lookups
    await this.storage.put('user-emails', email, user.id);

    return {
      user,
      message: 'User created successfully',
    };
  }

  /**
   * Get user by ID
   */
  async getUser(userId: string): Promise<GetUserResponse> {
    let user = await this.storage.get<User>('users', userId);

    if (!user) {
      user = await this.bootstrapUserFromOAuthSessions(userId);
    }

    if (!user) {
      throw new Error(`User with ID ${userId} not found`);
    }

    return {
      user,
    };
  }

  /**
   * Get user by email
   */
  async getUserByEmail(email: string): Promise<User | null> {
    const userId = await this.storage.get<string>('user-emails', email);

    if (!userId) {
      return null;
    }

    const user = await this.storage.get<User>('users', userId);
    return user || null;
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
      ...(request.firstName && { firstName: request.firstName }),
      ...(request.lastName && { lastName: request.lastName }),
      ...(request.plan && { plan: request.plan }),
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
      ...(request.anywhereAccessShareUnlockExpiresAt !== undefined && {
        anywhereAccessShareUnlockExpiresAt: request.anywhereAccessShareUnlockExpiresAt,
      }),
      ...(request.anywhereAccessShareUnlockClaimedAt !== undefined && {
        anywhereAccessShareUnlockClaimedAt: request.anywhereAccessShareUnlockClaimedAt,
      }),
      ...(request.anywhereAccessShareUnlockPlatform !== undefined && {
        anywhereAccessShareUnlockPlatform: request.anywhereAccessShareUnlockPlatform,
      }),
      updatedAt: new Date().toISOString(),
    };

    // Store updated user
    await this.storage.put('users', userId, updatedUser);

    // Update email mapping if email changed
    if (request.email && request.email !== existingUser.email) {
      // Delete old email mapping
      await this.storage.delete('user-emails', existingUser.email);
      // Create new email mapping
      await this.storage.put('user-emails', request.email, userId);
    }

    return {
      user: updatedUser,
      message: 'User updated successfully',
    };
  }

  /**
   * Delete a user
   */
  async deleteUser(userId: string): Promise<DeleteUserResponse> {
    // Get existing user to get email for cleanup
    const { user: existingUser } = await this.getUser(userId);

    // Delete user data
    await this.storage.delete('users', userId);

    // Delete email mapping
    await this.storage.delete('user-emails', existingUser.email);

    return {
      message: 'User deleted successfully',
      deletedUserId: userId,
    };
  }

  /**
   * Health check
   */
  async health(): Promise<boolean> {
    try {
      // Simple test to verify storage access
      await this.storage.health();
      return true;
    } catch (error) {
      console.error('User service health check failed:', error);
      return false;
    }
  }

  /**
   * Helper method to get or create a user with default subscription info
   * This is used by the subscription service when a user doesn't exist
   */
  async getOrCreateDefaultUser(userId: string, email?: string): Promise<User> {
    try {
      const { user } = await this.getUser(userId);
      return user;
    } catch (error) {
      // User doesn't exist, create a basic user record
      if (!email) {
        throw new Error(`Cannot create user ${userId} without email`);
      }

      // Check if email already exists
      const existingUser = await this.getUserByEmail(email);
      if (existingUser) {
        return existingUser;
      }

      // Create new user with minimal info
      const response = await this.createUser({
        email,
        firstName: 'Unknown',
        lastName: 'User',
        provider: 'google',
      });

      return response.user;
    }
  }

  private normalizeOAuthProvider(
    provider: string | OAuthProvider | undefined | null
  ): OAuthProvider {
    if (provider === 'apple') {
      return 'apple';
    }
    if (provider === 'facebook') {
      return 'facebook';
    }
    return 'google';
  }

  /**
   * Update user subscription information
   * Convenience method for subscription service
   */
  async updateSubscriptionInfo(
    userId: string,
    plan: Plan,
    subscriptionID?: string,
    planExpirationDate?: number,
    isAutomaticRenewalDisabled?: boolean
  ): Promise<UpdateUserResponse> {
    return this.updateUser(userId, {
      plan: plan,
      subscriptionID,
      planExpirationDate,
      isAutomaticRenewalDisabled,
    });
  }

  /**
   * Get the default LLM provider based on user settings
   * Falls back to 'claude' if not set for backward compatibility
   */
  async getDefaultProvider(userId: string = 'default-user'): Promise<Provider | null> {
    try {
      const systemSettingsService = this.resolveSystemSettingsService();
      if (systemSettingsService) {
        try {
          const settings = await systemSettingsService.getSettings();
          const provider =
            typeof settings.providerSettings?.chatProvider === 'string'
              ? settings.providerSettings.chatProvider
              : '';
          if (provider === 'claude') {
            return 'claude';
          }
          if (provider === 'codex') {
            return 'codex';
          }
          if (provider === 'gemini') {
            return 'gemini';
          }
        } catch (systemError) {
          console.warn(
            '⚠️ [UserInformationService] Failed to read system provider setting:',
            systemError
          );
        }
      }
      // No provider set - this is a normal state, don't log to reduce noise
      return null;
    } catch (error) {
      console.error('❌ [UserInformationService] Failed to get default provider:', error);
      return null; // leave unset
    }
  }

  /**
   * Check if user has completed initial LLM provider setup
   */
  async hasCompletedSetup(userId: string = 'default-user'): Promise<boolean> {
    try {
      const systemSettingsService = this.resolveSystemSettingsService();
      if (systemSettingsService) {
        try {
          const settings = await systemSettingsService.getSettings();
          return typeof settings.providerSettings?.chatProvider === 'string';
        } catch (systemError) {
          console.warn(
            '⚠️ [UserInformationService] Failed to read system provider for setup check:',
            systemError
          );
        }
      }
      return false;
    } catch (error) {
      return false;
    }
  }

  /**
   * Update user LLM provider preference
   * Convenience method for LLM provider settings
   */
  async updateLLMProvider(userId: string): Promise<UpdateUserResponse> {
    // Deprecated; use system settings providerSettings
    const { user } = await this.getUser(userId);
    return { user, message: 'LLM provider updates are no longer supported.' };
  }

  /**
   * Update user remote access settings
   * Convenience method for remote access settings
   */
  async updateAnywhereAccessSetting(
    userId: string,
    enableAnywhereAccess: boolean
  ): Promise<UpdateUserResponse> {
    try {
      return await this.updateUser(userId, {
        enableAnywhereAccess,
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes('not found')) {
        const bootstrappedUser = await this.bootstrapUserFromOAuthSessions(userId);
        if (bootstrappedUser) {
          return this.updateUser(userId, {
            enableAnywhereAccess,
          });
        }
      }
      throw error;
    }
  }

  hasActiveAnywhereAccessShareUnlock(user: User | null | undefined, nowMs = Date.now()): boolean {
    if (!user || typeof user.anywhereAccessShareUnlockExpiresAt !== 'number') {
      return false;
    }
    return user.anywhereAccessShareUnlockExpiresAt > nowMs;
  }

  hasPaidPlan(user: User | null | undefined, nowMs = Date.now()): boolean {
    if (!user || !user.plan || user.plan === 'Free') {
      return false;
    }
    if (typeof user.planExpirationDate === 'number' && user.planExpirationDate <= nowMs) {
      return false;
    }
    return true;
  }

  async claimAnywhereAccessShareUnlock(
    userId: string,
    platform: AnywhereAccessSharePlatform
  ): Promise<{
    user: User;
    created: boolean;
    reason?: 'already_active' | 'already_claimed';
  }> {
    const { user } = await this.getUser(userId);
    const now = Date.now();

    if (this.hasActiveAnywhereAccessShareUnlock(user, now)) {
      return {
        user,
        created: false,
        reason: 'already_active',
      };
    }

    if (typeof user.anywhereAccessShareUnlockClaimedAt === 'number') {
      return {
        user,
        created: false,
        reason: 'already_claimed',
      };
    }

    const response = await this.updateUser(userId, {
      anywhereAccessShareUnlockClaimedAt: now,
      anywhereAccessShareUnlockExpiresAt:
        now + UserInformationService.ANYWHERE_ACCESS_SHARE_UNLOCK_DURATION_MS,
      anywhereAccessShareUnlockPlatform: platform,
    });

    return {
      user: response.user,
      created: true,
    };
  }

  /**
   * Check if user has anywhere access enabled
   */
  async hasAnywhereAccessEnabled(userId: string): Promise<boolean> {
    try {
      const user = await this.storage.get<User>('users', userId);
      return user?.enableAnywhereAccess === true;
    } catch (error) {
      console.error('❌ [UserInformationService] Failed to check anywhere access:', error);
      return false;
    }
  }

  /**
   * Get user by email with anywhere access check
   */
  async getUserByEmailWithAnywhereAccess(
    email: string
  ): Promise<{ user: User | null; hasAnywhereAccess: boolean }> {
    const user = await this.getUserByEmail(email);
    return {
      user,
      hasAnywhereAccess: user?.enableAnywhereAccess === true,
    };
  }

  /**
   * Check if user has full remote access enabled and paid plan
   */
  async canAccessPublicAPIs(userId: string): Promise<boolean> {
    try {
      const user = await this.storage.get<User>('users', userId);

      if (!user) {
        return false;
      }

      // Check if user has paid plan (Pro, Business, or Enterprise)
      const hasPaidPlan = Boolean(user.plan && user.plan !== 'Free');

      // Check if remote access is enabled
      const hasAnywhereEnabled = user.enableAnywhereAccess === true;

      return hasPaidPlan && hasAnywhereEnabled;
    } catch (error) {
      console.error('❌ [UserInformationService] Failed to check public API access:', error);
      return false;
    }
  }
}
