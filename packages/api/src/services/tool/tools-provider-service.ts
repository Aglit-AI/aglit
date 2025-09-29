import { inject, injectable } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { OAuthCredentialService } from '../remote/oauth-credential-service';

export interface MCPServerConfig {
  id: string;
  name: string;
  url: string;
  description?: string;
  version?: string;
  requiresAuth: boolean;
  authType?: 'oauth' | 'api_key' | 'basic' | 'none';
  authConfig?: {
    clientId?: string;
    clientSecret?: string;
    authUrl?: string;
    tokenUrl?: string;
    scopes?: string[];
  };
  status: 'connected' | 'disconnected' | 'error' | 'authenticating';
  lastConnected?: Date;
  errorMessage?: string;
  capabilities?: string[];
  tools?: MCPTool[];
}

export interface MCPTool {
  id: string;
  name: string;
  description: string;
  shortDescription: string;
  categories: string[];
  providerId: string;
  inputSchema?: any;
  outputSchema?: any;
  requiresAuth?: boolean;
}

export interface MCPProviderStatus {
  total: number;
  connected: number;
  disconnected: number;
  errors: number;
  authenticating: number;
}

@injectable()
export class ToolsProviderService {
  private providers: Map<string, MCPServerConfig> = new Map();
  private storageKey = 'mcp-providers';

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager,
    @inject('OAuthCredentialService') private oauthService: OAuthCredentialService
  ) {
    this.loadProviders();
  }

  /**
   * Load providers from storage
   */
  private async loadProviders(): Promise<void> {
    try {
      const data = await this.storageManager.get(this.storageKey, 'providers');
      if (data && Array.isArray(data)) {
        for (const provider of data) {
          this.providers.set(provider.id, {
            ...provider,
            lastConnected: provider.lastConnected ? new Date(provider.lastConnected) : undefined
          });
        }
        console.log(`📦 [ToolsProviderService] Loaded ${this.providers.size} MCP providers`);
      }
    } catch (error) {
      console.warn('⚠️ [ToolsProviderService] Failed to load providers:', error);
    }
  }

  /**
   * Save providers to storage
   */
  private async saveProviders(): Promise<void> {
    try {
      const providers = Array.from(this.providers.values()).map(provider => ({
        ...provider,
        lastConnected: provider.lastConnected?.toISOString()
      }));

      await this.storageManager.put(this.storageKey, 'providers', providers);
      console.log(`💾 [ToolsProviderService] Saved ${providers.length} MCP providers`);
    } catch (error) {
      console.error('❌ [ToolsProviderService] Failed to save providers:', error);
      throw error;
    }
  }

  /**
   * List all registered MCP providers
   */
  async listProviders(): Promise<MCPServerConfig[]> {
    return Array.from(this.providers.values());
  }

  /**
   * Get a specific provider by ID
   */
  async getProvider(providerId: string): Promise<MCPServerConfig | null> {
    return this.providers.get(providerId) || null;
  }

  /**
   * Add a new MCP server provider with automatic auth detection
   */
  async addProvider(config: Pick<MCPServerConfig, 'name' | 'url' | 'description'>): Promise<MCPServerConfig> {
    // Generate ID from URL
    const id = this.generateProviderIdFromUrl(config.url);

    // Check if provider already exists
    if (this.providers.has(id)) {
      throw new Error(`Provider with URL ${config.url} already exists`);
    }

    // Create initial provider config with minimal auth info
    const newProvider: MCPServerConfig = {
      ...config,
      id,
      status: 'disconnected',
      requiresAuth: false, // Will be determined automatically
      authType: 'none'
    };

    this.providers.set(id, newProvider);
    await this.saveProviders();

    console.log(`➕ [ToolsProviderService] Added MCP provider: ${config.name} (${id})`);

    // Attempt to connect and list tools immediately (seamless flow)
    try {
      await this.connectAndDiscoverTools(id);
    } catch (error) {
      console.warn(`⚠️ [ToolsProviderService] Failed to connect to provider ${id}:`, error);
      // If connection fails, check if it's due to auth requirements
      if (this.isAuthError(error)) {
        await this.handleAuthRequirement(id, error);
      } else {
        // Update status to error for non-auth failures
        newProvider.status = 'error';
        newProvider.errorMessage = error instanceof Error ? error.message : 'Connection failed';
        await this.saveProviders();
      }
    }

    return this.providers.get(id) || newProvider;
  }

  /**
   * Remove an MCP provider
   */
  async removeProvider(providerId: string): Promise<void> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }

    // Disconnect if connected
    if (provider.status === 'connected') {
      try {
        await this.disconnectProvider(providerId);
      } catch (error) {
        console.warn(`⚠️ [ToolsProviderService] Failed to disconnect provider ${providerId}:`, error);
      }
    }

    // Remove OAuth credentials
    try {
      await this.removeProviderCredentials(providerId);
    } catch (error) {
      console.warn(`⚠️ [ToolsProviderService] Failed to remove credentials for ${providerId}:`, error);
    }

    this.providers.delete(providerId);
    await this.saveProviders();

    console.log(`🗑️ [ToolsProviderService] Removed MCP provider: ${providerId}`);
  }

  /**
   * Initialize OAuth flow for a provider
   */
  async initiateOAuth(providerId: string): Promise<{ authUrl: string; state: string }> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }

    if (!provider.requiresAuth || provider.authType !== 'oauth') {
      throw new Error(`Provider ${providerId} does not require OAuth authentication`);
    }

    if (!provider.authConfig?.authUrl || !provider.authConfig?.clientId) {
      throw new Error(`Provider ${providerId} is missing OAuth configuration`);
    }

    // Update status
    provider.status = 'authenticating';
    await this.saveProviders();

    // Generate state parameter for CSRF protection
    const state = this.generateStateParameter();

    // Store state temporarily (in production, use secure session storage)
    await this.storageManager.put(`3p-oauth/${providerId}`, 'state', {
      state,
      providerId,
      expiresAt: Date.now() + 10 * 60 * 1000 // 10 minutes
    });

    // Build OAuth URL
    const authUrl = new URL(provider.authConfig.authUrl);
    authUrl.searchParams.set('client_id', provider.authConfig.clientId);
    authUrl.searchParams.set('redirect_uri', this.getRedirectUri());
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('state', state);

    if (provider.authConfig.scopes?.length) {
      authUrl.searchParams.set('scope', provider.authConfig.scopes.join(' '));
    }

    console.log(`🔐 [ToolsProviderService] Initiated OAuth for ${providerId}`);

    return {
      authUrl: authUrl.toString(),
      state
    };
  }

  /**
   * Complete OAuth flow with authorization code
   */
  async completeOAuth(code: string, state: string): Promise<{ providerId: string; success: boolean }> {
    // Verify state parameter
    const stateData = await this.verifyState(state);
    if (!stateData) {
      throw new Error('Invalid or expired OAuth state');
    }

    const { providerId } = stateData;
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }

    if (!provider.authConfig?.tokenUrl || !provider.authConfig?.clientId || !provider.authConfig?.clientSecret) {
      throw new Error(`Provider ${providerId} is missing OAuth token configuration`);
    }

    try {
      // Exchange authorization code for access token
      const tokenResponse = await fetch(provider.authConfig.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json'
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: this.getRedirectUri(),
          client_id: provider.authConfig.clientId,
          client_secret: provider.authConfig.clientSecret
        })
      });

      if (!tokenResponse.ok) {
        throw new Error(`Token exchange failed: ${tokenResponse.statusText}`);
      }

      const tokenData = await tokenResponse.json();

      if (!tokenData.access_token) {
        throw new Error('No access token received');
      }

      // Store credentials securely
      await this.storeProviderCredentials(providerId, tokenData);

      // Update provider status
      provider.status = 'connected';
      provider.lastConnected = new Date();
      provider.errorMessage = undefined;
      await this.saveProviders();

      // Initialize MCP connection
      await this.initializeProvider(providerId);

      console.log(`✅ [ToolsProviderService] OAuth completed for ${providerId}`);

      return { providerId, success: true };
    } catch (error) {
      // Update provider status on error
      provider.status = 'error';
      provider.errorMessage = error instanceof Error ? error.message : 'OAuth completion failed';
      await this.saveProviders();

      console.error(`❌ [ToolsProviderService] OAuth completion failed for ${providerId}:`, error);
      throw error;
    } finally {
      // Clean up state
      await this.cleanupState(state);
    }
  }

  /**
   * Get provider status summary
   */
  async getProviderStatus(): Promise<MCPProviderStatus> {
    const providers = Array.from(this.providers.values());

    return {
      total: providers.length,
      connected: providers.filter(p => p.status === 'connected').length,
      disconnected: providers.filter(p => p.status === 'disconnected').length,
      errors: providers.filter(p => p.status === 'error').length,
      authenticating: providers.filter(p => p.status === 'authenticating').length
    };
  }

  /**
   * Test connection to an MCP provider
   */
  async testConnection(providerId: string): Promise<{ success: boolean; error?: string; capabilities?: string[] }> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }

    try {
      // Implement MCP discovery protocol
      const capabilities = await this.discoverMCPCapabilities(provider);

      // Update provider with discovered capabilities
      provider.capabilities = capabilities;
      provider.status = 'connected';
      provider.lastConnected = new Date();
      provider.errorMessage = undefined;
      await this.saveProviders();

      return { success: true, capabilities };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Connection test failed';

      // Update provider status
      provider.status = 'error';
      provider.errorMessage = errorMessage;
      await this.saveProviders();

      return { success: false, error: errorMessage };
    }
  }

  /**
   * Get tools from all connected MCP providers
   */
  async getAllProviderTools(): Promise<MCPTool[]> {
    const allTools: MCPTool[] = [];

    for (const provider of this.providers.values()) {
      if (provider.status === 'connected' && provider.tools) {
        allTools.push(...provider.tools);
      }
    }

    return allTools;
  }

  // Private helper methods

  private generateProviderIdFromUrl(url: string): string {
    try {
      const urlObj = new URL(url);
      // Use hostname + path as ID, replace special characters
      return `${urlObj.hostname}${urlObj.pathname}`.replace(/[^a-zA-Z0-9-_]/g, '-');
    } catch {
      // Fallback for invalid URLs
      return url.replace(/[^a-zA-Z0-9-_]/g, '-');
    }
  }

  private getProviderDisplayName(url: string): string {
    const urlLower = url.toLowerCase();
    if (urlLower.includes('notion')) return 'Notion';
    if (urlLower.includes('github')) return 'GitHub';
    if (urlLower.includes('google')) return 'Google';
    if (urlLower.includes('microsoft') || urlLower.includes('azure')) return 'Microsoft';
    if (urlLower.includes('slack')) return 'Slack';

    try {
      const urlObj = new URL(url);
      return urlObj.hostname;
    } catch {
      return 'MCP Server';
    }
  }

  private generateStateParameter(): string {
    return require('crypto').randomBytes(32).toString('hex');
  }

  private getRedirectUri(): string {
    // Return the OAuth callback URL for this application
    return `${process.env.OAUTH_BASE_URL || 'http://localhost:49117'}/tool-providers/oauth/callback`;
  }

  private async verifyState(state: string): Promise<{ providerId: string } | null> {
    try {
      // Find the provider by matching the state in all oauth storage entries
      const providers = Array.from(this.providers.keys());
      for (const providerId of providers) {
        const stateData = await this.storageManager.get(`3p-oauth/${providerId}`, 'state') as any;
        if (stateData && stateData.state === state && stateData.expiresAt > Date.now()) {
          return { providerId: stateData.providerId };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  private async cleanupState(state: string): Promise<void> {
    try {
      // Find and clean up the state for the matching provider
      const providers = Array.from(this.providers.keys());
      for (const providerId of providers) {
        const stateData = await this.storageManager.get(`3p-oauth/${providerId}`, 'state') as any;
        if (stateData && stateData.state === state) {
          await this.storageManager.delete(`3p-oauth/${providerId}`, 'state');
          break;
        }
      }
    } catch (error) {
      console.warn('⚠️ [ToolsProviderService] Failed to cleanup OAuth state:', error);
    }
  }

  private async storeProviderCredentials(providerId: string, tokenData: any): Promise<void> {
    // Store credentials in the 3p-oauth folder as individual files
    await this.storageManager.put(`3p-oauth/${providerId}`, 'credentials', {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      tokenType: tokenData.token_type || 'Bearer',
      expiresIn: tokenData.expires_in,
      scope: tokenData.scope,
      createdAt: new Date().toISOString()
    });
  }

  private async removeProviderCredentials(providerId: string): Promise<void> {
    try {
      // Remove both credentials and state from the 3p-oauth folder
      await this.storageManager.delete(`3p-oauth/${providerId}`, 'credentials');
      await this.storageManager.delete(`3p-oauth/${providerId}`, 'state');
    } catch (error) {
      console.warn(`⚠️ [ToolsProviderService] Failed to remove credentials for ${providerId}:`, error);
    }
  }

  /**
   * Connect to provider and discover tools (seamless flow)
   */
  private async connectAndDiscoverTools(providerId: string): Promise<void> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }

    console.log(`🔗 [ToolsProviderService] Attempting to connect to ${providerId}`);

    // Try to list tools directly (no auth)
    try {
      const tools = await this.attemptToolListing(provider);

      // Success! No auth required
      provider.status = 'connected';
      provider.requiresAuth = false;
      provider.authType = 'none';
      provider.lastConnected = new Date();
      provider.errorMessage = undefined;

      // Store discovered tools
      provider.tools = this.convertMCPToolsToFormat(tools, provider.id);

      await this.saveProviders();
      console.log(`✅ [ToolsProviderService] Connected to ${providerId} without auth, found ${tools.length} tools`);

    } catch (error) {
      console.log(`🔐 [ToolsProviderService] Connection to ${providerId} failed, checking auth requirements`);
      throw error; // Re-throw to trigger auth handling
    }
  }

  /**
   * Handle auth requirement detection and initiation
   */
  private async handleAuthRequirement(providerId: string, error: any): Promise<void> {
    const provider = this.providers.get(providerId);
    if (!provider) return;

    console.log(`🔐 [ToolsProviderService] Detected auth requirement for ${providerId}`);

    // Auto-detect auth type if possible from error response or URL patterns
    const authType = this.detectAuthType(provider, error);
    provider.authType = authType;
    provider.requiresAuth = true;

    // Auto-configure OAuth settings for well-known providers
    if (authType === 'oauth') {
      await this.autoConfigureOAuth(provider);
    }

    // If OAuth is configured, check if we have real credentials
    if (provider.authConfig?.authUrl && provider.authConfig?.clientId) {
      // Check if using placeholder credentials
      if (provider.authConfig.clientId.startsWith('PLACEHOLDER_')) {
        provider.status = 'disconnected';
        provider.errorMessage = `OAuth app credentials required for ${this.getProviderDisplayName(provider.url)}. Please create an OAuth app and provide your client ID and secret.`;
        await this.saveProviders();
        console.log(`⚠️ [ToolsProviderService] Provider ${providerId} needs real OAuth credentials (currently using placeholder)`);
        return;
      }

      console.log(`🚀 [ToolsProviderService] Auto-initiating OAuth for ${providerId}`);

      try {
        provider.status = 'authenticating';
        await this.saveProviders();

        // Initiate OAuth and open browser
        const oauthResult = await this.initiateOAuth(providerId);

        // Open the OAuth URL in the user's browser
        const { shell } = require('electron');
        await shell.openExternal(oauthResult.authUrl);

        console.log(`🌐 [ToolsProviderService] Opened OAuth URL for ${providerId}: ${oauthResult.authUrl}`);

      } catch (oauthError) {
        console.error(`❌ [ToolsProviderService] Failed to initiate OAuth for ${providerId}:`, oauthError);
        provider.status = 'error';
        provider.errorMessage = `OAuth initiation failed: ${oauthError instanceof Error ? oauthError.message : 'Unknown error'}`;
        await this.saveProviders();
      }
    } else {
      // Manual configuration required
      provider.status = 'disconnected';
      provider.errorMessage = 'Authentication required - OAuth configuration needed';
      await this.saveProviders();
      console.log(`⚠️ [ToolsProviderService] Provider ${providerId} requires manual OAuth configuration`);
    }
  }

  /**
   * Check if error indicates authentication requirement
   */
  private isAuthError(error: any): boolean {
    if (!error) return false;

    const message = error.message?.toLowerCase() || '';
    const status = error.status || error.statusCode;

    return (
      status === 401 ||
      status === 403 ||
      message.includes('unauthorized') ||
      message.includes('authentication') ||
      message.includes('auth') ||
      message.includes('token') ||
      message.includes('forbidden')
    );
  }

  /**
   * Detect auth type from provider URL or error response
   */
  private detectAuthType(provider: MCPServerConfig, error: any): 'oauth' | 'api_key' | 'basic' {
    // Auto-detect based on common patterns
    const url = provider.url.toLowerCase();
    const message = error.message?.toLowerCase() || '';

    // Check for OAuth indicators
    if (url.includes('oauth') || message.includes('oauth') ||
        url.includes('github.com') || url.includes('notion.com') ||
        url.includes('google.com') || url.includes('microsoft.com')) {
      return 'oauth';
    }

    // Check for API key indicators
    if (message.includes('api key') || message.includes('api_key') ||
        message.includes('x-api-key') || url.includes('api.')) {
      return 'api_key';
    }

    // Default to OAuth for unknown cases
    return 'oauth';
  }

  /**
   * Auto-configure OAuth settings with discovery and fallback
   */
  private async autoConfigureOAuth(provider: MCPServerConfig): Promise<void> {
    try {
      console.log(`🔍 [ToolsProviderService] Auto-configuring OAuth for ${provider.url}`);

      // First try discovery from MCP server
      let oauthConfig = await this.discoverOAuthConfig(provider.url);

      // If discovery fails, try known provider fallbacks
      if (!oauthConfig) {
        oauthConfig = this.getKnownProviderConfig(provider.url);
      }

      if (oauthConfig) {
        provider.authConfig = oauthConfig;
        console.log(`⚙️ [ToolsProviderService] Auto-configured OAuth for ${provider.id}:`, {
          authUrl: oauthConfig.authUrl,
          scopes: oauthConfig.scopes,
          method: oauthConfig.clientId.startsWith('PLACEHOLDER_') ? 'fallback' : 'discovery'
        });
      } else {
        // No configuration available
        provider.status = 'disconnected';
        provider.errorMessage = 'OAuth configuration required - please provide client ID, secret, and endpoints';
        console.log(`⚠️ [ToolsProviderService] Could not configure OAuth for ${provider.url}, manual configuration required`);
      }
    } catch (error) {
      console.warn(`⚠️ [ToolsProviderService] OAuth configuration failed for ${provider.url}:`, error);
      provider.status = 'disconnected';
      provider.errorMessage = 'OAuth configuration failed - manual setup required';
    }
  }

  /**
   * Get known OAuth configuration for well-known MCP providers
   */
  private getKnownProviderConfig(serverUrl: string): {
    clientId: string;
    clientSecret: string;
    authUrl: string;
    tokenUrl: string;
    scopes: string[];
  } | null {
    const url = serverUrl.toLowerCase();

    // Notion MCP server
    if (url.includes('mcp.notion.so') || url.includes('notion.com')) {
      return {
        clientId: process.env.NOTION_CLIENT_ID || 'PLACEHOLDER_NOTION_CLIENT_ID',
        clientSecret: process.env.NOTION_CLIENT_SECRET || 'PLACEHOLDER_NOTION_CLIENT_SECRET',
        authUrl: 'https://api.notion.com/v1/oauth/authorize',
        tokenUrl: 'https://api.notion.com/v1/oauth/token',
        scopes: []
      };
    }
    // GitHub MCP server
    else if (url.includes('github.com') || url.includes('mcp.github.com')) {
      return {
        clientId: process.env.GITHUB_CLIENT_ID || 'PLACEHOLDER_GITHUB_CLIENT_ID',
        clientSecret: process.env.GITHUB_CLIENT_SECRET || 'PLACEHOLDER_GITHUB_CLIENT_SECRET',
        authUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        scopes: ['repo', 'user']
      };
    }
    // Google/Google Drive MCP server
    else if (url.includes('google.com') || url.includes('googleapis.com')) {
      return {
        clientId: process.env.GOOGLE_CLIENT_ID || 'PLACEHOLDER_GOOGLE_CLIENT_ID',
        clientSecret: process.env.GOOGLE_CLIENT_SECRET || 'PLACEHOLDER_GOOGLE_CLIENT_SECRET',
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        scopes: ['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/userinfo.profile']
      };
    }

    console.log(`⚠️ [ToolsProviderService] No known configuration for ${serverUrl}`);
    return null;
  }

  /**
   * Attempt to discover OAuth configuration from MCP server
   */
  private async discoverOAuthConfig(serverUrl: string): Promise<{
    clientId: string;
    clientSecret: string;
    authUrl: string;
    tokenUrl: string;
    scopes: string[];
  } | null> {
    try {
      // Try common OAuth discovery endpoints
      const discoveryUrls = [
        `${serverUrl}/.well-known/oauth-authorization-server`,
        `${serverUrl}/.well-known/openid_configuration`,
        `${serverUrl}/oauth/config`,
        `${serverUrl}/auth/config`,
        `${serverUrl}/mcp/oauth`
      ];

      for (const discoveryUrl of discoveryUrls) {
        try {
          console.log(`🔍 [ToolsProviderService] Trying OAuth discovery at: ${discoveryUrl}`);

          const response = await fetch(discoveryUrl, {
            method: 'GET',
            headers: {
              'Accept': 'application/json',
              'User-Agent': 'Aglit-MCP-Client/1.0'
            }
          });

          if (response.ok) {
            const config = await response.json();
            console.log(`✅ [ToolsProviderService] Found OAuth config at: ${discoveryUrl}`);

            // Extract OAuth configuration from response
            const oauthConfig = this.parseOAuthDiscoveryResponse(config);
            if (oauthConfig) {
              return oauthConfig;
            }
          }
        } catch (error) {
          // Continue to next discovery URL
          console.log(`⏭️ [ToolsProviderService] Discovery failed for ${discoveryUrl}, trying next...`);
        }
      }

      console.log(`❌ [ToolsProviderService] No OAuth configuration found via discovery for ${serverUrl}`);
      return null;
    } catch (error) {
      console.warn(`⚠️ [ToolsProviderService] OAuth discovery error:`, error);
      return null;
    }
  }

  /**
   * Parse OAuth discovery response and extract configuration
   */
  private parseOAuthDiscoveryResponse(config: any): {
    clientId: string;
    clientSecret: string;
    authUrl: string;
    tokenUrl: string;
    scopes: string[];
  } | null {
    try {
      // Handle different response formats
      let authUrl = config.authorization_endpoint || config.authUrl || config.auth_url;
      let tokenUrl = config.token_endpoint || config.tokenUrl || config.token_url;
      let scopes = config.scopes_supported || config.scopes || [];
      let clientId = config.client_id || config.clientId;
      let clientSecret = config.client_secret || config.clientSecret;

      // If no client credentials in discovery, this means the MCP server
      // expects the client to provide its own OAuth app credentials
      if (!clientId || !clientSecret) {
        console.log(`ℹ️ [ToolsProviderService] OAuth discovery found endpoints but no client credentials - manual setup required`);
        return null;
      }

      if (authUrl && tokenUrl) {
        return {
          clientId,
          clientSecret,
          authUrl,
          tokenUrl,
          scopes: Array.isArray(scopes) ? scopes : []
        };
      }

      console.log(`⚠️ [ToolsProviderService] Incomplete OAuth configuration in discovery response`);
      return null;
    } catch (error) {
      console.warn(`⚠️ [ToolsProviderService] Failed to parse OAuth discovery response:`, error);
      return null;
    }
  }

  /**
   * Attempt to list tools from MCP server (used for testing connection)
   */
  private async attemptToolListing(provider: MCPServerConfig): Promise<any[]> {
    try {
      // Make actual MCP protocol request to list tools
      const response = await fetch(`${provider.url}/tools/list`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(provider.requiresAuth && await this.getAuthHeaders(provider.id))
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {}
        })
      });

      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}: ${response.statusText}`);
        (error as any).status = response.status;
        throw error;
      }

      const data = await response.json();

      if (data.error) {
        const error = new Error(data.error.message || 'MCP error');
        (error as any).code = data.error.code;
        throw error;
      }

      return data.result?.tools || [];
    } catch (error) {
      console.error(`❌ [ToolsProviderService] Failed to list tools from ${provider.url}:`, error);
      throw error;
    }
  }

  /**
   * Get auth headers for authenticated requests
   */
  private async getAuthHeaders(providerId: string): Promise<Record<string, string>> {
    try {
      const credentials = await this.storageManager.get(`3p-oauth/${providerId}`, 'credentials') as any;
      if (credentials?.accessToken) {
        return {
          'Authorization': `${credentials.tokenType || 'Bearer'} ${credentials.accessToken}`
        };
      }
    } catch (error) {
      console.warn(`⚠️ [ToolsProviderService] Failed to get auth headers for ${providerId}:`, error);
    }
    return {};
  }

  /**
   * Convert MCP tools to our internal format
   */
  private convertMCPToolsToFormat(mcpTools: any[], providerId: string): MCPTool[] {
    return mcpTools.map(tool => ({
      id: tool.name || tool.id || `${providerId}-tool-${Date.now()}`,
      name: tool.name || tool.id || 'Unnamed Tool',
      description: tool.description || '',
      shortDescription: (tool.description || '').substring(0, 100),
      categories: this.inferToolCategories(tool, providerId),
      providerId,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      requiresAuth: false // Tools inherit provider auth, handled at execution time
    }));
  }

  /**
   * Infer tool categories based on tool info and provider
   */
  private inferToolCategories(tool: any, providerId: string): string[] {
    const categories = ['External'];

    // Add provider-specific categories
    if (providerId.includes('notion')) categories.push('Notion', 'Productivity');
    else if (providerId.includes('github')) categories.push('GitHub', 'Development');
    else if (providerId.includes('google')) categories.push('Google', 'Productivity');
    else if (providerId.includes('slack')) categories.push('Slack', 'Communication');
    else categories.push('MCP');

    // Add categories based on tool name/description
    const text = `${tool.name} ${tool.description}`.toLowerCase();
    if (text.includes('file') || text.includes('document')) categories.push('Files');
    if (text.includes('search') || text.includes('query')) categories.push('Search');
    if (text.includes('create') || text.includes('write')) categories.push('Creation');
    if (text.includes('read') || text.includes('get')) categories.push('Reading');

    return [...new Set(categories)]; // Remove duplicates
  }

  private async initializeProvider(providerId: string): Promise<void> {
    // This method is now replaced by connectAndDiscoverTools for seamless flow
    await this.connectAndDiscoverTools(providerId);
  }

  private async disconnectProvider(providerId: string): Promise<void> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }

    // Implement MCP disconnection logic
    provider.status = 'disconnected';
    provider.tools = [];
    await this.saveProviders();

    console.log(`🔌 [ToolsProviderService] Disconnected provider: ${providerId}`);
  }

  private async discoverMCPCapabilities(provider: MCPServerConfig): Promise<string[]> {
    // Use the same attemptToolListing method to check capabilities
    try {
      await this.attemptToolListing(provider);
      return [
        'tools/list',
        'tools/call',
        'resources/list',
        'resources/read'
      ];
    } catch (error) {
      throw new Error(`Failed to discover MCP capabilities: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }
}