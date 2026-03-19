import { AuthProvider, AuthState, UserConnection } from '@aglit-ai/types';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../../core/file-storage-manager';

@singleton()
export class OAuthManager extends EventEmitter {
  private authStates: Map<string, AuthState> = new Map();
  private authStateAliases: Map<string, string> = new Map();
  private userConnections: Map<string, UserConnection[]> = new Map();
  private providers: Map<string, AuthProvider> = new Map();
  private readonly DATABASE_KEY = 'auth';
  private readonly CREDENTIALS_KEY = 'credentials';

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    super();

    // Load existing connections
    void this.loadConnections();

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
      expiresAt: new Date(Date.now() + 10 * 60 * 1000), // 10 minutes
    };

    this.authStates.set(state, authState);
    const authUrl = provider.getAuthUrl(state);
    const returnedState = this.extractStateFromAuthUrl(authUrl);
    if (returnedState && returnedState !== state) {
      this.authStateAliases.set(returnedState, state);
    }
    return authUrl;
  }

  async handleCallback(state: string, code: string, error?: string): Promise<UserConnection> {
    if (error) {
      throw new Error(`OAuth error: ${error}`);
    }

    const internalState = this.resolveInternalState(state);
    const authState = this.authStates.get(internalState);
    if (!authState) {
      throw new Error('Invalid or expired auth state');
    }

    if (authState.expiresAt < new Date()) {
      this.clearAuthState(internalState);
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
        updatedAt: new Date(),
      };

      // Store the connection
      const userConnections = this.userConnections.get(connection.userId) || [];
      // Remove existing connection for this provider
      const filteredConnections = userConnections.filter(
        c => c.providerId !== authState.providerId
      );
      filteredConnections.push(connection);
      this.userConnections.set(connection.userId, filteredConnections);

      // Persist to disk
      this.saveConnections();

      // Clean up auth state
      this.clearAuthState(internalState);

      this.emit('connection:created', connection);
      console.log(
        `Created connection for user ${connection.userId} with provider ${provider.name}`
      );

      return connection;
    } catch (error) {
      this.clearAuthState(internalState);
      throw new Error(`Failed to exchange code for token: ${error}`);
    }
  }

  getConnection(userId: string, providerId: string): UserConnection | undefined {
    const userConnections = this.userConnections.get(userId);
    if (!userConnections) return undefined;

    return userConnections.find(c => c.providerId === providerId);
  }

  getConnections(userId: string): UserConnection[] {
    return this.userConnections.get(userId) || [];
  }

  async revokeConnection(userId: string, providerId: string): Promise<boolean> {
    const userConnections = this.userConnections.get(userId);
    if (!userConnections) return false;

    const connection = userConnections.find(c => c.providerId === providerId);
    if (!connection) return false;

    try {
      const provider = this.providers.get(providerId);
      if (provider && provider.revokeToken && connection.tokens.refreshToken) {
        await provider.revokeToken(connection.tokens.refreshToken);
      }

      // Remove the connection
      const filteredConnections = userConnections.filter(c => c.providerId !== providerId);
      this.userConnections.set(userId, filteredConnections);

      // Persist to disk
      this.saveConnections();

      this.emit('connection:revoked', connection);
      console.log(`Revoked connection for user ${userId} with provider ${providerId}`);

      return true;
    } catch (error) {
      console.error(`Failed to revoke connection: ${error}`);
      return false;
    }
  }

  private cleanupExpiredStates(): void {
    const now = new Date();
    for (const [state, authState] of this.authStates) {
      if (authState.expiresAt < now) {
        this.clearAuthState(state);
      }
    }
  }

  private resolveInternalState(state: string): string {
    return this.authStateAliases.get(state) ?? state;
  }

  private clearAuthState(internalState: string): void {
    this.authStates.delete(internalState);
    for (const [externalState, mappedState] of this.authStateAliases.entries()) {
      if (mappedState === internalState) {
        this.authStateAliases.delete(externalState);
      }
    }
  }

  private extractStateFromAuthUrl(authUrl: string): string | undefined {
    try {
      const parsed = new URL(authUrl);
      const value = parsed.searchParams.get('state');
      if (!value) {
        return undefined;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    } catch {
      return undefined;
    }
  }

  // Helper methods for the server
  async getAuthUrl(provider: string, userId: string): Promise<string> {
    return this.generateAuthUrl(provider, userId);
  }

  async handleCallbackForProvider(code: string, state: string): Promise<UserConnection> {
    return this.handleCallback(state, code);
  }

  // Persistence methods
  private async loadConnections(): Promise<void> {
    try {
      const allConnections = await this.storageManager.get<{ [userId: string]: UserConnection[] }>(
        this.DATABASE_KEY,
        this.CREDENTIALS_KEY
      );

      if (allConnections) {
        // Convert date strings back to Date objects and load into memory
        for (const [userId, connections] of Object.entries(allConnections)) {
          connections.forEach(conn => {
            conn.createdAt = new Date(conn.createdAt);
            conn.updatedAt = new Date(conn.updatedAt);
          });

          this.userConnections.set(userId, connections);
        }

        const totalConnections = Object.values(allConnections).reduce(
          (sum, conns) => sum + conns.length,
          0
        );
        console.log(`Loaded ${totalConnections} OAuth connections from storage`);
      }
    } catch (error) {
      console.error('Failed to load OAuth connections:', error);
    }
  }

  private async saveConnections(): Promise<void> {
    try {
      // Convert Map to plain object for JSON serialization
      const allConnections: { [userId: string]: UserConnection[] } = {};
      for (const [userId, connections] of this.userConnections.entries()) {
        allConnections[userId] = connections;
      }

      await this.storageManager.put(this.DATABASE_KEY, this.CREDENTIALS_KEY, allConnections);
      console.log('OAuth connections saved to storage');
    } catch (error) {
      console.error('Failed to save OAuth connections:', error);
    }
  }
}
