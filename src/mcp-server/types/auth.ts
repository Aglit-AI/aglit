export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
  authUrl: string;
  tokenUrl: string;
}

export interface TokenData {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: number;
  token_type: string;
  scope?: string;
}

export interface AuthProvider {
  id: string;
  name: string;
  config: OAuthConfig;
  getAuthUrl(state: string): string;
  exchangeCodeForToken(code: string): Promise<TokenData>;
  refreshToken(refreshToken: string): Promise<TokenData>;
  validateToken(token: string): Promise<boolean>;
}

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

export interface AuthState {
  state: string;
  providerId: string;
  userId?: string;
  redirectUrl?: string;
  createdAt: Date;
  expiresAt: Date;
}