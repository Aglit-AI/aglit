// User-related type definitions

// Plan types as string literals (more flexible than enum)
export type Plan = 'Free' | 'Pro' | 'Business' | 'EnterpriseBasic' | 'EnterprisePro';

// OAuth provider types
export type OAuthProvider = 'google' | 'apple' | 'facebook' | 'x' | 'microsoft' | 'email' | 'oidc';
export type AnywhereAccessSharePlatform =
  | 'facebook'
  | 'messages'
  | 'tiktok'
  | 'instagram'
  | 'share_link';

/** Store-verified billing state. Only trusted purchase verification writes these fields. */
export type MobileStoreSubscription = {
  store: 'apple' | 'google' | 'microsoft';
  /** Private Microsoft Store proof; never returned by profile or subscription APIs. */
  microsoftStoreKey?: string;
  purchaseId: string;
  productId: string;
  expiresAt: number;
  active: boolean;
  verifiedAt: number;
};

export type StripeWebBilling = {
  customerId: string;
  subscriptionId?: string;
  active: boolean;
  expiresAt: number;
  verifiedAt: number;
};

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
  /** Trusted creation-only Anywhere Access trial policy. Missing records retain the original 30-day grant. Never accepted from public inputs. */
  accountTrialPolicy?: 'seven-days-v1' | 'thirty-days-v2';
  updatedAt: string;
  // OAuth provider used to create this account
  provider: OAuthProvider;
  // Profile picture URL from OAuth provider
  picture?: string;
  stripeWebBilling?: StripeWebBilling;
  mobileSubscriptions?: Partial<Record<'apple' | 'appleMac' | 'google' | 'microsoft', MobileStoreSubscription>>;
  hasSubscription?: boolean;
  // Subscription-related fields
  plan?: Plan;
  subscriptionID?: string;
  planExpirationDate?: number; // Epoch timestamp in milliseconds
  isAutomaticRenewalDisabled?: boolean;
  // Anywhere access (user-level toggle for Web/Mobile app access to all agents)
  enableAnywhereAccess?: boolean;
  anywhereAccessShareUnlockExpiresAt?: number;
  anywhereAccessShareUnlockClaimedAt?: number;
  anywhereAccessShareUnlockPlatform?: AnywhereAccessSharePlatform;
  // OAuth token metadata (Google)
  googleRefreshToken?: string;
  googleAccessToken?: string;
  googleAccessTokenExpiresAt?: string;
  // OAuth token metadata (Apple)
  appleRefreshToken?: string;
  appleAccessToken?: string;
  appleAccessTokenExpiresAt?: string;
  appleSignInClientId?: string;
  // OAuth token metadata (Facebook/Meta Graph)
  facebookAccessToken?: string;
  facebookAccessTokenExpiresAt?: string;
  // OAuth token metadata (X)
  xRefreshToken?: string;
  xAccessToken?: string;
  xAccessTokenExpiresAt?: string;
  xUsername?: string;
  // OAuth token metadata (Microsoft)
  microsoftRefreshToken?: string;
  microsoftAccessToken?: string;
  microsoftAccessTokenExpiresAt?: string;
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
  stripeWebBilling?: StripeWebBilling;
  mobileSubscriptions?: Partial<Record<'apple' | 'appleMac' | 'google' | 'microsoft', MobileStoreSubscription>>;
  hasSubscription?: boolean;
  // Subscription-related updates
  plan?: Plan;
  subscriptionID?: string;
  planExpirationDate?: number;
  isAutomaticRenewalDisabled?: boolean;
  // Anywhere access (user-level toggle for Web/Mobile app access to all agents)
  enableAnywhereAccess?: boolean;
  anywhereAccessShareUnlockExpiresAt?: number;
  anywhereAccessShareUnlockClaimedAt?: number;
  anywhereAccessShareUnlockPlatform?: AnywhereAccessSharePlatform;
  // OAuth token metadata (Google)
  googleRefreshToken?: string | null;
  googleAccessToken?: string | null;
  googleAccessTokenExpiresAt?: string | null;
  // OAuth token metadata (Apple)
  appleRefreshToken?: string | null;
  appleAccessToken?: string | null;
  appleAccessTokenExpiresAt?: string | null;
  appleSignInClientId?: string | null;
  // OAuth token metadata (Facebook/Meta Graph)
  facebookAccessToken?: string | null;
  facebookAccessTokenExpiresAt?: string | null;
  // OAuth token metadata (X)
  xRefreshToken?: string | null;
  xAccessToken?: string | null;
  xAccessTokenExpiresAt?: string | null;
  xUsername?: string | null;
  // OAuth token metadata (Microsoft)
  microsoftRefreshToken?: string | null;
  microsoftAccessToken?: string | null;
  microsoftAccessTokenExpiresAt?: string | null;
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

// Authentication-related types - discriminated union by provider
export type CreateUserWithOAuthRequest =
  | {
      provider: 'google';
      /** Authorization code from Google OAuth flow (exchanged server-side for tokens) */
      authorizationCode?: string;
      /** Native Google access token for mobile sign-in flows that skip server-side code exchange */
      accessToken?: string;
      /** Native Google ID token for mobile sign-in flows that only need login identity */
      loginIdentityToken?: string;
      /** Redirect URI that was used in the OAuth flow (required for web flow, optional for native Google Sign-In) */
      redirectUri?: string;
      /** Public Google OAuth client ID that initiated the authorization-code flow */
      oauthClientId?: string;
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
    }
  | {
      provider: 'facebook';
      /** Authorization code from Facebook Login OAuth flow (exchanged server-side) */
      authorizationCode: string;
      /** Redirect URI that was used in the OAuth flow */
      redirectUri: string;
    }
  | {
      provider: 'x';
      /** OAuth 1.0a request token returned to the callback URL */
      oauthToken: string;
      /** OAuth 1.0a verifier returned to the callback URL */
      oauthVerifier: string;
      /** Temporary request-token secret issued alongside oauthToken */
      oauthTokenSecret: string;
    }
  | {
      provider: 'x';
      /** Authorization code from X OAuth 2.0 Authorization Code with PKCE flow */
      authorizationCode: string;
      /** Redirect URI that was used in the OAuth flow */
      redirectUri: string;
      /** PKCE verifier generated by the client for the authorization request */
      codeVerifier: string;
    }
  | {
      provider: 'microsoft';
      /** Authorization code from Microsoft OAuth flow (exchanged server-side) */
      authorizationCode: string;
      /** Redirect URI that was used in the OAuth flow */
      redirectUri: string;
      /** Optional PKCE verifier for public-client/native app flow */
      codeVerifier?: string;
    };

export type CreateUserWithOAuthResponse = {
  user: User;
  sessionId: string;
  message: string;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  accessTokenExpiresAt?: string;
  scopes?: string[];
  csrfToken?: string;
  seatWarning?: string;
};
