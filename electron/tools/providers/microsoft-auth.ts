import { AuthProvider, OAuthConfig, TokenData } from '../types/auth.js';
import fetch from 'node-fetch';

export class MicrosoftAuthProvider implements AuthProvider {
  id = 'microsoft';
  name = 'Microsoft';
  config: OAuthConfig;
  private tenantId: string;

  constructor(clientId: string, clientSecret: string, redirectUri: string, tenantId: string = 'common') {
    this.config = {
      clientId,
      clientSecret,
      redirectUri,
      scopes: [
        'User.Read',
        'Mail.Read',
        'Mail.Send',
        'Calendars.Read',
        'Calendars.ReadWrite',
        'Files.Read',
        'Files.ReadWrite',
        'Contacts.Read'
      ],
      authUrl: `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize`,
      tokenUrl: `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`
    };
    this.tenantId = tenantId;
  }

  getAuthUrl(state: string): string {
    const scopes = this.config.scopes.map(scope => `https://graph.microsoft.com/${scope}`).join(' ');
    
    const params = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: 'code',
      scope: scopes,
      state,
      response_mode: 'query'
    });

    return `${this.config.authUrl}?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string): Promise<TokenData> {
    try {
      const response = await fetch(this.config.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
          code,
          redirect_uri: this.config.redirectUri,
          grant_type: 'authorization_code'
        })
      });

      if (!response.ok) {
        throw new Error(`Token exchange failed: ${response.statusText}`);
      }

      const tokens = await response.json() as any;
      
      return {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresAt: tokens.expires_in ? Date.now() + (tokens.expires_in * 1000) : undefined,
        scopes: tokens.scope?.split(' ') || []
      };
    } catch (error) {
      throw new Error(`Failed to exchange code for token: ${error}`);
    }
  }

  async refreshToken(refreshToken: string): Promise<TokenData> {
    try {
      const response = await fetch(this.config.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
          refresh_token: refreshToken,
          grant_type: 'refresh_token'
        })
      });

      if (!response.ok) {
        throw new Error(`Token refresh failed: ${response.statusText}`);
      }

      const tokens = await response.json() as any;
      
      return {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || refreshToken,
        expiresAt: tokens.expires_in ? Date.now() + (tokens.expires_in * 1000) : undefined,
        scopes: tokens.scope?.split(' ') || []
      };
    } catch (error) {
      throw new Error(`Failed to refresh token: ${error}`);
    }
  }

  async revokeToken(refreshToken: string): Promise<boolean> {
    try {
      const response = await fetch(`https://login.microsoftonline.com/${this.tenantId}/oauth2/v2.0/logout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          client_id: this.config.clientId,
          refresh_token: refreshToken
        })
      });
      
      return response.ok;
    } catch (error) {
      console.error('Failed to revoke token:', error);
      return false;
    }
  }
}
