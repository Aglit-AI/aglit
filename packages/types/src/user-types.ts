// User-related type definitions

// Plan types as string literals (more flexible than enum)
export type Plan = 'Free' | 'Pro' | 'Business' | 'Enterprise';

// OAuth provider types
export type OAuthProvider = 'google' | 'apple';

export type User = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  createdAt: string;
  updatedAt: string;
  // OAuth provider used to create this account
  provider: OAuthProvider;
  // Subscription-related fields
  plan?: Plan;
  subscriptionID?: string;
  planExpirationDate?: number; // Epoch timestamp in milliseconds
  isAutomaticRenewalDisabled?: boolean;
  // LLM provider preference
  llmProvider?: 'anthropic' | 'openai';
  // Anywhere access (user-level toggle for Web/Mobile app access to all agents)
  enableAnywhereAccess?: boolean;
  // Virtual machine settings
  runInVirtualMachine?: boolean;
  // OAuth token metadata (Google)
  googleRefreshToken?: string;
  googleAccessToken?: string;
  googleAccessTokenExpiresAt?: string;
  // OAuth token metadata (Apple)
  appleRefreshToken?: string;
  appleAccessToken?: string;
  appleAccessTokenExpiresAt?: string;
};

// Request/Response types for user operations
export type CreateUserRequest = {
  email: string;
  firstName: string;
  lastName: string;
  provider: OAuthProvider;
};

export type UpdateUserRequest = {
  email?: string;
  firstName?: string;
  lastName?: string;
  // Subscription-related updates
  plan?: Plan;
  subscriptionID?: string;
  planExpirationDate?: number;
  isAutomaticRenewalDisabled?: boolean;
  // LLM provider preference
  llmProvider?: 'anthropic' | 'openai';
  // Anywhere access (user-level toggle for Web/Mobile app access to all agents)
  enableAnywhereAccess?: boolean;
  // Virtual machine settings
  runInVirtualMachine?: boolean;
  // OAuth token metadata (Google)
  googleRefreshToken?: string | null;
  googleAccessToken?: string | null;
  googleAccessTokenExpiresAt?: string | null;
  // OAuth token metadata (Apple)
  appleRefreshToken?: string | null;
  appleAccessToken?: string | null;
  appleAccessTokenExpiresAt?: string | null;
};

export type GetUserResponse = {
  user: User;
};

export type CreateUserResponse = {
  user: User;
  message: string;
};

export type UpdateUserResponse = {
  user: User;
  message: string;
};

export type DeleteUserResponse = {
  message: string;
  deletedUserId: string;
};

// Authentication-related types - discriminated union by provider
export type CreateUserWithOAuthRequest =
  | {
      provider: 'google';
      accessToken: string;
    }
  | {
      provider: 'apple';
      identityToken: string;
      authorizationCode?: string;
      // Apple only provides name on first sign-in
      user?: {
        firstName?: string;
        lastName?: string;
      };
    };

export type CreateUserWithOAuthResponse = {
  user: User;
  sessionId: string;
  message: string;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  accessTokenExpiresAt?: string;
  csrfToken?: string;
  seatWarning?: string;
};
