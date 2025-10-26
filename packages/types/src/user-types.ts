// User-related type definitions

// Plan types as string literals (more flexible than enum)
export type Plan = 'Free' | 'Pro' | 'Business' | 'Enterprise';

export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  createdAt: string;
  updatedAt: string;
  // Subscription-related fields
  plan?: Plan;
  subscriptionID?: string;
  planExpirationDate?: number; // Epoch timestamp in milliseconds
  isAutomaticRenewalDisabled?: boolean;
  // LLM provider preference
  llmProvider?: 'anthropic' | 'openai';
  // Remote access settings
  enableFullRemoteAccess?: boolean;
  // Anywhere access (user-level toggle for Web/Mobile app access to all agents)
  enableAnywhereAccess?: boolean;
  // Virtual machine settings
  runInVirtualMachine?: boolean;
  // OAuth token metadata
  googleRefreshToken?: string;
  googleAccessToken?: string;
  googleAccessTokenExpiresAt?: string;
}

// Request/Response types for user operations
export interface CreateUserRequest {
  email: string;
  firstName: string;
  lastName: string;
}

export interface UpdateUserRequest {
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
  // Remote access settings
  enableFullRemoteAccess?: boolean;
  // Anywhere access (user-level toggle for Web/Mobile app access to all agents)
  enableAnywhereAccess?: boolean;
  // Virtual machine settings
  runInVirtualMachine?: boolean;
  // OAuth token metadata
  googleRefreshToken?: string | null;
  googleAccessToken?: string | null;
  googleAccessTokenExpiresAt?: string | null;
}

export interface GetUserResponse {
  user: User;
}

export interface CreateUserResponse {
  user: User;
  message: string;
}

export interface UpdateUserResponse {
  user: User;
  message: string;
}

export interface DeleteUserResponse {
  message: string;
  deletedUserId: string;
}

// Authentication-related types
export interface CreateUserWithOAuthRequest {
  googleAccessToken: string;
}

export interface CreateUserWithOAuthResponse {
  user: User;
  sessionId: string;
  message: string;
  accessToken?: string; // Optional for backward compatibility
  refreshToken?: string; // Optional refresh token for automatic token refresh
  expiresIn?: number; // Token expiry in seconds from Google OAuth response
  accessTokenExpiresAt?: string;
  csrfToken?: string;
  seatWarning?: string;
}
