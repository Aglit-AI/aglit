export interface UserConnection {
  id: string;
  userId: string;
  providerId: string;
  providerName: string;
  tokens: TokenData;
  metadata: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

export interface TokenData {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  scopes?: string[];
}

export interface AuthState {
  state: string;
  providerId: string;
  userId?: string;
  redirectUrl?: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
  authUrl: string;
  tokenUrl: string;
}

export interface GoogleOAuthConfig extends OAuthConfig {
  tenantId?: string;
}

export interface MicrosoftOAuthConfig extends OAuthConfig {
  tenantId: string;
}

export interface AuthProvider {
  id: string;
  name: string;
  config: OAuthConfig;
  getAuthUrl(state: string): string;
  exchangeCodeForToken(code: string): Promise<TokenData>;
  refreshToken(refreshToken: string): Promise<TokenData>;
  revokeToken?(refreshToken: string): Promise<boolean>;
}
