/**
 * User Information Service - CRUD operations for user data using Cloudflare KV storage
 */

import {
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
import type { KVNamespace } from '@cloudflare/workers-types';

export class UserInformationService {
  private kv: KVNamespace;

  constructor(kv: KVNamespace) {
    this.kv = kv;
  }

  /**
   * Generate a unique user ID
   */
  private generateUserId(provider: OAuthProvider, externalId: string): string {
    return `${provider}_${externalId}`;
  }

  /**
   * Create a new user
   */
  async createUser(
    request: CreateUserRequest,
    provider: OAuthProvider,
    externalId: string
  ): Promise<CreateUserResponse> {
    const { email, firstName, lastName } = request;

    // Check if user with email already exists
    const existingUser = await this.getUserByEmail(email);
    if (existingUser) {
      throw new Error(`User with email ${email} already exists`);
    }

    const now = new Date().toISOString();
    const user: User = {
      id: this.generateUserId(provider, externalId),
      email,
      firstName,
      lastName,
      createdAt: now,
      updatedAt: now,
      provider, // Store the OAuth provider
      // Initialize with Free plan
      plan: 'Free',
      isAutomaticRenewalDisabled: false,
    };

    // Store user record and email lookup concurrently to minimise round trips
    await Promise.all([
      this.kv.put(`user:${user.id}`, JSON.stringify(user)),
      this.kv.put(`user_email:${email}`, user.id),
    ]);

    return {
      user,
      message: 'User created successfully',
    };
  }

  /**
   * Get user by ID
   */
  async getUser(userId: string): Promise<GetUserResponse> {
    const userData = await this.kv.get(`user:${userId}`, 'text');

    if (!userData) {
      throw new Error(`User with ID ${userId} not found`);
    }

    const user: User = JSON.parse(userData);

    return {
      user,
    };
  }

  /**
   * Get user by email
   */
  async getUserByEmail(email: string): Promise<User | null> {
    const userId = await this.kv.get(`user_email:${email}`, 'text');

    if (!userId) {
      return null;
    }

    const userData = await this.kv.get(`user:${userId}`, 'text');

    if (!userData) {
      return null;
    }

    return JSON.parse(userData) as User;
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
      updatedAt: new Date().toISOString(),
    };

    // Persist updated user and adjust email mapping with minimal awaits
    const persistOperations: Promise<unknown>[] = [
      this.kv.put(`user:${userId}`, JSON.stringify(updatedUser)),
    ];

    if (request.email && request.email !== existingUser.email) {
      persistOperations.push(
        this.kv.delete(`user_email:${existingUser.email}`),
        this.kv.put(`user_email:${request.email}`, userId)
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
  async deleteUser(userId: string): Promise<DeleteUserResponse> {
    // Get existing user to get email for cleanup
    const { user: existingUser } = await this.getUser(userId);

    // Delete user data
    await this.kv.delete(`user:${userId}`);

    // Delete email mapping
    await this.kv.delete(`user_email:${existingUser.email}`);

    return {
      message: 'User deleted successfully',
      deletedUserId: userId,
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
