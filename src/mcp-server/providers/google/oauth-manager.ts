import { google } from 'googleapis';
import crypto from 'crypto';

export interface GoogleTokens {
  access_token: string;
  refresh_token?: string;
  scope?: string;
  expires_in?: number;
  expires_at?: number;
  token_type?: string;
}

export interface GoogleConnection {
  id: string;
  providerId: string;
  providerName: string;
  userId: string;
  tokens: GoogleTokens;
  createdAt: Date;
  updatedAt: Date;
}

export class GoogleOAuthManager {
  id = 'google';
  name = 'Google';
  private oauth2Client: any;
  private userTokens: Map<string, GoogleTokens> = new Map();
  private activeStates: Map<string, { userId: string; timestamp: number }> = new Map();
  private pkceStates: Map<string, { codeVerifier: string; timestamp: number }> = new Map();

  constructor(clientId: string, clientSecret: string, redirectUri: string) {
    this.oauth2Client = new google.auth.OAuth2(
      clientId,
      clientSecret,
      redirectUri
    );
  }

  // Generate secure state for OAuth flow
  generateState(userId: string): string {
    const state = crypto.randomBytes(32).toString('hex');
    this.activeStates.set(state, { userId, timestamp: Date.now() });
    return state;
  }

  // Generate PKCE code verifier and challenge
  generatePKCE(): { codeVerifier: string; codeChallenge: string } {
    const codeVerifier = crypto.randomBytes(128).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    return { codeVerifier, codeChallenge };
  }

  // Store PKCE state
  storePKCEState(state: string, codeVerifier: string): void {
    this.pkceStates.set(state, { codeVerifier, timestamp: Date.now() });
  }

  // Get and cleanup PKCE state
  getPKCEState(state: string): string | null {
    const pkceData = this.pkceStates.get(state);
    if (pkceData) {
      this.pkceStates.delete(state);
      return pkceData.codeVerifier;
    }
    return null;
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

  // Get Google OAuth URL with PKCE
  getAuthUrl(userId: string): string {
    const state = this.generateState(userId);
    const { codeVerifier, codeChallenge } = this.generatePKCE();
    this.storePKCEState(state, codeVerifier);

    // Request all scopes needed for the tools
    const scopes = [
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/calendar.readonly',
      'https://www.googleapis.com/auth/calendar.events',
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/drive.file',
      'https://www.googleapis.com/auth/contacts.readonly',
      'https://www.googleapis.com/auth/admin.directory.user.readonly'
    ];

    const authUrl = this.oauth2Client.generateAuthUrl({
      access_type: 'offline',
      scope: scopes,
      state,
      prompt: 'consent',
      include_granted_scopes: true,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256'
    });

    return authUrl;
  }

  // Handle Google OAuth callback with PKCE
  async handleCallback(state: string, code: string): Promise<GoogleConnection> {
    const stateData = this.validateState(state);
    if (!stateData) {
      throw new Error('Invalid or expired OAuth state');
    }

    // Get the code verifier for PKCE
    const codeVerifier = this.getPKCEState(state);
    if (!codeVerifier) {
      throw new Error('Invalid PKCE state - code verifier not found');
    }

    const { tokens } = await this.oauth2Client.getToken({
      code,
      codeVerifier // Include PKCE code verifier
    });

    this.oauth2Client.setCredentials(tokens);

    // Store tokens
    const tokenKey = `google_${stateData.userId}`;
    this.userTokens.set(tokenKey, tokens);

    const connection: GoogleConnection = {
      id: `google_${stateData.userId}_${Date.now()}`,
      providerId: 'google',
      providerName: 'Google',
      userId: stateData.userId,
      tokens,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    console.log(`✅ Google OAuth completed for user ${stateData.userId} (PKCE)`);
    return connection;
  }

  // Check if user is authenticated
  isAuthenticated(userId: string): boolean {
    const tokens = this.userTokens.get(`google_${userId}`);
    return !!tokens;
  }

  // Get user tokens
  getTokens(userId: string): GoogleTokens | undefined {
    return this.userTokens.get(`google_${userId}`);
  }

  // Get user connections
  getUserConnections(userId: string): GoogleConnection[] {
    const tokens = this.userTokens.get(`google_${userId}`);
    if (!tokens) return [];

    return [{
      id: `google_${userId}_${Date.now()}`,
      providerId: 'google',
      providerName: 'Google',
      userId,
      tokens,
      createdAt: new Date(),
      updatedAt: new Date()
    }];
  }

  // Revoke connection
  revokeConnection(userId: string): boolean {
    const key = `google_${userId}`;
    const existed = this.userTokens.has(key);
    this.userTokens.delete(key);
    console.log(`🔐 Revoked Google connection for user ${userId}`);
    return existed;
  }

  // Get OAuth2 client for API calls
  getOAuth2Client(userId: string): any {
    const tokens = this.userTokens.get(`google_${userId}`);
    if (!tokens) {
      throw new Error('User not authenticated with Google');
    }
    
    this.oauth2Client.setCredentials(tokens);
    return this.oauth2Client;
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
    
    // Clean up PKCE states
    for (const [state, data] of this.pkceStates.entries()) {
      if (now - data.timestamp > 10 * 60 * 1000) { // 10 minutes
        this.pkceStates.delete(state);
      }
    }
  }
}
