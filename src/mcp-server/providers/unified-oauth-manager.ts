import { GoogleOAuthManager } from './google/oauth-manager.js';
import { MicrosoftOAuthManager } from './microsoft/oauth-manager.js';

export interface OAuthProvider {
  id: string;
  name: string;
  getAuthUrl(userId: string): string;
  handleCallback(state: string, code: string): Promise<any>;
  getUserConnections(userId: string): any[];
  revokeConnection(userId: string): boolean;
  isAuthenticated(userId: string): boolean;
  getTokens(userId: string): any;
  getOAuth2Client(userId: string): any;
}

export class UnifiedOAuthManager {
  private providers: Map<string, OAuthProvider> = new Map();

  constructor() {
    // Initialize providers if credentials are available
    this.initializeProviders();
  }

  private initializeProviders(): void {
    // Initialize Google provider
    if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
      const googleOAuth = new GoogleOAuthManager(
        process.env.GOOGLE_CLIENT_ID,
        process.env.GOOGLE_CLIENT_SECRET,
        process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8080/auth/google/callback'
      );
      this.providers.set('google', googleOAuth);
      console.log('✅ Google OAuth provider initialized');
    }

    // Initialize Microsoft provider
    if (process.env.MICROSOFT_CLIENT_ID) {
      const microsoftOAuth = new MicrosoftOAuthManager(
        process.env.MICROSOFT_CLIENT_ID,
        process.env.MICROSOFT_TENANT_ID || 'common'
      );
      this.providers.set('microsoft', microsoftOAuth);
      console.log('✅ Microsoft OAuth provider initialized');
    }
  }

  // Get OAuth URL for a specific provider
  generateAuthUrl(providerId: string, userId: string): string {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }
    return provider.getAuthUrl(userId);
  }

  // Handle OAuth callback for a specific provider
  async handleCallback(providerId: string, state: string, code: string): Promise<any> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }
    return await provider.handleCallback(state, code);
  }

  // Get user connections for a specific provider
  getUserConnections(userId: string): any[] {
    const allConnections: any[] = [];
    
    for (const provider of this.providers.values()) {
      const connections = provider.getUserConnections(userId);
      allConnections.push(...connections);
    }
    
    return allConnections;
  }

  // Revoke connection for a specific provider
  revokeConnection(userId: string, providerId: string): boolean {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }
    return provider.revokeConnection(userId);
  }

  // Check if user is authenticated with a specific provider
  isAuthenticated(providerId: string, userId: string): boolean {
    const provider = this.providers.get(providerId);
    if (!provider) {
      return false;
    }
    return provider.isAuthenticated(userId);
  }

  // Get all available providers
  getAllProviders(): Array<{ id: string; name: string; scopes: string[] }> {
    const providers: Array<{ id: string; name: string; scopes: string[] }> = [];
    
    if (this.providers.has('google')) {
      providers.push({
        id: 'google',
        name: 'Google',
        scopes: [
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
        ]
      });
    }
    
    if (this.providers.has('microsoft')) {
      providers.push({
        id: 'microsoft',
        name: 'Microsoft',
        scopes: [
          'https://graph.microsoft.com/User.Read',
          'https://graph.microsoft.com/Mail.Read',
          'https://graph.microsoft.com/Mail.Send',
          'https://graph.microsoft.com/Mail.ReadWrite',
          'https://graph.microsoft.com/Calendars.Read',
          'https://graph.microsoft.com/Calendars.ReadWrite',
          'https://graph.microsoft.com/Files.Read',
          'https://graph.microsoft.com/Files.ReadWrite',
          'offline_access'
        ]
      });
    }
    
    return providers;
  }

  // Get a specific provider instance
  getProvider(providerId: string): OAuthProvider | undefined {
    return this.providers.get(providerId);
  }

  // Clean up expired states for all providers
  cleanupExpiredStates(): void {
    for (const provider of this.providers.values()) {
      if ('cleanupExpiredStates' in provider) {
        (provider as any).cleanupExpiredStates();
      }
    }
  }

  // Get user connection for a specific provider
  getUserConnection(userId: string, providerId: string): any | undefined {
    const provider = this.providers.get(providerId);
    if (!provider) return undefined;
    
    const connections = provider.getUserConnections(userId);
    return connections.length > 0 ? connections[0] : undefined;
  }

  // Ensure valid token for a specific provider
  async ensureValidToken(userId: string, providerId: string): Promise<any> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }
    
    // For now, just check if authenticated
    if (!provider.isAuthenticated(userId)) {
      throw new Error(`User ${userId} not authenticated with ${providerId}`);
    }
    
    return provider.getTokens(userId);
  }
}
