import { AuthProvider, AuthState, UserConnection, TokenData } from '../types/auth.js';
import crypto from 'crypto';
import { EventEmitter } from 'events';

export class OAuthManager extends EventEmitter {
  private authStates: Map<string, AuthState> = new Map();
  private userConnections: Map<string, UserConnection[]> = new Map();
  private providers: Map<string, AuthProvider> = new Map();

  constructor() {
    super();
    // Clean up expired auth states every 5 minutes
    setInterval(() => this.cleanupExpiredStates(), 5 * 60 * 1000);
  }

  registerProvider(provider: AuthProvider): void {
    this.providers.set(provider.id, provider);
    console.log(`Registered OAuth provider: ${provider.name}`);
  }

  getProvider(providerId: string): AuthProvider | undefined {
    return this.providers.get(providerId);
  }

  getAllProviders(): AuthProvider[] {
    return Array.from(this.providers.values());
  }

  generateAuthUrl(providerId: string, userId?: string, redirectUrl?: string): string {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }

    const state = crypto.randomUUID();
    const authState: AuthState = {
      state,
      providerId,
      userId,
      redirectUrl,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000) // 10 minutes
    };

    this.authStates.set(state, authState);
    return provider.getAuthUrl(state);
  }

  async handleCallback(state: string, code: string, error?: string): Promise<UserConnection> {
    if (error) {
      throw new Error(`OAuth error: ${error}`);
    }

    const authState = this.authStates.get(state);
    if (!authState) {
      throw new Error('Invalid or expired auth state');
    }

    if (authState.expiresAt < new Date()) {
      this.authStates.delete(state);
      throw new Error('Auth state expired');
    }

    const provider = this.providers.get(authState.providerId);
    if (!provider) {
      throw new Error(`Provider ${authState.providerId} not found`);
    }

    try {
      const tokens = await provider.exchangeCodeForToken(code);
      
      const connection: UserConnection = {
        id: crypto.randomUUID(),
        userId: authState.userId || 'anonymous',
        providerId: authState.providerId,
        providerName: provider.name,
        tokens,
        metadata: {},
        createdAt: new Date(),
        updatedAt: new Date()
      };

      // Store the connection
      const userConnections = this.userConnections.get(connection.userId) || [];
      // Remove existing connection for this provider
      const filteredConnections = userConnections.filter(c => c.providerId !== authState.providerId);
      filteredConnections.push(connection);
      this.userConnections.set(connection.userId, filteredConnections);

      // Clean up auth state
      this.authStates.delete(state);

      this.emit('connection:created', connection);
      console.log(`Created connection for user ${connection.userId} with provider ${provider.name}`);
      
      return connection;
    } catch (error) {
      this.authStates.delete(state);
      throw new Error(`Failed to exchange code for token: ${error}`);
    }
  }

  getUserConnections(userId: string): UserConnection[] {
    return this.userConnections.get(userId) || [];
  }

  getUserConnection(userId: string, providerId: string): UserConnection | undefined {
    const connections = this.getUserConnections(userId);
    return connections.find(c => c.providerId === providerId);
  }

  async refreshConnection(userId: string, providerId: string): Promise<UserConnection> {
    const connection = this.getUserConnection(userId, providerId);
    if (!connection) {
      throw new Error('Connection not found');
    }

    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }

    if (!connection.tokens.refresh_token) {
      throw new Error('No refresh token available');
    }

    try {
      const newTokens = await provider.refreshToken(connection.tokens.refresh_token);
      connection.tokens = newTokens;
      connection.updatedAt = new Date();
      
      this.emit('connection:refreshed', connection);
      console.log(`Refreshed tokens for user ${userId} with provider ${provider.name}`);
      
      return connection;
    } catch (error) {
      throw new Error(`Failed to refresh token: ${error}`);
    }
  }

  revokeConnection(userId: string, providerId: string): boolean {
    const connections = this.userConnections.get(userId);
    if (!connections) return false;

    const filteredConnections = connections.filter(c => c.providerId !== providerId);
    if (filteredConnections.length === connections.length) return false;

    this.userConnections.set(userId, filteredConnections);
    this.emit('connection:revoked', { userId, providerId });
    console.log(`Revoked connection for user ${userId} with provider ${providerId}`);
    
    return true;
  }

  private cleanupExpiredStates(): void {
    const now = new Date();
    for (const [state, authState] of this.authStates.entries()) {
      if (authState.expiresAt < now) {
        this.authStates.delete(state);
      }
    }
  }

  // Helper method to check if a token is expired
  isTokenExpired(tokens: TokenData): boolean {
    if (!tokens.expires_at && !tokens.expires_in) return false;
    
    const expiresAt = tokens.expires_at || (Date.now() / 1000 + (tokens.expires_in || 0));
    return expiresAt < Date.now() / 1000 + 60; // Consider expired 1 minute early
  }

  // Auto-refresh tokens if they're about to expire
  async ensureValidToken(userId: string, providerId: string): Promise<TokenData> {
    const connection = this.getUserConnection(userId, providerId);
    if (!connection) {
      throw new Error('Connection not found');
    }

    if (this.isTokenExpired(connection.tokens) && connection.tokens.refresh_token) {
      await this.refreshConnection(userId, providerId);
      return connection.tokens;
    }

    return connection.tokens;
  }
}