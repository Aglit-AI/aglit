import * as crypto from 'crypto';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import { StorageManager } from '../core/storage-manager';
import { RemoteAccessService } from './remote-access-service';

export interface OAuthCredentials {
  clientId: string;
  clientSecret: string;
  authorizationUrl: string;
  tokenUrl: string;
  generatedAt: Date;
  lastUsed?: Date;
}

export interface AgentRemoteAccess {
  enabled: boolean;
  oauthCredentials?: OAuthCredentials;
  allowedUsers: Array<{
    email: string;
    description: string;
    addedAt: Date;
  }>;
}

export interface AgentOAuthConfig {
  agentId: string;
  remoteAccess: AgentRemoteAccess;
}

@injectable()
export class OAuthCredentialService {
  private credentials: Map<string, AgentOAuthConfig> = new Map();
  private baseUrl: string;

  constructor(
    @inject('StorageManager') private storageManager: StorageManager,
    @inject('RemoteAccessService') private remoteAccessService: RemoteAccessService
  ) {
    this.baseUrl = process.env.OAUTH_BASE_URL || 'https://localhost:8081';
    this.loadCredentials();
  }

  /**
   * Generate OAuth credentials for an agent (or return existing ones if they exist)
   */
  async generateCredentials(agentId: string): Promise<OAuthCredentials> {
    // Check if credentials already exist for this agent
    const existing = this.credentials.get(agentId);
    if (existing?.remoteAccess.oauthCredentials) {
      console.log(`🔄 [OAUTH-CREDS] Reusing existing credentials for agent ${agentId}`);
      return existing.remoteAccess.oauthCredentials;
    }

    // Generate new credentials only if none exist
    const randomId = crypto.randomBytes(4).toString('hex');
    const clientId = `agent-${agentId}-${randomId}`;
    const clientSecret = crypto.randomBytes(32).toString('hex');

    // Check if agent has remote access enabled with subdomain
    const remoteMapping = await this.remoteAccessService.getRemoteAccessMapping(agentId);
    let baseUrl = this.baseUrl;

    if (remoteMapping && remoteMapping.enabled && remoteMapping.subdomainHash) {
      // Use the proper hashed subdomain URL instead of trycloudflare proxy
      baseUrl = `https://${remoteMapping.subdomainHash}.aglit.ai/`;
      console.log(`🔗 [OAUTH-CREDS] Using hashed subdomain URL for agent ${agentId}: ${baseUrl}`);
    } else {
      console.log(`🔧 [OAUTH-CREDS] Using default base URL for agent ${agentId}: ${baseUrl}`);
    }

    const credentials: OAuthCredentials = {
      clientId,
      clientSecret,
      authorizationUrl: `${baseUrl}/oauth/authorize`,
      tokenUrl: `${baseUrl}/oauth/token`,
      generatedAt: new Date()
    };

    // Store credentials
    const config = existing || {
      agentId,
      remoteAccess: {
        enabled: false,
        allowedUsers: []
      }
    };

    config.remoteAccess.oauthCredentials = credentials;
    this.credentials.set(agentId, config);
    this.saveCredentials();

    console.log(`🔐 [OAUTH-CREDS] Generated credentials for agent ${agentId}`);
    return credentials;
  }

  /**
   * Enable remote access for an agent (generates credentials if not exist)
   */
  async enableRemoteAccess(agentId: string): Promise<OAuthCredentials> {
    let config = this.credentials.get(agentId);

    if (!config) {
      config = {
        agentId,
        remoteAccess: {
          enabled: true,
          allowedUsers: []
        }
      };
    }

    config.remoteAccess.enabled = true;

    // Use existing credentials or generate new ones if they don't exist
    if (!config.remoteAccess.oauthCredentials) {
      console.log(`🔐 [OAUTH-CREDS] No existing credentials found for agent ${agentId}, generating new ones`);
      config.remoteAccess.oauthCredentials = await this.generateCredentials(agentId);
    } else {
      console.log(`✅ [OAUTH-CREDS] Reusing existing credentials for agent ${agentId}`);
    }

    this.credentials.set(agentId, config);
    this.saveCredentials();

    console.log(`✅ [OAUTH-CREDS] Enabled remote access for agent ${agentId}`);
    return config.remoteAccess.oauthCredentials;
  }

  /**
   * Disable remote access for an agent
   */
  disableRemoteAccess(agentId: string): void {
    const config = this.credentials.get(agentId);
    if (config) {
      config.remoteAccess.enabled = false;
      this.credentials.set(agentId, config);
      this.saveCredentials();

      console.log(`🔒 [OAUTH-CREDS] Disabled remote access for agent ${agentId}`);
    }
  }

  /**
   * Regenerate OAuth credentials for an agent
   */
  async regenerateCredentials(agentId: string): Promise<OAuthCredentials> {
    const config = this.credentials.get(agentId);
    if (!config || !config.remoteAccess.enabled) {
      throw new Error(`Remote access not enabled for agent ${agentId}`);
    }

    // Generate new credentials
    const newCredentials = await this.generateCredentials(agentId);

    console.log(`🔄 [OAUTH-CREDS] Regenerated credentials for agent ${agentId}`);
    return newCredentials;
  }

  /**
   * Get OAuth credentials for an agent
   */
  getCredentials(agentId: string): OAuthCredentials | null {
    const config = this.credentials.get(agentId);
    return config?.remoteAccess.oauthCredentials || null;
  }

  /**
   * Validate OAuth client credentials
   */
  validateClientCredentials(agentId: string, clientId: string, clientSecret: string): boolean {
    const config = this.credentials.get(agentId);
    if (!config || !config.remoteAccess.enabled || !config.remoteAccess.oauthCredentials) {
      return false;
    }

    const creds = config.remoteAccess.oauthCredentials;
    return creds.clientId === clientId && creds.clientSecret === clientSecret;
  }

  /**
   * Get remote access configuration for an agent
   */
  async getRemoteAccessConfig(agentId: string): Promise<AgentRemoteAccess> {
    // Check the actual remote access service for enabled status
    const remoteMapping = await this.remoteAccessService.getRemoteAccessMapping(agentId);
    const enabled = remoteMapping?.enabled || false;

    const config = this.credentials.get(agentId);
    return {
      enabled: enabled, // Use the actual remote access status
      oauthCredentials: config?.remoteAccess.oauthCredentials,
      allowedUsers: config?.remoteAccess.allowedUsers || []
    };
  }

  /**
   * Add allowed user to an agent
   */
  addAllowedUser(agentId: string, email: string, description: string): void {
    let config = this.credentials.get(agentId);
    if (!config) {
      config = {
        agentId,
        remoteAccess: {
          enabled: false,
          allowedUsers: []
        }
      };
    }

    // Check if user already exists
    const existingIndex = config.remoteAccess.allowedUsers.findIndex(user => user.email === email);
    if (existingIndex >= 0) {
      // Update existing user
      config.remoteAccess.allowedUsers[existingIndex] = {
        email,
        description,
        addedAt: new Date()
      };
    } else {
      // Add new user
      config.remoteAccess.allowedUsers.push({
        email,
        description,
        addedAt: new Date()
      });
    }

    this.credentials.set(agentId, config);
    this.saveCredentials();

    console.log(`👤 [OAUTH-CREDS] Added allowed user ${email} to agent ${agentId}`);
  }

  /**
   * Remove allowed user from an agent
   */
  removeAllowedUser(agentId: string, email: string): void {
    const config = this.credentials.get(agentId);
    if (config) {
      config.remoteAccess.allowedUsers = config.remoteAccess.allowedUsers.filter(
        user => user.email !== email
      );
      this.credentials.set(agentId, config);
      this.saveCredentials();

      console.log(`🗑️ [OAUTH-CREDS] Removed allowed user ${email} from agent ${agentId}`);
    }
  }

  /**
   * Check if user is allowed to access an agent
   */
  isUserAllowed(agentId: string, email: string): boolean {
    const config = this.credentials.get(agentId);
    if (!config || !config.remoteAccess.enabled) {
      return false;
    }

    return config.remoteAccess.allowedUsers.some(user => user.email === email);
  }

  /**
   * Update last used timestamp for credentials
   */
  updateLastUsed(agentId: string): void {
    const config = this.credentials.get(agentId);
    if (config?.remoteAccess.oauthCredentials) {
      config.remoteAccess.oauthCredentials.lastUsed = new Date();
      this.credentials.set(agentId, config);
      this.saveCredentials();
    }
  }

  /**
   * Get all agents with remote access configuration
   */
  getAllAgentsConfig(): Array<AgentOAuthConfig> {
    return Array.from(this.credentials.values());
  }

  /**
   * Load credentials from storage
   */
  private loadCredentials(): void {
    try {
      const authDir = path.join(this.storageManager.userDataPath, 'auth');
      const credentialsPath = require('path').join(authDir, 'oauth-credentials.json');
      const fs = require('fs');

      if (fs.existsSync(credentialsPath)) {
        const data = fs.readFileSync(credentialsPath, 'utf8');
        const saved = JSON.parse(data);

        // Convert dates back from strings
        for (const [agentId, config] of Object.entries(saved)) {
          const agentConfig = config as AgentOAuthConfig;
          if (agentConfig.remoteAccess.oauthCredentials) {
            agentConfig.remoteAccess.oauthCredentials.generatedAt = new Date(agentConfig.remoteAccess.oauthCredentials.generatedAt);
            if (agentConfig.remoteAccess.oauthCredentials.lastUsed) {
              agentConfig.remoteAccess.oauthCredentials.lastUsed = new Date(agentConfig.remoteAccess.oauthCredentials.lastUsed);
            }
          }
          agentConfig.remoteAccess.allowedUsers.forEach(user => {
            user.addedAt = new Date(user.addedAt);
          });

          this.credentials.set(agentId, agentConfig);
        }

        console.log(`✅ [OAUTH-CREDS] Loaded ${this.credentials.size} agent OAuth configurations`);
      }
    } catch (error) {
      console.error('❌ [OAUTH-CREDS] Failed to load credentials:', error);
    }
  }

  /**
   * Save credentials to storage
   */
  private saveCredentials(): void {
    try {
      const authDir = path.join(this.storageManager.userDataPath, 'auth');
      const credentialsPath = require('path').join(authDir, 'oauth-credentials.json');
      const fs = require('fs');

      // Ensure auth directory exists
      if (!fs.existsSync(authDir)) {
        fs.mkdirSync(authDir, { recursive: true });
      }

      const data = Object.fromEntries(this.credentials.entries());
      fs.writeFileSync(credentialsPath, JSON.stringify(data, null, 2));
    } catch (error) {
      console.error('❌ [OAUTH-CREDS] Failed to save credentials:', error);
    }
  }

  /**
   * Auto-generate OAuth credentials for all agents during app installation
   */
  async autoGenerateCredentialsForAllAgents(agentIds: string[]): Promise<Record<string, OAuthCredentials>> {
    const generatedCredentials: Record<string, OAuthCredentials> = {};

    for (const agentId of agentIds) {
      // Check if credentials already exist
      const existing = this.credentials.get(agentId);
      if (existing?.remoteAccess.oauthCredentials) {
        console.log(`🔄 [OAUTH-CREDS] Agent ${agentId} already has credentials, skipping`);
        generatedCredentials[agentId] = existing.remoteAccess.oauthCredentials;
        continue;
      }

      // Generate new credentials for this agent
      const credentials = await this.generateCredentials(agentId);
      generatedCredentials[agentId] = credentials;
    }

    console.log(`🚀 [OAUTH-CREDS] Auto-generated OAuth credentials for ${Object.keys(generatedCredentials).length} agents`);
    return generatedCredentials;
  }

  /**
   * Initialize default agents with OAuth credentials
   */
  async initializeDefaultAgents(): Promise<Record<string, OAuthCredentials>> {
    const defaultAgentIds = [
      'executive-assistant-default',
      'browser-explorer',
      'web-development-agent',
      'agent-builder'
    ];

    return await this.autoGenerateCredentialsForAllAgents(defaultAgentIds);
  }

  /**
   * Refresh OAuth URLs for an agent when remote access is enabled/updated
   */
  async refreshAgentOAuthUrls(agentId: string): Promise<void> {
    const config = this.credentials.get(agentId);
    if (config?.remoteAccess.oauthCredentials) {
      // Check if agent has remote access enabled with subdomain
      const remoteMapping = await this.remoteAccessService.getRemoteAccessMapping(agentId);
      let effectiveBaseUrl = this.baseUrl;

      if (remoteMapping && remoteMapping.enabled && remoteMapping.subdomainHash) {
        // Use the proper hashed subdomain URL instead of the default base URL
        effectiveBaseUrl = `https://${remoteMapping.subdomainHash}.aglit.ai/`;
        console.log(`🔗 [OAUTH-CREDS] Refreshing URLs for agent ${agentId} with subdomain: ${effectiveBaseUrl}`);
      } else {
        console.log(`🔧 [OAUTH-CREDS] Refreshing URLs for agent ${agentId} with default base: ${effectiveBaseUrl}`);
      }

      config.remoteAccess.oauthCredentials.authorizationUrl = `${effectiveBaseUrl}/oauth/authorize`;
      config.remoteAccess.oauthCredentials.tokenUrl = `${effectiveBaseUrl}/oauth/token`;

      this.credentials.set(agentId, config);
      this.saveCredentials();

      console.log(`✅ [OAUTH-CREDS] Refreshed OAuth URLs for agent ${agentId}`);
    }
  }

  /**
   * Set base URL for OAuth endpoints (for testing or domain changes)
   */
  async setBaseUrl(baseUrl: string): Promise<void> {
    this.baseUrl = baseUrl;

    // Update all existing credentials with new URLs
    for (const [agentId, config] of this.credentials.entries()) {
      if (config.remoteAccess.oauthCredentials) {
        // Check if agent has remote access enabled with subdomain
        const remoteMapping = await this.remoteAccessService.getRemoteAccessMapping(agentId);
        let effectiveBaseUrl = baseUrl;

        if (remoteMapping && remoteMapping.enabled && remoteMapping.subdomainHash) {
          // Use the proper hashed subdomain URL instead of the provided base URL
          effectiveBaseUrl = `https://${remoteMapping.subdomainHash}.aglit.ai/`;
          console.log(`🔗 [OAUTH-CREDS] Using hashed subdomain URL for agent ${agentId}: ${effectiveBaseUrl}`);
        }

        config.remoteAccess.oauthCredentials.authorizationUrl = `${effectiveBaseUrl}/oauth/authorize`;
        config.remoteAccess.oauthCredentials.tokenUrl = `${effectiveBaseUrl}/oauth/token`;
      }
    }

    this.saveCredentials();
    console.log(`🔧 [OAUTH-CREDS] Updated base URL to ${baseUrl}`);
  }
}
