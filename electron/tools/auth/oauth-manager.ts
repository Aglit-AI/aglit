import { AuthProvider, AuthState, UserConnection, TokenData } from '../types/auth.js';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import { injectable } from 'tsyringe';

@injectable()
export class OAuthManager extends EventEmitter {
  private authStates: Map<string, AuthState> = new Map();
  private userConnections: Map<string, UserConnection[]> = new Map();
  private providers: Map<string, AuthProvider> = new Map();
  private dataDir: string;

  constructor() {
    super();
    
    // Setup data directory for persistent storage
    const userHome = process.env.HOME || process.env.USERPROFILE || '.';
    this.dataDir = path.join(userHome, '.enterprise-desktop', 'auth');
    
    // Ensure data directory exists
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    
    // Load existing connections
    this.loadConnections();
    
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
      
      // Persist to disk
      this.saveConnections();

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
        this.authStates.delete(state);
      }
    }
  }

  // Helper methods for the server
  async getAuthUrl(provider: string, userId: string): Promise<string> {
    return this.generateAuthUrl(provider, userId);
  }

  async handleCallbackForProvider(provider: string, code: string, state: string): Promise<UserConnection> {
    return this.handleCallback(state, code);
  }

  // Persistence methods
  private getCredentialsFilePath(): string {
    return path.join(this.dataDir, 'credentials.json');
  }

  private loadConnections(): void {
    try {
      const filePath = this.getCredentialsFilePath();
      
      if (fs.existsSync(filePath)) {
        const data = fs.readFileSync(filePath, 'utf8');
        const allConnections: { [userId: string]: UserConnection[] } = JSON.parse(data);
        
        // Convert date strings back to Date objects and load into memory
        for (const [userId, connections] of Object.entries(allConnections)) {
          connections.forEach(conn => {
            conn.createdAt = new Date(conn.createdAt);
            conn.updatedAt = new Date(conn.updatedAt);
          });
          
          this.userConnections.set(userId, connections);
        }
        
        const totalConnections = Object.values(allConnections).reduce((sum, conns) => sum + conns.length, 0);
        console.log(`Loaded ${totalConnections} OAuth connections from credentials.json`);
      }
    } catch (error) {
      console.error('Failed to load OAuth connections:', error);
    }
  }

  private saveConnections(): void {
    try {
      const filePath = this.getCredentialsFilePath();
      
      // Convert Map to plain object for JSON serialization
      const allConnections: { [userId: string]: UserConnection[] } = {};
      for (const [userId, connections] of this.userConnections.entries()) {
        allConnections[userId] = connections;
      }
      
      fs.writeFileSync(filePath, JSON.stringify(allConnections, null, 2));
      console.log('OAuth connections saved to credentials.json');
    } catch (error) {
      console.error('Failed to save OAuth connections:', error);
    }
  }
}
