import { AuthProvider, OAuthConfig, TokenData } from '@aglit-ai/types';
import fs from 'fs';
import path from 'path';

const DEFAULT_SCOPES = ['openid', 'profile', 'email', 'r_member_social', 'w_member_social'];

type LinkedInTokenResponse = {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
};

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
  String(resolveFromEnvAndDotenv('SERVER_PORT', 'PORT') || '49217').trim() || '49217';

const resolveRedirectUri = (): string =>
  (
    resolveFromEnvAndDotenv('AGLIT_LINKEDIN_REDIRECT_URI', 'LINKEDIN_REDIRECT_URI') ||
    `http://localhost:${resolveServerPort()}/user/oauth/linkedin/callback`
  ).trim();

const resolveScopes = (): string[] => {
  const configured = resolveFromEnvAndDotenv('AGLIT_LINKEDIN_SCOPES', 'LINKEDIN_SCOPES');
  if (!configured) {
    return DEFAULT_SCOPES;
  }
  const parsed = configured
    .split(/[,\s]+/)
    .map(entry => entry.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : DEFAULT_SCOPES;
};

export class LinkedInOAuthProvider implements AuthProvider {
  id = 'linkedin';
  name = 'LinkedIn';
  config: OAuthConfig;

  constructor() {
    this.config = this.resolveConfig();
  }

  private resolveConfig(): OAuthConfig {
    const clientId = resolveFromEnvAndDotenv('AGLIT_LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_ID');
    const clientSecret = resolveFromEnvAndDotenv(
      'AGLIT_LINKEDIN_CLIENT_SECRET',
      'LINKEDIN_CLIENT_SECRET'
    );

    const config: OAuthConfig = {
      clientId: clientId.trim(),
      clientSecret: clientSecret.trim(),
      redirectUri: resolveRedirectUri(),
      scopes: resolveScopes(),
      authUrl: 'https://www.linkedin.com/oauth/v2/authorization',
      tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    };
    this.config = config;
    return config;
  }

  isConfigured(): boolean {
    const config = this.resolveConfig();
    return Boolean(config.clientId && config.clientSecret);
  }

  getAuthUrl(state: string): string {
    if (!this.isConfigured()) {
      throw new Error('LinkedIn OAuth is not configured. Missing client id or client secret.');
    }
    const config = this.resolveConfig();
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      state,
      scope: config.scopes.join(' '),
    });
    return `${config.authUrl}?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string): Promise<TokenData> {
    if (!this.isConfigured()) {
      throw new Error('LinkedIn OAuth is not configured. Missing client id or client secret.');
    }
    const config = this.resolveConfig();
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
    });

    const response = await fetch(config.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });

    let payload: LinkedInTokenResponse = {};
    try {
      payload = (await response.json()) as LinkedInTokenResponse;
    } catch {
      payload = {};
    }

    if (!response.ok || !payload.access_token) {
      const message =
        payload.error_description ||
        payload.error ||
        `LinkedIn OAuth token exchange failed with status ${response.status}`;
      throw new Error(message);
    }

    const scopes =
      typeof payload.scope === 'string' && payload.scope.trim()
        ? payload.scope
            .split(/[,\s]+/)
            .map(entry => entry.trim())
            .filter(Boolean)
        : config.scopes;

    return {
      accessToken: payload.access_token,
      refreshToken:
        typeof payload.refresh_token === 'string' && payload.refresh_token.trim()
          ? payload.refresh_token.trim()
          : undefined,
      expiresAt:
        typeof payload.expires_in === 'number' ? Date.now() + payload.expires_in * 1000 : undefined,
      scopes,
    };
  }

  async refreshToken(_refreshToken: string): Promise<TokenData> {
    throw new Error('LinkedIn OAuth refresh is not supported in this flow. Re-run OAuth login.');
  }

  async revokeToken(_refreshToken: string): Promise<boolean> {
    return true;
  }
}
