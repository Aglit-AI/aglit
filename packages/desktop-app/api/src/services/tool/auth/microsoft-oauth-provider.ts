import { AuthProvider, OAuthConfig, TokenData } from '@aglit-ai/types';
import fs from 'fs';
import path from 'path';

type MicrosoftTokenResponse = {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
};

const DEFAULT_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'User.Read',
  'Files.ReadWrite',
  'Mail.ReadWrite',
  'Mail.Send',
  'Calendars.ReadWrite',
];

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

const resolveTenantId = (): string =>
  (
    resolveFromEnvAndDotenv(
      'AGLIT_MICROSOFT_TENANT_ID',
      'MICROSOFT_TENANT_ID',
      'AZURE_TENANT_ID',
      'AZURE_AD_TENANT_ID'
    ) || 'common'
  ).trim();

const resolveRedirectUri = (): string =>
  (
    resolveFromEnvAndDotenv(
      'AGLIT_MICROSOFT_REDIRECT_URI',
      'AGLIT_MICROSOFT_OAUTH_REDIRECT_URI',
      'MICROSOFT_REDIRECT_URI'
    ) || `http://127.0.0.1:${resolveServerPort()}/user/oauth/microsoft/callback`
  ).trim();

const resolveScopes = (): string[] => {
  const configured = resolveFromEnvAndDotenv('AGLIT_MICROSOFT_SCOPES', 'MICROSOFT_SCOPES');
  if (!configured) {
    return DEFAULT_SCOPES;
  }
  const parsed = configured
    .split(/[,\s]+/)
    .map(entry => entry.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : DEFAULT_SCOPES;
};

export class MicrosoftOAuthProvider implements AuthProvider {
  id = 'microsoft';
  name = 'Microsoft';
  config: OAuthConfig;

  constructor() {
    this.config = this.resolveConfig();
  }

  private resolveConfig(): OAuthConfig {
    const clientId = resolveFromEnvAndDotenv(
      'AGLIT_MICROSOFT_CLIENT_ID',
      'MICROSOFT_CLIENT_ID',
      'AZURE_CLIENT_ID',
      'AZURE_AD_CLIENT_ID'
    );
    const clientSecret = resolveFromEnvAndDotenv(
      'AGLIT_MICROSOFT_CLIENT_SECRET',
      'MICROSOFT_CLIENT_SECRET',
      'AZURE_CLIENT_SECRET',
      'AZURE_AD_CLIENT_SECRET'
    );
    const tenantId = resolveTenantId() || 'common';

    const config: OAuthConfig = {
      clientId: clientId.trim(),
      clientSecret: clientSecret.trim(),
      redirectUri: resolveRedirectUri(),
      scopes: resolveScopes(),
      authUrl: `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize`,
      tokenUrl: `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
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
      throw new Error('Microsoft OAuth is not configured. Missing client id or client secret.');
    }
    const config = this.resolveConfig();
    const params = new URLSearchParams({
      client_id: config.clientId,
      response_type: 'code',
      redirect_uri: config.redirectUri,
      response_mode: 'query',
      scope: config.scopes.join(' '),
      state,
    });
    return `${config.authUrl}?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string): Promise<TokenData> {
    if (!this.isConfigured()) {
      throw new Error('Microsoft OAuth is not configured. Missing client id or client secret.');
    }
    const config = this.resolveConfig();
    const body = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: config.redirectUri,
      scope: config.scopes.join(' '),
    });

    const response = await fetch(config.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });

    let payload: MicrosoftTokenResponse = {};
    try {
      payload = (await response.json()) as MicrosoftTokenResponse;
    } catch {
      payload = {};
    }

    if (!response.ok || !payload.access_token) {
      const message =
        payload.error_description ||
        payload.error ||
        `Microsoft OAuth token exchange failed with status ${response.status}`;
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

  async refreshToken(refreshToken: string): Promise<TokenData> {
    if (!this.isConfigured()) {
      throw new Error('Microsoft OAuth is not configured. Missing client id or client secret.');
    }
    if (!refreshToken || !refreshToken.trim()) {
      throw new Error('Microsoft OAuth refresh token is required.');
    }
    const config = this.resolveConfig();
    const body = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken.trim(),
      redirect_uri: config.redirectUri,
      scope: config.scopes.join(' '),
    });

    const response = await fetch(config.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });

    let payload: MicrosoftTokenResponse = {};
    try {
      payload = (await response.json()) as MicrosoftTokenResponse;
    } catch {
      payload = {};
    }

    if (!response.ok || !payload.access_token) {
      const message =
        payload.error_description ||
        payload.error ||
        `Microsoft OAuth refresh failed with status ${response.status}`;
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
          : refreshToken.trim(),
      expiresAt:
        typeof payload.expires_in === 'number' ? Date.now() + payload.expires_in * 1000 : undefined,
      scopes,
    };
  }

  async revokeToken(_refreshToken: string): Promise<boolean> {
    return true;
  }
}
