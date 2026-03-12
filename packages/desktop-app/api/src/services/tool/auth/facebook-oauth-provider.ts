import { AuthProvider, OAuthConfig, TokenData } from '@aglit-ai/types';

type FacebookTokenResponse = {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  error?: {
    message?: string;
    type?: string;
    code?: number;
  };
};

const DEFAULT_SCOPES = [
  'pages_manage_posts',
  'pages_read_engagement',
  'pages_messaging',
  'pages_show_list',
  'instagram_basic',
  'instagram_manage_messages',
  'instagram_content_publish',
];

const resolveServerPort = (): string =>
  String(process.env.SERVER_PORT || process.env.PORT || '49217').trim() || '49217';

const resolveRedirectUri = (): string =>
  (
    process.env.AGLIT_FACEBOOK_REDIRECT_URI ||
    `http://localhost:${resolveServerPort()}/user/oauth/facebook/callback`
  ).trim();

const resolveScopes = (): string[] => {
  const configured = process.env.AGLIT_FACEBOOK_SCOPES?.trim();
  if (!configured) {
    return DEFAULT_SCOPES;
  }
  const parsed = configured
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : DEFAULT_SCOPES;
};

const parseTokenResponse = async (response: Response): Promise<FacebookTokenResponse> => {
  const raw = await response.text();
  try {
    return raw ? (JSON.parse(raw) as FacebookTokenResponse) : {};
  } catch {
    return {};
  }
};

const assertFacebookSuccess = (
  payload: FacebookTokenResponse,
  fallbackMessage: string
): string => {
  const accessToken = typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
  if (!accessToken) {
    const errorMessage =
      payload?.error?.message?.trim() ||
      payload?.error?.type?.trim() ||
      fallbackMessage;
    throw new Error(errorMessage);
  }
  return accessToken;
};

export class FacebookOAuthProvider implements AuthProvider {
  id = 'facebook';
  name = 'Facebook';
  config: OAuthConfig;

  constructor() {
    const clientId = (
      process.env.AGLIT_FACEBOOK_APP_ID ||
      process.env.FACEBOOK_APP_ID ||
      process.env.META_APP_ID ||
      ''
    ).trim();
    const clientSecret = (
      process.env.AGLIT_FACEBOOK_APP_SECRET ||
      process.env.FACEBOOK_APP_SECRET ||
      process.env.META_APP_SECRET ||
      ''
    ).trim();
    const redirectUri = resolveRedirectUri();
    const scopes = resolveScopes();

    this.config = {
      clientId,
      clientSecret,
      redirectUri,
      scopes,
      authUrl: 'https://www.facebook.com/v22.0/dialog/oauth',
      tokenUrl: 'https://graph.facebook.com/v22.0/oauth/access_token',
    };
  }

  isConfigured(): boolean {
    return Boolean(this.config.clientId && this.config.clientSecret);
  }

  getAuthUrl(state: string): string {
    if (!this.isConfigured()) {
      throw new Error('Facebook OAuth is not configured. Missing app id/secret.');
    }
    const params = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      state,
      response_type: 'code',
      scope: this.config.scopes.join(','),
    });
    return `${this.config.authUrl}?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string): Promise<TokenData> {
    if (!this.isConfigured()) {
      throw new Error('Facebook OAuth is not configured. Missing app id/secret.');
    }

    const params = new URLSearchParams({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      redirect_uri: this.config.redirectUri,
      code,
    });

    const shortLivedResponse = await fetch(`${this.config.tokenUrl}?${params.toString()}`, {
      method: 'GET',
    });
    const shortLivedPayload = await parseTokenResponse(shortLivedResponse);
    const shortLivedToken = assertFacebookSuccess(
      shortLivedPayload,
      'Failed to exchange Facebook auth code for access token.'
    );

    // Exchange for long-lived user token when possible.
    const longLivedParams = new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      fb_exchange_token: shortLivedToken,
    });
    const longLivedResponse = await fetch(`${this.config.tokenUrl}?${longLivedParams.toString()}`, {
      method: 'GET',
    });
    const longLivedPayload = await parseTokenResponse(longLivedResponse);
    const accessToken = longLivedResponse.ok
      ? assertFacebookSuccess(longLivedPayload, 'Failed to exchange Facebook token.')
      : shortLivedToken;
    const expiresIn = longLivedPayload.expires_in || shortLivedPayload.expires_in;

    return {
      accessToken,
      expiresAt: typeof expiresIn === 'number' ? Date.now() + expiresIn * 1000 : undefined,
      scopes: this.config.scopes,
    };
  }

  async refreshToken(_refreshToken: string): Promise<TokenData> {
    throw new Error(
      'Facebook OAuth does not support refresh tokens in this flow. Re-run OAuth login.'
    );
  }

  async revokeToken(_refreshToken: string): Promise<boolean> {
    // Best-effort revoke is not guaranteed in this flow.
    return true;
  }
}
