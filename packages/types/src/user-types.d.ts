export type Plan = 'Free' | 'Pro' | 'Business' | 'Enterprise';
export type OAuthProvider = 'google' | 'apple';
export type User = {
  /**
   * Internal ID (format: `{provider}_{externalId}`, e.g., `google_123` or `apple_456`).
   * @deprecated Use `userId` for public-facing identifiers. This field is kept for backward compatibility.
   */
  id: string;
  /**
   * Public user ID (UUID). Use this when sharing agent configs or in public URLs
   * to avoid leaking the user's Google/Apple external ID.
   */
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  createdAt: string;
  updatedAt: string;
  provider: OAuthProvider;
  picture?: string;
  plan?: Plan;
  subscriptionID?: string;
  planExpirationDate?: number;
  isAutomaticRenewalDisabled?: boolean;
  enableAnywhereAccess?: boolean;
  runInVirtualMachine?: boolean;
  googleRefreshToken?: string;
  googleAccessToken?: string;
  googleAccessTokenExpiresAt?: string;
  appleRefreshToken?: string;
  appleAccessToken?: string;
  appleAccessTokenExpiresAt?: string;
  appleSignInClientId?: string;
};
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
  plan?: Plan;
  subscriptionID?: string;
  planExpirationDate?: number;
  isAutomaticRenewalDisabled?: boolean;
  enableAnywhereAccess?: boolean;
  runInVirtualMachine?: boolean;
  googleRefreshToken?: string | null;
  googleAccessToken?: string | null;
  googleAccessTokenExpiresAt?: string | null;
  appleRefreshToken?: string | null;
  appleAccessToken?: string | null;
  appleAccessTokenExpiresAt?: string | null;
  appleSignInClientId?: string | null;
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
  /**
   * Count of published agent archives that were removed during account deletion
   */
  deletedAgentCount?: number;
  /**
   * True when we successfully scheduled subscription cancellation at the end of the cycle
   */
  subscriptionCancellationScheduled?: boolean;
  /**
   * Whether remote access tunnels were removed as part of the deletion
   */
  remoteAccessRevoked?: boolean;
  /**
   * When we could not cancel the subscription we provide a human readable reason
   */
  subscriptionCancellationError?: string;
};
export type CreateUserWithOAuthRequest =
  | {
      provider: 'google';
      /** Authorization code from Google OAuth flow (exchanged server-side for tokens) */
      authorizationCode: string;
      /** Redirect URI that was used in the OAuth flow */
      redirectUri: string;
    }
  | {
      provider: 'apple';
      /** Identity token from Apple Sign In (JWT) */
      identityToken: string;
      /** Authorization code for exchanging to refresh token (optional) */
      authorizationCode?: string;
      /** Redirect URI used in the OAuth flow (optional) */
      redirectUri?: string;
      /** Apple user name - only provided on first sign-in */
      firstName?: string;
      /** Apple user last name - only provided on first sign-in */
      lastName?: string;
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
