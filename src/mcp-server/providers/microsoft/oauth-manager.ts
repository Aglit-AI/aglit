import { ConfidentialClientApplication, PublicClientApplication } from '@azure/msal-node';
import crypto from 'crypto';

export interface MicrosoftTokens {
  access_token: string;
  refresh_token?: string;
  scope?: string;
  expires_in?: number;
  expires_at?: number;
  token_type?: string;
}

export interface MicrosoftConnection {
  id: string;
  providerId: string;
  providerName: string;
  userId: string;
  tokens: MicrosoftTokens;
  createdAt: Date;
  updatedAt: Date;
}

export class MicrosoftOAuthManager {
  id = 'microsoft';
  name = 'Microsoft';
  private msalClient: PublicClientApplication;
  private userTokens: Map<string, MicrosoftTokens> = new Map();
  private activeStates: Map<string, { userId: string; timestamp: number }> = new Map();

  constructor(clientId: string, tenantId: string) {
    const msalConfig = {
      auth: {
        clientId,
        authority: `https://login.microsoftonline.com/${tenantId}`
      }
    };
    this.msalClient = new PublicClientApplication(msalConfig);
  }

  // Generate secure state for OAuth flow
  generateState(userId: string): string {
    const state = crypto.randomBytes(32).toString('hex');
    this.activeStates.set(state, { userId, timestamp: Date.now() });
    return state;
  }

  // Validate OAuth state
  validateState(state: string): { userId: string } | null {
    const stateData = this.activeStates.get(state);
    if (!stateData) return null;
    
    // Remove old states (expire after 10 minutes)
    if (Date.now() - stateData.timestamp > 10 * 60 * 1000) {
      this.activeStates.delete(state);
      return null;
    }
    
    // Clean up the state
    this.activeStates.delete(state);
    return { userId: stateData.userId };
  }

  // Get Microsoft OAuth URL
  getAuthUrl(userId: string): string {
    const state = this.generateState(userId);
    
    const scopes = [
      'https://graph.microsoft.com/User.Read',
      'https://graph.microsoft.com/Mail.Read',
      'https://graph.microsoft.com/Mail.Send',
      'https://graph.microsoft.com/Mail.ReadWrite',
      'https://graph.microsoft.com/Calendars.Read',
      'https://graph.microsoft.com/Calendars.ReadWrite',
      'https://graph.microsoft.com/Files.Read',
      'https://graph.microsoft.com/Files.ReadWrite',
      'offline_access'
    ];

    const authUrl = `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?` +
      `client_id=${process.env.MICROSOFT_CLIENT_ID}&` +
      `response_type=code&` +
      `redirect_uri=${encodeURIComponent(process.env.OAUTH_REDIRECT_URI || 'http://localhost:8080/oauth-callback')}&` +
      `scope=${encodeURIComponent(scopes.join(' '))}&` +
      `state=${state}&` +
      `response_mode=query`;

    return authUrl;
  }

  // Handle Microsoft OAuth callback
  async handleCallback(state: string, code: string): Promise<MicrosoftConnection> {
    const stateData = this.validateState(state);
    if (!stateData) {
      throw new Error('Invalid or expired OAuth state');
    }

    // For now, we'll use a simplified token exchange
    // In a real implementation, you'd use MSAL to exchange the code for tokens
    const tokens: MicrosoftTokens = {
      access_token: 'placeholder_token', // This would be the real token
      token_type: 'Bearer',
      scope: 'https://graph.microsoft.com/User.Read'
    };

    // Store tokens
    const tokenKey = `microsoft_${stateData.userId}`;
    this.userTokens.set(tokenKey, tokens);

    const connection: MicrosoftConnection = {
      id: `microsoft_${stateData.userId}_${Date.now()}`,
      providerId: 'microsoft',
      providerName: 'Microsoft',
      userId: stateData.userId,
      tokens,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    console.log(`✅ Microsoft OAuth completed for user ${stateData.userId}`);
    return connection;
  }

  // Check if user is authenticated
  isAuthenticated(userId: string): boolean {
    const tokens = this.userTokens.get(`microsoft_${userId}`);
    return !!tokens;
  }

  // Get user tokens
  getTokens(userId: string): MicrosoftTokens | undefined {
    return this.userTokens.get(`microsoft_${userId}`);
  }

  // Get user connections
  getUserConnections(userId: string): MicrosoftConnection[] {
    const tokens = this.userTokens.get(`microsoft_${userId}`);
    if (!tokens) return [];

    return [{
      id: `microsoft_${userId}_${Date.now()}`,
      providerId: 'microsoft',
      providerName: 'Microsoft',
      userId,
      tokens,
      createdAt: new Date(),
      updatedAt: new Date()
    }];
  }

  // Revoke connection
  revokeConnection(userId: string): boolean {
    const key = `microsoft_${userId}`;
    const existed = this.userTokens.has(key);
    this.userTokens.delete(key);
    console.log(`🔐 Revoked Microsoft connection for user ${userId}`);
    return existed;
  }

  // Clean up expired states
  cleanupExpiredStates(): void {
    const now = Date.now();
    
    // Clean up OAuth states
    for (const [state, data] of this.activeStates.entries()) {
      if (now - data.timestamp > 10 * 60 * 1000) { // 10 minutes
        this.activeStates.delete(state);
      }
    }
  }

  // Get OAuth2 client for API calls (placeholder for Microsoft)
  getOAuth2Client(userId: string): any {
    const tokens = this.userTokens.get(`microsoft_${userId}`);
    if (!tokens) {
      throw new Error('User not authenticated with Microsoft');
    }
    
    // For Microsoft, we'd return an MSAL client or Graph client
    // For now, return a placeholder
    return {
      accessToken: tokens.access_token,
      scopes: tokens.scope
    };
  }
}
