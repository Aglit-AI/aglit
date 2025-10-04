import { google } from 'googleapis';

import { AuthProvider, OAuthConfig, TokenData } from '@aglit-ai/types';
import { getFetch } from '../../../../../utils/fetch';

export class GoogleAuthProvider implements AuthProvider {
  id = 'google';
  name = 'Google';
  config: OAuthConfig;
  private oauth2Client: any;

  constructor(clientId: string, clientSecret: string, redirectUri: string) {
    console.log('🔐 [GoogleAuthProvider] Constructor called with:', {
      clientId: clientId || '(empty)',
      hasSecret: !!clientSecret,
      redirectUri
    });

    this.config = {
      clientId,
      clientSecret,
      redirectUri,
      scopes: [
        'https://www.googleapis.com/auth/userinfo.profile',
        'https://www.googleapis.com/auth/userinfo.email',
        'openid',
      ],
      authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
    };

    this.oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
  }

  getAuthUrl(state: string): string {
    const scopes = this.config.scopes.join(' ');

    const params = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: 'code',
      scope: scopes,
      state,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
    });

    return `${this.config.authUrl}?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string): Promise<TokenData> {
    try {
      console.log('🔄 [GoogleAuth] Exchanging code for token...');
      console.log('🔧 [GoogleAuth] Client ID:', this.config.clientId?.substring(0, 20) + '...');
      console.log('🔧 [GoogleAuth] Redirect URI:', this.config.redirectUri);
      console.log('🔧 [GoogleAuth] Code length:', code?.length);

      const { tokens } = await this.oauth2Client.getToken(code);

      return {
        accessToken: tokens.access_token!,
        refreshToken: tokens.refresh_token,
        expiresAt: tokens.expiry_date ? new Date(tokens.expiry_date).getTime() : undefined,
        scopes: tokens.scope?.split(' ') || [],
      };
    } catch (error: any) {
      console.error('❌ [GoogleAuth] Token exchange failed:', {
        error: error.message,
        details: error.response?.data || error.details || 'No additional details',
        status: error.response?.status,
        statusText: error.response?.statusText
      });
      throw new Error(`Failed to exchange code for token: ${error.message}`);
    }
  }

  async refreshToken(refreshToken: string): Promise<TokenData> {
    try {
      this.oauth2Client.setCredentials({
        refresh_token: refreshToken,
      });

      const { credentials } = await this.oauth2Client.refreshAccessToken();

      return {
        accessToken: credentials.access_token!,
        refreshToken: credentials.refresh_token || refreshToken,
        expiresAt: credentials.expiry_date
          ? new Date(credentials.expiry_date).getTime()
          : undefined,
        scopes: credentials.scope?.split(' ') || [],
      };
    } catch (error) {
      throw new Error(`Failed to refresh token: ${error}`);
    }
  }

  async revokeToken(refreshToken: string): Promise<boolean> {
    try {
      const fetch = await getFetch();
      const response = await fetch(`https://oauth2.googleapis.com/revoke?token=${refreshToken}`, {
        method: 'POST',
      });

      return response.ok;
    } catch (error) {
      console.error('Failed to revoke token:', error);
      return false;
    }
  }
}
