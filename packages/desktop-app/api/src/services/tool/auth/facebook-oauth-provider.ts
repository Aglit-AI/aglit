import { AuthProvider, OAuthConfig, TokenData } from '@aglit-ai/types';
import fs from 'fs';
import path from 'path';
import { getManagementApiBaseUrl } from '../../../config/remote-config';

type PublicApiMetaExchangeResponse = {
  accessToken?: string;
  expiresIn?: number;
  scopes?: string[];
  reason?: string;
  requiredEnv?: string[];
  error?: string;
  message?: string;
};

const DEFAULT_SCOPES = [
  'business_management',
  'pages_read_engagement',
  'pages_show_list',
  'pages_manage_metadata',
  'instagram_business_basic',
  'instagram_business_content_publish',
  'instagram_business_manage_messages',
];
const FACEBOOK_DESKTOP_STATE_MARKER = '::facebook-desktop::';
const DEFAULT_PUBLIC_REDIRECT_URI = 'https://app.aglit.ai/oauth/callback';
const DEFAULT_DESKTOP_CALLBACK_PATH = '/user/oauth/facebook/callback';

const parseDotenv = (filePath: string): Map<string, string> => {
  const entries = new Map<string, string>();
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIndex = trimmed.indexOf('=');
      if (eqIndex <= 0) continue;
      const key = trimmed.slice(0, eqIndex).trim();
      let value = trimmed.slice(eqIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key) {
        entries.set(key, value);
      }
    }
  } catch {
    // Best effort only.
  }
  return entries;
};

const resolveFromEnvAndDotenv = (...keys: string[]): string => {
  for (const key of keys) {
    const processValue = process.env[key];
    if (typeof processValue === 'string' && processValue.trim()) {
      return processValue.trim();
    }
  }

  const cwd = process.cwd();
  const dotenvFiles = [path.join(cwd, '.env.development'), path.join(cwd, '.env')];
  for (const dotenvFile of dotenvFiles) {
    const entries = parseDotenv(dotenvFile);
    for (const key of keys) {
      const value = entries.get(key);
      if (typeof value === 'string' && value.trim()) {
        return value.trim();
      }
    }
  }

  return '';
};

const resolveServerPort = (): string =>
  String(resolveFromEnvAndDotenv('SERVER_PORT', 'PORT') || '49117').trim() || '49117';

const resolveDesktopAppScheme = (): string =>
  (
    resolveFromEnvAndDotenv('AGLIT_APP_SCHEME') ||
    (process.env.NODE_ENV === 'development' ? 'aglit-ai-dev' : 'aglit-ai')
  ).trim();

const resolveDesktopCallbackPath = (): string => {
  const configured = (
    resolveFromEnvAndDotenv('AGLIT_FACEBOOK_TOOL_CALLBACK_PATH') || DEFAULT_DESKTOP_CALLBACK_PATH
  ).trim();
  return configured.startsWith('/') ? configured : DEFAULT_DESKTOP_CALLBACK_PATH;
};

const resolveRedirectUri = (): string =>
  (
    resolveFromEnvAndDotenv('AGLIT_FACEBOOK_OAUTH_REDIRECT_URI', 'AGLIT_FACEBOOK_REDIRECT_URI') ||
    DEFAULT_PUBLIC_REDIRECT_URI
  ).trim();

const decorateStateForDesktopBridge = (state: string): string => {
  const scheme = resolveDesktopAppScheme();
  const port = resolveServerPort();
  const callbackPath = encodeURIComponent(resolveDesktopCallbackPath());
  return `${state}${FACEBOOK_DESKTOP_STATE_MARKER}${scheme}::${port}::${callbackPath}`;
};

const resolveScopes = (): string[] => {
  const configured = resolveFromEnvAndDotenv('AGLIT_FACEBOOK_API_SCOPES', 'AGLIT_FACEBOOK_SCOPES');
  if (!configured) {
    return DEFAULT_SCOPES;
  }
  const parsed = configured
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : DEFAULT_SCOPES;
};

export class FacebookOAuthProvider implements AuthProvider {
  id = 'facebook';
  name = 'Facebook';
  config: OAuthConfig;

  constructor() {
    this.config = this.resolveConfig();
  }

  private resolveConfig(): OAuthConfig {
    const apiClientId = resolveFromEnvAndDotenv(
      'AGLIT_FACEBOOK_API_APP_ID',
      'AGLIT_META_API_FACEBOOK_APP_ID',
      'FACEBOOK_API_APP_ID',
      'META_API_FACEBOOK_APP_ID'
    );
    const clientId =
      apiClientId ||
      resolveFromEnvAndDotenv('AGLIT_FACEBOOK_APP_ID', 'FACEBOOK_APP_ID', 'META_APP_ID');

    const config: OAuthConfig = {
      clientId: clientId.trim(),
      clientSecret: '',
      redirectUri: resolveRedirectUri(),
      scopes: resolveScopes(),
      authUrl: 'https://www.facebook.com/v22.0/dialog/oauth',
      tokenUrl: 'https://graph.facebook.com/v22.0/oauth/access_token',
    };
    this.config = config;
    return config;
  }

  isConfigured(): boolean {
    const config = this.resolveConfig();
    return Boolean(config.clientId);
  }

  getAuthUrl(state: string): string {
    if (!this.isConfigured()) {
      throw new Error('Facebook OAuth is not configured. Missing app id.');
    }
    const config = this.resolveConfig();
    const params = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      state: decorateStateForDesktopBridge(state),
      response_type: 'code',
      scope: config.scopes.join(','),
    });
    return `${config.authUrl}?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string): Promise<TokenData> {
    if (!this.isConfigured()) {
      throw new Error('Facebook OAuth is not configured. Missing app id.');
    }
    const config = this.resolveConfig();
    const managementApiBase = getManagementApiBaseUrl().replace(/\/+$/, '');
    const response = await fetch(`${managementApiBase}/users/oauth/meta/exchange`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        provider: 'facebook',
        authorizationCode: code,
        redirectUri: config.redirectUri,
      }),
    });

    let payload: PublicApiMetaExchangeResponse = {};
    try {
      payload = (await response.json()) as PublicApiMetaExchangeResponse;
    } catch {
      payload = {};
    }

    if (!response.ok || !payload.accessToken) {
      const requiredEnv = Array.isArray(payload.requiredEnv)
        ? payload.requiredEnv.filter(entry => typeof entry === 'string' && entry.trim())
        : [];
      if (payload.reason === 'public_api_facebook_oauth_not_configured') {
        throw new Error(
          `Meta Graph OAuth is not configured in public-api. Missing env: ${requiredEnv.join(', ') || 'FACEBOOK_API_APP_ID, FACEBOOK_API_APP_SECRET'}`
        );
      }
      const message =
        payload.message ||
        payload.error ||
        `Public API Meta OAuth exchange failed with status ${response.status}`;
      throw new Error(message);
    }

    const expiresIn = payload.expiresIn;

    return {
      accessToken: payload.accessToken,
      expiresAt: typeof expiresIn === 'number' ? Date.now() + expiresIn * 1000 : undefined,
      scopes:
        Array.isArray(payload.scopes) && payload.scopes.length > 0 ? payload.scopes : config.scopes,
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
