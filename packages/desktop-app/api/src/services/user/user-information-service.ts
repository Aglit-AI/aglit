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
  async getDefaultProvider(userId: string = 'default-user'): Promise<Provider> {
    try {
      const systemSettingsService = this.resolveSystemSettingsService();
      if (systemSettingsService) {
        try {
          const settings = await systemSettingsService.getSettings();
          const provider =
            typeof settings.provider === 'string' ? settings.provider.trim().toLowerCase() : '';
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

      const user = await this.storage.get<User>('users', userId);

      if (!user || !user.llmProvider) {
        console.log('ℹ️ [UserInformationService] No LLM provider set, defaulting to claude');
        return 'claude';
      }

      // Map user preference to actual provider
      const providerMap: Record<'anthropic' | 'openai' | 'google', Provider> = {
        anthropic: 'claude',
        openai: 'codex',
        google: 'gemini',
      };

      const resolvedProvider = providerMap[user.llmProvider];
      console.log(
        `✅ [UserInformationService] Resolved provider: ${user.llmProvider} → ${resolvedProvider}`
      );

      return resolvedProvider;
    } catch (error) {
      console.error('❌ [UserInformationService] Failed to get default provider:', error);
      return 'claude'; // Safe fallback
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
          if (typeof settings.provider === 'string' && settings.provider.trim().length > 0) {
            return true;
          }
        } catch (systemError) {
          console.warn(
            '⚠️ [UserInformationService] Failed to read system provider for setup check:',
            systemError
          );
        }
      }

      const user = await this.storage.get<User>('users', userId);
      return user !== null && user.llmProvider !== undefined;
    } catch (error) {
      return false;
    }
  }

  /**
   * Update user LLM provider preference
   * Convenience method for LLM provider settings
   */
  async updateLLMProvider(
    userId: string,
    llmProvider: 'anthropic' | 'openai' | 'google'
  ): Promise<UpdateUserResponse> {
    let provider: Provider;
    switch (llmProvider) {
      case 'openai':
        provider = 'codex';
        break;
      case 'anthropic':
        provider = 'claude';
        break;
      case 'google':
        provider = 'gemini';
        break;
      default:
        provider = 'claude'; // Default fallback
    }
    const systemSettingsService = this.resolveSystemSettingsService();
    if (systemSettingsService) {
      try {
        await systemSettingsService.updateSettings({ provider });
      } catch (error) {
        console.warn(
          '⚠️ [UserInformationService] Failed to persist provider to system settings:',
          error instanceof Error ? error.message : error
        );
      }
    }

    // Return current user snapshot without mutating user record
    const { user } = await this.getUser(userId);
    return {
      user,
      message: 'Provider preference stored in system settings',
    };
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
