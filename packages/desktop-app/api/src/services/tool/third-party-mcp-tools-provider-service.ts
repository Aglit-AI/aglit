import * as fs from 'fs';
import { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { OAuthClientInformation, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { inject, singleton } from 'tsyringe';
// Dynamic import for BrowserOAuthClientProvider - imported in method where needed
import { FileStorageManager } from '../core/file-storage-manager';
import {
  ProviderDescriptor,
  ProviderTool,
  ToolExecutionContext,
  ToolProviderAdapter,
  buildToolId,
  normalizeProviderId,
  normalizeToolName,
  deriveProviderMetadata,
} from './tool-provider-types';

const DEFAULT_EXTERNAL_CATEGORY = 'Desktop';

type ProviderAuthCxPolicy = {
  loginUrl: string;
  adminHint: string;
};

const DEFAULT_PROVIDER_ADMIN_HINT =
  'A workspace/org admin may need to approve this OAuth app and scopes before API automation can continue.';

const ADMIN_REQUIRED_PATTERN =
  /\b(contact your admin|ask your admin|admin consent|administrator approval|workspace admin|org admin|tenant consent|not authorized by your organization|app is blocked|requires admin approval)\b/i;

const PROVIDER_AUTH_CX_POLICIES: Array<{ key: string; policy: ProviderAuthCxPolicy }> = [
  {
    key: 'microsoft',
    policy: {
      loginUrl: 'https://login.microsoftonline.com/',
      adminHint: 'A Microsoft Entra/365 admin may need to grant tenant consent for this app.',
    },
  },
  {
    key: 'slack',
    policy: {
      loginUrl: 'https://slack.com/signin',
      adminHint: 'A Slack workspace admin may need to approve app install/scopes.',
    },
  },
  {
    key: 'notion',
    policy: {
      loginUrl: 'https://www.notion.so/login',
      adminHint: 'A Notion workspace admin may need to approve integration permissions.',
    },
  },
  {
    key: 'jira',
    policy: {
      loginUrl: 'https://id.atlassian.com/login',
      adminHint: 'An Atlassian org/site admin may need to approve Jira app access/scopes.',
    },
  },
  {
    key: 'confluence',
    policy: {
      loginUrl: 'https://id.atlassian.com/login',
      adminHint: 'An Atlassian org/site admin may need to approve Confluence app access/scopes.',
    },
  },
  {
    key: 'asana',
    policy: {
      loginUrl: 'https://app.asana.com/-/login',
      adminHint: 'An Asana workspace admin may need to allow this app/scopes.',
    },
  },
  {
    key: 'hubspot',
    policy: {
      loginUrl: 'https://app.hubspot.com/login',
      adminHint: 'A HubSpot super admin may need to approve this app and account scopes.',
    },
  },
  {
    key: 'quickbooks',
    policy: {
      loginUrl: 'https://accounts.intuit.com/',
      adminHint: 'An Intuit company admin may need to authorize this app for the company.',
    },
  },
  {
    key: 'dropbox',
    policy: {
      loginUrl: 'https://www.dropbox.com/login',
      adminHint: 'A Dropbox team admin may need to approve this app/scopes.',
    },
  },
  {
    key: 'box',
    policy: {
      loginUrl: 'https://account.box.com/login',
      adminHint: 'A Box enterprise admin may need to approve this app in Admin Console.',
    },
  },
  {
    key: 'github',
    policy: {
      loginUrl: 'https://github.com/login',
      adminHint: 'A GitHub org admin may need to approve OAuth app access for the organization.',
    },
  },
];

const MCP_PROVIDER_BRANDING_HINTS: Array<{
  keys: string[];
  displayName: string;
  website: string;
}> = [
  { keys: ['notion'], displayName: 'Notion', website: 'https://www.notion.so' },
  { keys: ['linear'], displayName: 'Linear', website: 'https://linear.app' },
  { keys: ['github', 'copilot'], displayName: 'GitHub', website: 'https://github.com' },
  { keys: ['slack'], displayName: 'Slack', website: 'https://slack.com' },
  { keys: ['jira'], displayName: 'Jira', website: 'https://www.atlassian.com/software/jira' },
  {
    keys: ['confluence'],
    displayName: 'Confluence',
    website: 'https://www.atlassian.com/software/confluence',
  },
  { keys: ['asana'], displayName: 'Asana', website: 'https://asana.com' },
  { keys: ['hubspot'], displayName: 'HubSpot', website: 'https://www.hubspot.com' },
  { keys: ['dropbox'], displayName: 'Dropbox', website: 'https://www.dropbox.com' },
  { keys: ['box'], displayName: 'Box', website: 'https://www.box.com' },
  { keys: ['clickup'], displayName: 'ClickUp', website: 'https://clickup.com' },
  { keys: ['trello'], displayName: 'Trello', website: 'https://trello.com' },
];

const DISPLAY_NAME_ACRONYMS = new Set([
  'api',
  'csv',
  'dns',
  'faq',
  'html',
  'http',
  'https',
  'id',
  'json',
  'jwt',
  'llm',
  'mcp',
  'oauth',
  'pdf',
  'sdk',
  'sql',
  'ssh',
  'ui',
  'url',
  'uuid',
  'ux',
  'xml',
]);

const toTrimmedString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const resolveWebsiteFaviconUrl = (website?: string | null): string | null => {
  const normalizedWebsite = toTrimmedString(website);
  if (!normalizedWebsite) {
    return null;
  }
  const withScheme = /^[a-z]+:\/\//i.test(normalizedWebsite)
    ? normalizedWebsite
    : `https://${normalizedWebsite}`;
  try {
    const url = new URL(withScheme);
    const domain = url.hostname.trim().toLowerCase();
    if (!domain) {
      return null;
    }
    return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${domain}`)}`;
  } catch {
    return null;
  }
};

const buildMcpBrowserFallbackHint = (authUrl?: string): string => {
  const target = authUrl ? `at ${authUrl}` : 'in the same browser tab';
  return `LLM fallback: use p1_browser to continue OAuth recovery ${target} instead of restarting this MCP integration.`;
};

export interface MCPServerConfig {
  id: string;
  name: string;
  url?: string;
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
  pendingOAuthUrl?: string;
  capabilities?: string[];
  tools?: MCPTool[];
  connectionType?: 'http' | 'sse' | 'streamable-http' | 'stdio';
  cliConfig?: {
    provider?: 'codex' | 'claude';
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    projectPath?: string;
  };
  source?: string;
  createdAt?: string | Date;
  updatedAt?: string | Date;
}

export type MCPTool = ProviderTool;

export interface MCPProviderStatus {
  total: number;
  connected: number;
  disconnected: number;
  errors: number;
  authenticating: number;
}

@singleton()
export class ThirdPartyMcpToolsProviderService implements ToolProviderAdapter {
  private providers: Map<string, MCPServerConfig> = new Map();
  private storageKey = 'mcp-providers';
  private pendingOAuthCallbacks?: Map<string, { resolve: Function; reject: Function }>;
  private toolExecutionMap = new Map<string, { providerId: string; providerToolName: string }>();

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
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
            lastConnected: provider.lastConnected ? new Date(provider.lastConnected) : undefined,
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
        lastConnected: provider.lastConnected?.toISOString(),
      }));

      await this.storageManager.put(this.storageKey, 'providers', providers);
      console.log(`💾 [ToolsProviderService] Saved ${providers.length} MCP providers`);
    } catch (error) {
      console.error('❌ [ToolsProviderService] Failed to save providers:', error);
      throw error;
    }
  }

  private resolveProviderAuthPolicy(provider: {
    id?: string;
    name?: string;
    url?: string;
  }): ProviderAuthCxPolicy {
    const haystack = `${provider.id || ''} ${provider.name || ''} ${provider.url || ''}`.toLowerCase();
    for (const entry of PROVIDER_AUTH_CX_POLICIES) {
      if (haystack.includes(entry.key)) {
        return entry.policy;
      }
    }
    return {
      loginUrl: provider.url || '',
      adminHint: DEFAULT_PROVIDER_ADMIN_HINT,
    };
  }

  private async openExternalAuthUrl(url: string): Promise<void> {
    if (!url) return;
    try {
      const { shell } = require('electron');
      if (shell && typeof shell.openExternal === 'function') {
        await shell.openExternal(url);
      }
    } catch (error) {
      console.warn(`⚠️ [ToolsProviderService] Failed to open auth URL ${url}:`, error);
    }
  }

  private resolveProviderBranding(provider: MCPServerConfig): {
    displayName: string;
    website?: string;
    appIcon?: string;
  } {
    const haystack =
      `${provider.id || ''} ${provider.name || ''} ${provider.url || ''} ${provider.description || ''}`.toLowerCase();
    for (const branding of MCP_PROVIDER_BRANDING_HINTS) {
      if (branding.keys.some(key => haystack.includes(key))) {
        const appIcon = resolveWebsiteFaviconUrl(branding.website) || undefined;
        return {
          displayName: branding.displayName,
          website: branding.website,
          ...(appIcon ? { appIcon } : {}),
        };
      }
    }

    const inferredName = this.humanizeDisplayNameToken(provider.name || provider.id || 'MCP');
    const inferredWebsite = toTrimmedString(provider.url) || undefined;
    const appIcon = resolveWebsiteFaviconUrl(inferredWebsite) || undefined;

    return {
      displayName: inferredName || 'MCP',
      ...(inferredWebsite ? { website: inferredWebsite } : {}),
      ...(appIcon ? { appIcon } : {}),
    };
  }

  private resolveProviderToolName(tool: any): string {
    const candidateName = toTrimmedString(tool?.name);
    if (candidateName) {
      return candidateName;
    }
    const candidateDisplayName = toTrimmedString(tool?.displayName);
    if (candidateDisplayName) {
      return candidateDisplayName;
    }
    const candidateId = toTrimmedString(tool?.id);
    if (candidateId) {
      return candidateId;
    }
    return 'unnamed_tool';
  }

  private humanizeDisplayNameToken(value: string): string {
    const cleaned = value
      .replace(/^mcp[-_: ]*/i, '')
      .replace(/[-_:./]+/g, ' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .trim();
    if (!cleaned) {
      return value;
    }

    return cleaned
      .split(/\s+/)
      .filter(Boolean)
      .map(word => {
        const lower = word.toLowerCase();
        if (DISPLAY_NAME_ACRONYMS.has(lower)) {
          return lower.toUpperCase();
        }
        return lower.charAt(0).toUpperCase() + lower.slice(1);
      })
      .join(' ');
  }

  private resolveToolDisplayName(tool: any, providerToolName: string): string {
    const candidates = [
      toTrimmedString(tool?.displayName),
      toTrimmedString(tool?.title),
      toTrimmedString(tool?.annotations?.title),
      providerToolName,
    ];
    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }
      return this.humanizeDisplayNameToken(candidate);
    }
    return this.humanizeDisplayNameToken(providerToolName);
  }

  /**
   * List all registered MCP providers
   */
  async listProviders(): Promise<MCPServerConfig[]> {
    return Array.from(this.providers.values());
  }

  async getProviderDescriptors(): Promise<ProviderDescriptor[]> {
    return Array.from(this.providers.values()).map(provider => {
      const normalizedBase = normalizeProviderId(provider.id);
      const descriptorId = `mcp-3p:${normalizedBase}`;

      return {
        id: descriptorId,
        displayName: provider.name,
        originalId: provider.id,
        type: 'third-party',
        requiresAuth: provider.requiresAuth,
        metadata: {
          status: provider.status,
          connectionType: provider.connectionType,
          url: provider.url,
        },
      } satisfies ProviderDescriptor;
    });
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
  async addProvider(config: {
    name: string;
    url?: string;
    description?: string;
    connectionType?: 'http' | 'sse' | 'streamable-http' | 'stdio';
    cliConfig?: MCPServerConfig['cliConfig'];
  }): Promise<MCPServerConfig> {
    const connectionType = config.connectionType || (config.url ? 'http' : 'http');

    if (connectionType === 'stdio' && !config.cliConfig?.command) {
      throw new Error('STDIO MCP servers require a command to execute');
    }

    if (connectionType !== 'stdio' && !config.url) {
      throw new Error('MCP servers must include a URL unless using STDIO');
    }

    // Generate ID
    const id = this.generateProviderId({
      name: config.name,
      url: config.url,
      connectionType,
    });

    if (this.providers.has(id)) {
      throw new Error(`Provider with identifier ${id} already exists`);
    }

    console.log(
      `🔍 [ToolsProviderService] Checking for existing OAuth tokens for new provider ${id}`
    );
    let hasExistingTokens = false;
    if (connectionType !== 'stdio') {
      try {
        const existingTokens = (await this.storageManager.get(`mcp-oauth/${id}`, 'tokens')) as any;
        if (existingTokens && existingTokens.access_token) {
          hasExistingTokens = true;
          console.log(`✅ [ToolsProviderService] Found existing OAuth tokens for provider ${id}`);
        } else {
          console.log(
            `🔍 [ToolsProviderService] No tokens found, checking for stored authorization code for ${id}`
          );
          const completedOAuth = await this.completeStoredOAuthFlow(id);
          if (completedOAuth) {
            hasExistingTokens = true;
            console.log(
              `✅ [ToolsProviderService] Successfully completed stored OAuth flow for ${id}`
            );
          }
        }
      } catch (error) {
        console.log(`📋 [ToolsProviderService] No existing OAuth tokens found for provider ${id}`);
      }
    }

    const cliConfig =
      connectionType === 'stdio'
        ? {
            provider: config.cliConfig?.provider,
            command: config.cliConfig?.command,
            args: config.cliConfig?.args,
            env: config.cliConfig?.env,
            projectPath: config.cliConfig?.projectPath,
          }
        : undefined;

    const newProvider: MCPServerConfig = {
      id,
      name: config.name,
      url: config.url,
      description: config.description,
      status: 'disconnected',
      requiresAuth: hasExistingTokens,
      authType: hasExistingTokens ? 'oauth' : 'none',
      connectionType,
      cliConfig,
    };

    this.providers.set(id, newProvider);
    await this.saveProviders();

    console.log(
      `➕ [ToolsProviderService] Added MCP provider: ${config.name} (${id}) - Has tokens: ${hasExistingTokens}`
    );

    try {
      await this.connectAndDiscoverTools(id);
    } catch (error) {
      console.warn(`⚠️ [ToolsProviderService] Failed to connect to provider ${id}:`, error);
      if (this.isAuthError(error)) {
        await this.handleAuthRequirement(id, error);
      } else {
        const providerRecord = this.providers.get(id);
        if (providerRecord) {
          providerRecord.status = 'error';
          providerRecord.errorMessage =
            error instanceof Error ? error.message : 'Connection failed';
          await this.saveProviders();
        }
      }
    }

    return this.providers.get(id) || newProvider;
  }

  /**
   * Remove an MCP provider
   */
  async removeProvider(providerId: string): Promise<void> {
    // Use the same resolution logic as resolveProvider to handle different ID formats
    const provider = this.resolveProvider(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }

    // Use the actual provider.id for deletion since that's the Map key
    const actualProviderId = provider.id;

    // Disconnect if connected
    if (provider.status === 'connected') {
      try {
        await this.disconnectProvider(actualProviderId);
      } catch (error) {
        console.warn(
          `⚠️ [ToolsProviderService] Failed to disconnect provider ${actualProviderId}:`,
          error
        );
      }
    }

    // Remove OAuth credentials
    try {
      await this.removeProviderCredentials(actualProviderId);
    } catch (error) {
      console.warn(
        `⚠️ [ToolsProviderService] Failed to remove credentials for ${actualProviderId}:`,
        error
      );
    }

    this.providers.delete(actualProviderId);
    await this.saveProviders();

    console.log(`🗑️ [ToolsProviderService] Removed MCP provider: ${actualProviderId}`);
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
      const policy = this.resolveProviderAuthPolicy(provider);
      const manualAuthUrl = provider.pendingOAuthUrl || policy.loginUrl;
      if (manualAuthUrl) {
        const adminRequired = ADMIN_REQUIRED_PATTERN.test(String(provider.errorMessage || ''));
        const browserFallbackHint = buildMcpBrowserFallbackHint(manualAuthUrl);
        provider.status = 'authenticating';
        provider.pendingOAuthUrl = manualAuthUrl;
        provider.errorMessage = adminRequired
          ? `OAuth for ${provider.name || providerId} appears blocked by org admin policy. Opened manual sign-in page. ${policy.adminHint} ${browserFallbackHint}`
          : `OAuth metadata for ${provider.name || providerId} is incomplete. Opened manual sign-in page. ${policy.adminHint} ${browserFallbackHint}`;
        await this.saveProviders();
        await this.openExternalAuthUrl(manualAuthUrl);
        return {
          authUrl: manualAuthUrl,
          state: this.generateStateParameter(),
        };
      }
      throw new Error(
        `Provider ${providerId} is missing OAuth configuration. ${policy.adminHint}`
      );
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
      expiresAt: Date.now() + 10 * 60 * 1000, // 10 minutes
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
      state,
    };
  }

  /**
   * Handle OAuth callback from authorization server
   */
  async handleOAuthCallback(code: string, state?: string): Promise<void> {
    console.log('🔐 [ToolsProviderService] Processing OAuth callback with code');

    // Find the provider that's currently authenticating
    let authenticatingProvider: MCPServerConfig | null = null;
    for (const [, provider] of this.providers) {
      if (provider.status === 'authenticating' && provider.authType === 'oauth') {
        authenticatingProvider = provider;
        break;
      }
    }

    if (!authenticatingProvider) {
      console.error(
        '❌ [ToolsProviderService] No authenticating provider found for OAuth callback'
      );
      throw new Error('No authenticating provider found for OAuth callback');
    }

    const providerId = authenticatingProvider.id;
    console.log(`🔐 [ToolsProviderService] Processing OAuth callback for provider: ${providerId}`);

    try {
      // Verify state parameter if provided
      if (state) {
        const stateData = (await this.storageManager.get('oauth-states', state)) as any;
        if (!stateData || stateData.providerId !== providerId) {
          throw new Error('Invalid or expired OAuth state parameter');
        }
        // Clean up used state
        await this.storageManager.delete('oauth-states', state);
      }

      if (!authenticatingProvider.authConfig?.tokenUrl) {
        throw new Error('Missing OAuth configuration for token exchange');
      }

      // Exchange authorization code for access token
      console.log(`🔄 [ToolsProviderService] Exchanging authorization code for access token`);
      const redirectUrl = this.getRedirectUri();

      // Get the stored PKCE code verifier
      const codeVerifier = (await this.storageManager.get(
        `mcp-oauth/${providerId}`,
        'code-verifier'
      )) as string;
      if (!codeVerifier) {
        throw new Error('Missing PKCE code verifier for token exchange');
      }

      // For MCP servers, use PKCE flow with client ID (always required)
      const tokenParams: Record<string, string> = {
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUrl,
        code_verifier: codeVerifier,
        client_id: authenticatingProvider.authConfig.clientId || 'mcp-client', // Always include client_id
      };

      // Include client_secret only if we have one (for confidential clients)
      if (authenticatingProvider.authConfig.clientSecret) {
        tokenParams.client_secret = authenticatingProvider.authConfig.clientSecret;
      }

      console.log(`🔍 [ToolsProviderService] Token exchange parameters:`, Object.keys(tokenParams));

      const tokenResponse = await fetch(authenticatingProvider.authConfig.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams(tokenParams),
      });

      if (!tokenResponse.ok) {
        const errorData = await tokenResponse.text();
        throw new Error(`Token exchange failed: ${tokenResponse.status} ${errorData}`);
      }

      const tokens = await tokenResponse.json();
      console.log(`✅ [ToolsProviderService] Successfully exchanged authorization code for tokens`);

      // Store the tokens using OAuth provider method (includes client_id for validation)
      const tokenData = {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_type: tokens.token_type || 'Bearer',
        expires_in: tokens.expires_in,
        scope: tokens.scope,
        timestamp: Date.now(),
      };

      console.log(`💾 [ToolsProviderService] Storing OAuth tokens for ${providerId}:`, {
        access_token: tokens.access_token
          ? `${tokens.access_token.substring(0, 10)}...`
          : 'missing',
        token_type: tokenData.token_type,
        expires_in: tokenData.expires_in,
        scope: tokenData.scope,
      });

      // Use OAuth provider's saveTokens to include client_id
      const oauthProvider = this.create3PMCPOAuthProvider(providerId, authenticatingProvider.url!);
      await oauthProvider.saveTokens(tokenData);

      // Verify storage worked
      try {
        console.log(
          `✅ [ToolsProviderService] Verified tokens stored successfully for ${providerId}`
        );
      } catch (verifyError) {
        console.error(
          `❌ [ToolsProviderService] Failed to verify token storage for ${providerId}:`,
          verifyError
        );
      }

      // Update provider status
      authenticatingProvider.status = 'connected';
      authenticatingProvider.errorMessage = 'OAuth completed, connecting to server...';
      authenticatingProvider.pendingOAuthUrl = undefined; // Clear the pending OAuth URL
      await this.saveProviders();

      console.log(`✅ [ToolsProviderService] OAuth callback processed for ${providerId}`);

      // Resolve any pending OAuth promises (for MCP SDK integration)
      if (this.pendingOAuthCallbacks?.has(providerId)) {
        const { resolve } = this.pendingOAuthCallbacks.get(providerId)!;
        this.pendingOAuthCallbacks.delete(providerId);
        resolve();
        console.log(`✅ [ToolsProviderService] Resolved pending OAuth promise for ${providerId}`);
      }

      // Try to connect and discover tools
      try {
        await this.connectAndDiscoverTools(providerId);
        console.log(
          `🎉 [ToolsProviderService] Successfully connected after OAuth for ${providerId}`
        );
      } catch (connectError) {
        console.error(
          `❌ [ToolsProviderService] Failed to connect after OAuth for ${providerId}:`,
          connectError
        );
        authenticatingProvider.status = 'error';
        authenticatingProvider.errorMessage = `Connected but failed to list tools: ${connectError instanceof Error ? connectError.message : 'Unknown error'}`;
        await this.saveProviders();
      }
    } catch (error) {
      console.error(
        `❌ [ToolsProviderService] OAuth callback processing failed for ${providerId}:`,
        error
      );

      // Reject any pending OAuth promises (for MCP SDK integration)
      if (this.pendingOAuthCallbacks?.has(providerId)) {
        const { reject } = this.pendingOAuthCallbacks.get(providerId)!;
        this.pendingOAuthCallbacks.delete(providerId);
        reject(error);
        console.log(`❌ [ToolsProviderService] Rejected pending OAuth promise for ${providerId}`);
      }

      authenticatingProvider.status = 'error';
      authenticatingProvider.errorMessage = `OAuth callback failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
      await this.saveProviders();
      throw error;
    }
  }

  /**
   * Complete OAuth flow with authorization code
   */
  async completeOAuth(
    code: string,
    state: string
  ): Promise<{ providerId: string; success: boolean }> {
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

    if (
      !provider.authConfig?.tokenUrl ||
      !provider.authConfig?.clientId ||
      !provider.authConfig?.clientSecret
    ) {
      throw new Error(`Provider ${providerId} is missing OAuth token configuration`);
    }

    try {
      // Exchange authorization code for access token
      const tokenResponse = await fetch(provider.authConfig.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: this.getRedirectUri(),
          client_id: provider.authConfig.clientId,
          client_secret: provider.authConfig.clientSecret,
        }),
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
      authenticating: providers.filter(p => p.status === 'authenticating').length,
    };
  }

  /**
   * Test connection to an MCP provider
   */
  async testConnection(
    providerId: string
  ): Promise<{ success: boolean; error?: string; capabilities?: string[] }> {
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
  async listTools(): Promise<ProviderTool[]> {
    const result: ProviderTool[] = [];
    this.toolExecutionMap.clear();

    for (const provider of this.providers.values()) {
      if (provider.status !== 'connected' || !provider.tools) {
        continue;
      }

      const normalizedBase = normalizeProviderId(provider.id);
      const providerDescriptorId = `mcp-3p:${normalizedBase}`;
      const providerBranding = this.resolveProviderBranding(provider);

      for (const tool of provider.tools) {
        const providerToolName = this.resolveProviderToolName(tool);
        if (!providerToolName) {
          continue;
        }

        const displayName = this.resolveToolDisplayName(tool, providerToolName);
        const normalizedName =
          typeof tool.normalizedName === 'string' && tool.normalizedName.trim().length > 0
            ? tool.normalizedName.trim()
            : normalizeToolName(providerToolName);

        const canonicalName = `${providerDescriptorId}:${normalizedName}`;
        const toolId =
          typeof tool.id === 'string' && tool.id.startsWith('mcp_')
            ? tool.id
            : buildToolId(providerDescriptorId, normalizedName);
        const providerMeta = deriveProviderMetadata(toolId);
        const toolWebsite = toTrimmedString((tool as any).website) || providerBranding.website;
        const toolAppIcon =
          toTrimmedString((tool as any).appIcon) ||
          resolveWebsiteFaviconUrl(toolWebsite) ||
          providerBranding.appIcon;

        result.push({
          id: toolId,
          name: canonicalName,
          displayName,
          providerId: providerDescriptorId,
          normalizedName,
          description: tool.description,
          shortDescription: tool.shortDescription || tool.description?.slice(0, 100) || '',
          categories: Array.isArray(tool.categories) ? tool.categories : [],
          providerType: providerMeta.providerType,
          providerName: providerBranding.displayName.toLowerCase(),
          ...(toolAppIcon ? { appIcon: toolAppIcon } : {}),
          ...(toolWebsite ? { website: toolWebsite } : {}),
          inputSchema: tool.inputSchema,
          outputSchema: tool.outputSchema,
          requiresAuth: tool.requiresAuth,
          maxTimeout: (tool as any).maxTimeout,
          defaultTimeout: (tool as any).defaultTimeout,
        });

        const executionEntry = {
          providerId: provider.id,
          providerToolName,
        };
        this.toolExecutionMap.set(canonicalName, executionEntry);
        this.toolExecutionMap.set(toolId, executionEntry);
      }
    }

    return result;
  }

  async getAllProviderTools(): Promise<MCPTool[]> {
    return this.listTools();
  }

  async getToolPreview(
    _toolName: string,
    _args: Record<string, any>
  ): Promise<Record<string, any> | null> {
    // Third-party MCP tools don't support preview metadata
    return null;
  }

  /**
   * Execute a tool from a specific MCP provider
   */
  async executeTool(
    providerId: string,
    toolName: string,
    args: any,
    _context?: ToolExecutionContext
  ): Promise<any> {
    const provider = this.resolveProvider(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }

    if (provider.status !== 'connected') {
      throw new Error(`Provider ${providerId} is not connected`);
    }

    console.log(`🔧 [ToolsProviderService] Executing tool ${toolName} on provider ${providerId}`);

    try {
      let entry = this.toolExecutionMap.get(toolName);
      if (!entry) {
        await this.listTools();
        entry = this.toolExecutionMap.get(toolName);
      }

      if (entry) {
        const expectedProvider = normalizeProviderId(provider.id);
        const entryProvider = normalizeProviderId(entry.providerId);
        if (entryProvider !== expectedProvider) {
          throw new Error(`Tool ${toolName} is not registered under provider ${providerId}`);
        }
      }

      const providerToolName = entry?.providerToolName || toolName;
      // Use the MCP SDK client to call the tool
      const result = await this.attemptToolCall(provider, providerToolName, args);
      return result;
    } catch (error) {
      console.error(`❌ [ToolsProviderService] Tool execution failed:`, error);
      throw error;
    }
  }

  async executeProviderTool(providerId: string, toolName: string, args: any): Promise<any> {
    return this.executeTool(providerId, toolName, args);
  }

  private resolveProvider(providerId: string): MCPServerConfig | undefined {
    const rawId = providerId.startsWith('mcp-3p:')
      ? providerId.slice('mcp-3p:'.length)
      : providerId;

    const direct = this.providers.get(rawId);
    if (direct) {
      return direct;
    }

    const normalized = normalizeProviderId(rawId);
    for (const provider of this.providers.values()) {
      if (normalizeProviderId(provider.id) === normalized) {
        return provider;
      }
    }

    return undefined;
  }

  /**
   * Call a tool on an MCP provider
   */
  private async attemptToolCall(
    provider: MCPServerConfig,
    toolName: string,
    args: any
  ): Promise<any> {
    if (provider.connectionType === 'stdio' || (!provider.url && provider.cliConfig?.command)) {
      return this.callToolViaStdio(provider, toolName, args);
    }

    if (!provider.url) {
      throw new Error('MCP provider is missing a URL');
    }

    // Get stored tokens if available
    let tokens: any = null;
    try {
      tokens = (await this.storageManager.get(`mcp-oauth/${provider.id}`, 'tokens')) as any;
    } catch (error) {
      // No tokens stored
    }

    // Create transport with auth if we have tokens
    let oauthProvider: OAuthClientProvider | undefined;
    if (tokens) {
      // Build redirect URI dynamically based on SERVER_PORT
      const oauthRedirectUri = this.getRedirectUri();

      // Create a minimal OAuth provider that returns the stored token
      oauthProvider = {
        get redirectUrl() {
          return new URL(oauthRedirectUri);
        },
        get clientMetadata() {
          return {
            redirect_uris: [oauthRedirectUri],
          };
        },
        async codeVerifier() {
          return '';
        },
        async clientInformation() {
          return undefined;
        },
        async saveClientInformation() {},
        async tokens() {
          return tokens;
        },
        async saveTokens() {},
        async revokeTokens() {},
        async authenticateViaServer() {
          return tokens;
        },
        async redirectToAuthorization() {},
        async saveCodeVerifier() {},
      } as OAuthClientProvider;
    }

    const transport = new StreamableHTTPClientTransport(
      new URL(provider.url),
      oauthProvider ? { authProvider: oauthProvider } : undefined
    );
    const client = new Client({ name: 'aglit-mcp-client', version: '1.0.0' }, { capabilities: {} });

    await client.connect(transport);

    try {
      // Pass arguments directly to MCP SDK without transformation
      const result = await client.callTool({ name: toolName, arguments: args });
      return result;
    } finally {
      await client.close();
    }
  }

  private async callToolViaStdio(
    provider: MCPServerConfig,
    toolName: string,
    args: any
  ): Promise<any> {
    if (!provider.cliConfig?.command) {
      throw new Error('STDIO MCP provider is missing command configuration');
    }

    const env = {
      ...process.env,
      ...(provider.cliConfig.env || {}),
    } as Record<string, string>;

    const transport = new StdioClientTransport({
      command: provider.cliConfig.command,
      args: provider.cliConfig.args ?? [],
      env,
      cwd:
        provider.cliConfig.projectPath && fs.existsSync(provider.cliConfig.projectPath)
          ? provider.cliConfig.projectPath
          : process.cwd(),
    });

    const client = new Client(
      { name: 'aglit-mcp-stdio-client', version: '1.0.0' },
      { capabilities: {} }
    );
    await client.connect(transport);

    try {
      const result = await client.callTool({ name: toolName, arguments: args });
      return result;
    } finally {
      await client.close().catch(() => {});
    }
  }

  // Private helper methods

  private generateProviderId(details: {
    name: string;
    url?: string;
    connectionType?: string;
  }): string {
    if (details.url) {
      return this.generateProviderIdFromUrl(details.url);
    }

    const base = `${details.connectionType || 'manual'}-${this.normalizeSlug(details.name)}`;
    let candidate = base;
    let counter = 1;
    while (this.providers.has(candidate)) {
      counter += 1;
      candidate = `${base}-${counter}`;
    }
    return candidate;
  }

  private generateProviderIdFromUrl(url: string): string {
    try {
      const urlObj = new URL(url);
      const slug = `${urlObj.hostname}${urlObj.pathname}`;
      return this.normalizeSlug(slug);
    } catch {
      return this.normalizeSlug(url);
    }
  }

  private normalizeSlug(value: string): string {
    return (
      value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+/, '')
        .replace(/-+$/, '') || 'mcp-provider'
    );
  }

  private getProviderLabel(provider: MCPServerConfig): string {
    return provider.url || provider.cliConfig?.command || provider.name;
  }

  private generateStateParameter(): string {
    return require('crypto').randomBytes(32).toString('hex');
  }

  private getRedirectUri(): string {
    // Return the OAuth callback URL for this application
    // Use OAUTH_BASE_URL if set, otherwise construct from SERVER_PORT
    if (process.env.OAUTH_BASE_URL) {
      return `${process.env.OAUTH_BASE_URL}/tool-providers/oauth/callback`;
    }
    const port = process.env.SERVER_PORT || '49117';
    return `http://localhost:${port}/tool-providers/oauth/callback`;
  }

  private async verifyState(state: string): Promise<{ providerId: string } | null> {
    try {
      // Find the provider by matching the state in all oauth storage entries
      const providers = Array.from(this.providers.keys());
      for (const providerId of providers) {
        const stateData = (await this.storageManager.get(`3p-oauth/${providerId}`, 'state')) as any;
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
        const stateData = (await this.storageManager.get(`3p-oauth/${providerId}`, 'state')) as any;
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
      createdAt: new Date().toISOString(),
    });
  }

  private async removeProviderCredentials(providerId: string): Promise<void> {
    try {
      // Remove both credentials and state from the 3p-oauth folder
      await this.storageManager.delete(`3p-oauth/${providerId}`, 'credentials');
      await this.storageManager.delete(`3p-oauth/${providerId}`, 'state');
    } catch (error) {
      console.warn(
        `⚠️ [ToolsProviderService] Failed to remove credentials for ${providerId}:`,
        error
      );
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

    const providerLabel = this.getProviderLabel(provider);
    console.log(`🔗 [ToolsProviderService] Attempting to connect to ${providerLabel}`);

    // Try to list tools directly (no auth)
    try {
      const tools = await this.attemptToolListing(provider);

      // Success! Mark as connected
      provider.status = 'connected';
      provider.lastConnected = new Date();
      provider.errorMessage = undefined;

      // Only mark as no-auth if we didn't use any stored tokens
      // Check if we used OAuth tokens for this connection
      try {
        const tokens = (await this.storageManager.get(`mcp-oauth/${provider.id}`, 'tokens')) as any;
        if (!tokens || !tokens.access_token) {
          // No tokens used, so no auth required
          provider.requiresAuth = false;
          provider.authType = 'none';
          console.log(
            `✅ [ToolsProviderService] ${providerLabel} connected without authentication`
          );
        } else {
          // Tokens were used, keep auth status
          provider.requiresAuth = true;
          provider.authType = 'oauth';
          console.log(`✅ [ToolsProviderService] ${providerLabel} connected using OAuth`);
        }
      } catch (error) {
        // No token storage, assume no auth
        provider.requiresAuth = false;
        provider.authType = 'none';
        console.log(`✅ [ToolsProviderService] ${providerLabel} connected without authentication`);
      }

      // Store discovered tools
      provider.tools = this.convertMCPToolsToFormat(tools, provider);

      await this.saveProviders();
      console.log(
        `✅ [ToolsProviderService] Connected to ${providerLabel} without auth, found ${tools.length} tools`
      );
    } catch (error) {
      console.log(
        `🔐 [ToolsProviderService] Connection to ${providerLabel} failed, checking auth requirements`
      );
      throw error; // Re-throw to trigger auth handling
    }
  }

  /**
   * Handle auth requirement detection and initiation for MCP servers using MCP SDK
   */
  private async handleAuthRequirement(providerId: string, authError: any): Promise<void> {
    const provider = this.providers.get(providerId);
    if (!provider) return;
    const policy = this.resolveProviderAuthPolicy(provider);
    const authErrorMessage =
      authError instanceof Error
        ? authError.message
        : typeof authError === 'string'
          ? authError
          : JSON.stringify(authError || '');
    const adminRequired = ADMIN_REQUIRED_PATTERN.test(authErrorMessage);
    const initialAuthUrl = provider.pendingOAuthUrl || policy.loginUrl || provider.url || '';
    const browserFallbackHint = buildMcpBrowserFallbackHint(initialAuthUrl);

    if (!provider.url) {
      console.warn(
        `⚠️ [ToolsProviderService] Provider ${providerId} requires auth but no URL is available. Skipping OAuth flow.`
      );
      provider.status = 'error';
      provider.requiresAuth = true;
      provider.authType = 'oauth';
      provider.errorMessage = `OAuth required but no provider URL is available. ${policy.adminHint} ${browserFallbackHint}`;
      await this.saveProviders();
      return;
    }

    console.log(`🔐 [ToolsProviderService] MCP server ${providerId} requires authentication`);

    try {
      // First, check if we already have stored OAuth tokens
      console.log(`🔍 [ToolsProviderService] Checking for existing OAuth tokens for ${providerId}`);
      let existingTokens;
      try {
        existingTokens = (await this.storageManager.get(
          `mcp-oauth/${providerId}`,
          'tokens'
        )) as any;
        console.log(`📋 [ToolsProviderService] Token storage check result for ${providerId}:`, {
          found: !!existingTokens,
          hasAccessToken: existingTokens?.access_token ? 'yes' : 'no',
          tokenType: existingTokens?.token_type,
          storagePath: `mcp-oauth/${providerId}/tokens`,
        });
      } catch (storageError) {
        console.log(
          `📋 [ToolsProviderService] No token storage found for ${providerId}:`,
          storageError instanceof Error ? storageError.message : storageError
        );
        existingTokens = null;
      }

      if (existingTokens && existingTokens.access_token) {
        console.log(
          `✅ [ToolsProviderService] Found existing OAuth tokens for ${providerId}, attempting connection`
        );
        provider.status = 'connected';
        provider.requiresAuth = true;
        provider.authType = 'oauth';
        provider.errorMessage = 'Using stored OAuth credentials...';
        await this.saveProviders();

        // Try to connect with existing tokens
        try {
          await this.connectAndDiscoverTools(providerId);
          return; // Success! No need to start new OAuth flow
        } catch (retryError) {
          console.warn(
            `⚠️ [ToolsProviderService] Stored tokens failed for ${providerId}, starting new OAuth flow:`,
            retryError
          );
          // Continue to new OAuth flow below
        }
      } else {
        // Check if we have stored authorization code that needs to be exchanged for tokens
        console.log(
          `🔍 [ToolsProviderService] No access tokens found, checking for stored authorization code for ${providerId}`
        );
        const completedOAuth = await this.completeStoredOAuthFlow(providerId);
        if (completedOAuth) {
          console.log(
            `✅ [ToolsProviderService] Successfully completed stored OAuth flow for ${providerId}`
          );
          // Try connecting now that we have tokens
          try {
            await this.connectAndDiscoverTools(providerId);
            return; // Success!
          } catch (connectError) {
            console.warn(
              `⚠️ [ToolsProviderService] Connection failed even after completing OAuth for ${providerId}:`,
              connectError
            );
            // Continue to new OAuth flow below
          }
        }
      }

      // No existing tokens or they failed, start new MCP OAuth flow using use-mcp library
      console.log(`🔄 [ToolsProviderService] Starting use-mcp OAuth flow for ${providerId}`);
      provider.status = 'authenticating';
      provider.requiresAuth = true;
      provider.authType = 'oauth';
      provider.errorMessage = `Starting OAuth with use-mcp library...`;
      await this.saveProviders();

      try {
        if (!provider.url) {
          throw new Error('OAuth authentication requires a provider URL');
        }

        const providerUrl = provider.url as string;

        // Create OAuth provider for MCP server
        const oauthProvider = this.create3PMCPOAuthProvider(providerId, providerUrl);

        // Since use-mcp is browser-oriented, implement our own OAuth flow following MCP patterns
        // but adapted for Node.js/Electron environment

        try {
          // Check if we already have tokens
          const existingTokens = await oauthProvider.tokens();
          if (existingTokens) {
            console.log(
              `✅ [ToolsProviderService] Found existing tokens for ${providerId}, skipping OAuth`
            );
            provider.status = 'connected';
            provider.errorMessage = undefined;
            await this.saveProviders();
            await this.connectAndDiscoverTools(providerId);
            return;
          }

          // Start OAuth flow using our Electron-compatible implementation
          console.log(`🌐 [ToolsProviderService] Starting OAuth flow for ${providerId}`);

          // Discover OAuth configuration from the MCP server
          const oauthConfig = await this.discoverMCPOAuthConfig(providerUrl);
          if (!oauthConfig) {
            // Unable to auto-discover OAuth config: move user to manual sign-in UX
            const manualAuthUrl = provider.pendingOAuthUrl || policy.loginUrl || providerUrl;
            const manualFallbackHint = buildMcpBrowserFallbackHint(manualAuthUrl);
            provider.status = 'authenticating';
            provider.pendingOAuthUrl = manualAuthUrl;
            provider.errorMessage = adminRequired
              ? `OAuth appears blocked by organization policy for ${provider.name || providerId}. Opened manual sign-in page. ${policy.adminHint} ${manualFallbackHint}`
              : `Unable to auto-discover OAuth configuration for ${providerUrl}. Opened manual sign-in page for manual OAuth. ${policy.adminHint} ${manualFallbackHint}`;
            await this.saveProviders();
            await this.openExternalAuthUrl(manualAuthUrl);
            return;
          }

          console.log(`🔍 [ToolsProviderService] Discovered OAuth config for ${providerId}`);

          // Get or create client ID using Dynamic Client Registration
          const clientInfo = await this.getOrCreateClientId(providerId, oauthConfig);

          // Store OAuth config on provider for token exchange
          provider.authConfig = {
            authUrl: oauthConfig.authUrl,
            tokenUrl: oauthConfig.tokenUrl,
            clientId: clientInfo.clientId,
            clientSecret: clientInfo.clientSecret,
            scopes: oauthConfig.scopes,
          };

          // Generate PKCE parameters
          const codeVerifier = this.generateCodeVerifier();
          const codeChallenge = await this.generateCodeChallenge(codeVerifier);
          const state = `${providerId}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

          // Store PKCE parameters and state for callback
          await this.storageManager.put(`mcp-oauth/${providerId}`, 'code-verifier', codeVerifier);
          await this.storageManager.put('oauth-states', state, {
            providerId: providerId,
            timestamp: Date.now(),
            expiresAt: Date.now() + 600000, // 10 minutes
          });

          // Build authorization URL with the DCR-obtained client ID
          const authUrlParams = new URLSearchParams({
            client_id: clientInfo.clientId,
            response_type: 'code',
            redirect_uri: oauthProvider.redirectUrl!.toString(),
            state: state,
            code_challenge: codeChallenge,
            code_challenge_method: 'S256',
            scope: oauthConfig.scopes.join(' '),
          });

          const authUrl = `${oauthConfig.authUrl}?${authUrlParams.toString()}`;
          console.log(`🌐 [ToolsProviderService] Opening OAuth URL: ${authUrl}`);

          // Store the OAuth URL on the provider for later retrieval
          provider.pendingOAuthUrl = authUrl;
          await this.saveProviders();

          // Open the URL in external browser (this will handle the OAuth flow asynchronously)
          await oauthProvider.redirectToAuthorization(new URL(authUrl));

          console.log(
            `🔄 [ToolsProviderService] OAuth flow initiated for ${providerId}, returning immediately...`
          );

          // Return immediately - the OAuth callback will be handled asynchronously
          return;
        } catch (oauthError) {
          console.error(
            `❌ [ToolsProviderService] OAuth flow error for ${providerId}:`,
            oauthError
          );
          throw oauthError;
        }
      } catch (authError) {
        console.error(
          `❌ [ToolsProviderService] use-mcp OAuth failed for ${providerId}:`,
          authError
        );
        throw authError;
      }
    } catch (authError) {
      console.error(`❌ [ToolsProviderService] OAuth flow failed for ${providerId}:`, authError);
      const failureMessage =
        authError instanceof Error
          ? authError.message
          : typeof authError === 'string'
            ? authError
            : JSON.stringify(authError || 'Unknown error');
      const failureAdminRequired = ADMIN_REQUIRED_PATTERN.test(failureMessage);
      const failureAuthUrl = provider.pendingOAuthUrl || policy.loginUrl || provider.url || '';
      const failureFallbackHint = buildMcpBrowserFallbackHint(failureAuthUrl);

      provider.status = 'error';
      provider.errorMessage = failureAdminRequired
        ? `OAuth authentication failed due to org admin policy restrictions. ${policy.adminHint} ${failureFallbackHint} Original error: ${failureMessage}`
        : `OAuth authentication failed: ${failureMessage}. ${policy.adminHint} ${failureFallbackHint}`;
      await this.saveProviders();
    }
  }

  /**
   * Create OAuth provider for 3rd party MCP servers
   */
  private create3PMCPOAuthProvider(providerId: string, _serverUrl: string): OAuthClientProvider {
    const redirectUrl = this.getRedirectUri();
    const storageManager = this.storageManager;
    const self = this; // Capture 'this' reference for use in methods

    return {
      get redirectUrl() {
        return redirectUrl;
      },

      get clientMetadata() {
        return {
          client_name: 'Aglit MCP Client',
          client_uri: 'https://app.aglit.ai',
          redirect_uris: [redirectUrl],
          token_endpoint_auth_method: 'none',
        };
      },

      async clientInformation(): Promise<OAuthClientInformation | undefined> {
        try {
          const saved = await storageManager.get(`mcp-oauth/${providerId}`, 'client-info');
          return (saved as OAuthClientInformation) || undefined;
        } catch {
          return undefined;
        }
      },

      async saveClientInformation(clientInfo) {
        // When saving new client info, clear any existing tokens (they're for old client)
        await storageManager.delete(`mcp-oauth/${providerId}`, 'tokens');
        await storageManager.put(`mcp-oauth/${providerId}`, 'client-info', clientInfo);
        console.log(
          `🔄 [ToolsProviderService] Saved new client info for ${providerId}, cleared old tokens`
        );
      },

      async tokens(): Promise<OAuthTokens | undefined> {
        try {
          const saved = (await storageManager.get(`mcp-oauth/${providerId}`, 'tokens')) as any;
          if (!saved) return undefined;

          // Validate that tokens match current client_id
          const clientInfo = (await storageManager.get(
            `mcp-oauth/${providerId}`,
            'client-info'
          )) as any;
          if (clientInfo && saved.client_id && saved.client_id !== clientInfo.client_id) {
            console.warn(
              `⚠️ [ToolsProviderService] Token client_id mismatch for ${providerId}, clearing tokens`
            );
            await storageManager.delete(`mcp-oauth/${providerId}`, 'tokens');
            return undefined;
          }

          return saved as OAuthTokens;
        } catch {
          return undefined;
        }
      },

      async saveTokens(tokens: OAuthTokens) {
        // Store tokens with their associated client_id for validation
        const clientInfo = (await storageManager.get(
          `mcp-oauth/${providerId}`,
          'client-info'
        )) as any;
        const tokensWithClientId = {
          ...tokens,
          client_id: clientInfo?.client_id,
        };
        await storageManager.put(`mcp-oauth/${providerId}`, 'tokens', tokensWithClientId);
      },

      async redirectToAuthorization(authUrl) {
        console.log(`🌐 [ToolsProviderService] Opening OAuth authorization URL: ${authUrl}`);
        const { shell } = require('electron');
        await shell.openExternal(authUrl.toString());

        // Set up a callback handler that will be triggered by handleOAuthCallback
        // The callback will naturally clean this up when OAuth completes
        self.pendingOAuthCallbacks = self.pendingOAuthCallbacks || new Map();
        self.pendingOAuthCallbacks.set(providerId, {
          resolve: () => console.log(`✅ [ToolsProviderService] OAuth completed for ${providerId}`),
          reject: (err: any) =>
            console.error(`❌ [ToolsProviderService] OAuth failed for ${providerId}:`, err),
        });

        // Return immediately without blocking
      },

      async saveCodeVerifier(verifier) {
        await storageManager.put(`mcp-oauth/${providerId}`, 'code-verifier', verifier);
      },

      async codeVerifier() {
        return (await storageManager.get(`mcp-oauth/${providerId}`, 'code-verifier')) || '';
      },

      async invalidateCredentials(scope) {
        if (scope === 'all' || scope === 'tokens') {
          await storageManager.delete(`mcp-oauth/${providerId}`, 'tokens');
        }
        if (scope === 'all' || scope === 'client') {
          await storageManager.delete(`mcp-oauth/${providerId}`, 'client-info');
        }
        if (scope === 'all' || scope === 'verifier') {
          await storageManager.delete(`mcp-oauth/${providerId}`, 'code-verifier');
        }
      },
    };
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
      status === 404 || // MCP servers may return 404 when auth is required
      message.includes('unauthorized') ||
      message.includes('authentication') ||
      message.includes('auth') ||
      message.includes('token') ||
      message.includes('forbidden')
    );
  }

  /**
   * Discover OAuth configuration specifically for MCP servers
   */
  private async discoverMCPOAuthConfig(serverUrl: string): Promise<{
    clientId: string;
    clientSecret: string;
    authUrl: string;
    tokenUrl: string;
    scopes: string[];
  } | null> {
    try {
      // For MCP servers, try MCP-specific OAuth discovery endpoints
      // Extract the base domain for root-level discovery
      const serverUrlObj = new URL(serverUrl);
      const baseDomain = `${serverUrlObj.protocol}//${serverUrlObj.host}`;

      const discoveryUrls = [
        // Root level discovery (for services like Notion)
        `${baseDomain}/.well-known/oauth-authorization-server`,
        `${baseDomain}/.well-known/oauth-protected-resource`,
        // MCP path specific discovery
        `${serverUrl}/.well-known/oauth-authorization-server`,
        `${serverUrl}/.well-known/oauth-protected-resource`,
        `${serverUrl}/oauth/config`,
        `${serverUrl}/auth/config`,
      ];

      for (const discoveryUrl of discoveryUrls) {
        try {
          console.log(`🔍 [ToolsProviderService] Trying MCP OAuth discovery at: ${discoveryUrl}`);

          const response = await fetch(discoveryUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'User-Agent': 'Aglit-MCP-Client/1.0',
            },
          });

          if (response.ok) {
            const config = await response.json();
            console.log(`✅ [ToolsProviderService] Found OAuth config at: ${discoveryUrl}`);

            // Extract OAuth configuration from response
            const oauthConfig = this.parseMCPOAuthDiscoveryResponse(config, serverUrl);
            if (oauthConfig) {
              return oauthConfig;
            }
          }
        } catch (error) {
          // Continue to next discovery URL
          console.log(
            `⏭️ [ToolsProviderService] Discovery failed for ${discoveryUrl}, trying next...`
          );
        }
      }

      console.log(
        `❌ [ToolsProviderService] No OAuth configuration found via discovery for ${serverUrl}`
      );
      return null;
    } catch (error) {
      console.warn(`⚠️ [ToolsProviderService] MCP OAuth discovery error:`, error);
      return null;
    }
  }

  /**
   * Parse MCP OAuth discovery response and extract configuration
   */
  private parseMCPOAuthDiscoveryResponse(
    config: any,
    _serverUrl: string
  ): {
    clientId: string;
    clientSecret: string;
    authUrl: string;
    tokenUrl: string;
    scopes: string[];
    registrationEndpoint?: string;
  } | null {
    try {
      // Handle different response formats
      const authUrl = config.authorization_endpoint || config.authUrl || config.auth_url;
      const tokenUrl = config.token_endpoint || config.tokenUrl || config.token_url;
      const registrationEndpoint = config.registration_endpoint;
      const scopes = config.scopes_supported || config.scopes || ['mcp:read', 'mcp:execute'];

      if (authUrl && tokenUrl) {
        return {
          clientId: 'mcp-client', // Fallback - will be replaced by DCR
          clientSecret: '', // No secret for public clients
          authUrl,
          tokenUrl,
          scopes: Array.isArray(scopes) ? scopes : ['mcp:read', 'mcp:execute'],
          registrationEndpoint,
        };
      }

      console.log(
        `⚠️ [ToolsProviderService] Incomplete OAuth configuration in MCP discovery response`
      );
      return null;
    } catch (error) {
      console.warn(
        `⚠️ [ToolsProviderService] Failed to parse MCP OAuth discovery response:`,
        error
      );
      return null;
    }
  }

  /**
   * Attempt to list tools from MCP server using proper MCP SDK client
   */
  private async attemptToolListing(provider: MCPServerConfig): Promise<any[]> {
    const providerLabel = this.getProviderLabel(provider);
    if (provider.connectionType === 'stdio' || (!provider.url && provider.cliConfig?.command)) {
      return this.listToolsViaStdio(provider);
    }

    if (!provider.url) {
      throw new Error('MCP provider is missing a URL');
    }

    let client: Client | null = null;
    let tokens = null;
    let transportUrl: URL;

    const connectWithTransport = async (oauthProvider?: OAuthClientProvider) => {
      const transportAttempts: Array<{
        type: 'streamable-http' | 'sse';
        create: () => SSEClientTransport | StreamableHTTPClientTransport;
      }> = [
        {
          type: 'streamable-http',
          create: () =>
            oauthProvider
              ? new StreamableHTTPClientTransport(transportUrl, { authProvider: oauthProvider })
              : new StreamableHTTPClientTransport(transportUrl),
        },
        {
          type: 'sse',
          create: () =>
            oauthProvider
              ? new SSEClientTransport(transportUrl, { authProvider: oauthProvider })
              : new SSEClientTransport(transportUrl),
        },
      ];

      let lastError: unknown = null;

      for (const attempt of transportAttempts) {
        const transport = attempt.create();
        const attemptClient = new Client(
          {
            name: 'aglit-mcp-client',
            version: '1.0.0',
          },
          {
            capabilities: {},
          }
        );

        try {
          await attemptClient.connect(transport);
          console.log(
            `✅ [ToolsProviderService] Connected to MCP server using ${attempt.type.toUpperCase()} transport: ${providerLabel}`
          );
          return { client: attemptClient, transportType: attempt.type };
        } catch (connectError) {
          lastError = connectError;
          try {
            await attemptClient.close();
          } catch (closeError) {
            console.warn(
              `⚠️ [ToolsProviderService] Failed to close MCP client after ${attempt.type} attempt:`,
              closeError
            );
          }
        }
      }

      throw lastError ?? new Error(`Unable to connect to MCP server: ${provider.url}`);
    };

    try {
      console.log(`🔗 [ToolsProviderService] Connecting to MCP server: ${providerLabel}`);
      transportUrl = new URL(provider.url);

      let authProvider: OAuthClientProvider | undefined;

      try {
        tokens = (await this.storageManager.get(`mcp-oauth/${provider.id}`, 'tokens')) as any;

        if (tokens && tokens.access_token) {
          if (this.isTokenExpired(tokens)) {
            console.log(
              `⏰ [ToolsProviderService] Access token expired for ${provider.id}, attempting refresh`
            );
            const refreshSuccess = await this.refreshAccessToken(provider.id);

            if (refreshSuccess) {
              tokens = (await this.storageManager.get(`mcp-oauth/${provider.id}`, 'tokens')) as any;
              console.log(
                `✅ [ToolsProviderService] Token refreshed successfully for ${provider.id}`
              );
            } else {
              console.warn(
                `❌ [ToolsProviderService] Token refresh failed for ${provider.id}, will use expired token`
              );
            }
          }

          console.log(
            `🔐 [ToolsProviderService] Using OAuth token for ${provider.id} (expired=${this.isTokenExpired(tokens)})`
          );
          authProvider = this.create3PMCPOAuthProvider(provider.id, provider.url!);
          console.log(
            `✅ [ToolsProviderService] OAuth provider configured for authenticated transport`
          );
        } else {
          console.log(`ℹ️ [ToolsProviderService] No stored OAuth tokens found for ${provider.id}`);
        }
      } catch (error) {
        console.log(`ℹ️ [ToolsProviderService] No OAuth token storage for ${provider.id}:`, error);
      }

      const connection = await connectWithTransport(authProvider);
      client = connection.client;

      const result = await client.listTools();
      console.log(
        `🔧 [ToolsProviderService] Found ${result.tools?.length || 0} tools from ${providerLabel}`
      );

      return result.tools || [];
    } catch (error) {
      console.error(`❌ [ToolsProviderService] Failed to list tools from ${providerLabel}:`, error);

      if (error instanceof Error) {
        const is401Error =
          error.message.includes('401') ||
          error.message.includes('Unauthorized') ||
          (error as any).code === 401;

        if (is401Error && tokens && tokens.refresh_token) {
          console.log(
            `🔄 [ToolsProviderService] 401 error detected, attempting token refresh and retry for ${provider.id}`
          );
          const refreshSuccess = await this.refreshAccessToken(provider.id);

          if (refreshSuccess) {
            console.log(
              `🔁 [ToolsProviderService] Retrying MCP connection after token refresh for ${provider.id}`
            );

            if (client) {
              try {
                await client.close();
              } catch (closeError) {
                console.warn(
                  `⚠️ [ToolsProviderService] Failed to close client during retry:`,
                  closeError
                );
              }
              client = null;
            }

            try {
              const refreshedTokens = (await this.storageManager.get(
                `mcp-oauth/${provider.id}`,
                'tokens'
              )) as any;
              let retryAuthProvider: OAuthClientProvider | undefined;

              if (refreshedTokens && refreshedTokens.access_token) {
                retryAuthProvider = this.create3PMCPOAuthProvider(provider.id, provider.url!);
                console.log(
                  `✅ [ToolsProviderService] Retry with refreshed OAuth token for ${provider.id}`
                );
              }

              const retryConnection = await connectWithTransport(retryAuthProvider);
              client = retryConnection.client;

              const retryResult = await client.listTools();
              console.log(
                `🔧 [ToolsProviderService] Retry successful - found ${retryResult.tools?.length || 0} tools from ${providerLabel}`
              );

              return retryResult.tools || [];
            } catch (retryError) {
              console.error(
                `❌ [ToolsProviderService] Retry failed after token refresh for ${provider.url}:`,
                retryError
              );
            }
          }
        }

        if (is401Error) {
          const authError = new Error('MCP server requires authentication');
          (authError as any).status = 401;
          throw authError;
        }

        if (error.message.includes('ECONNREFUSED') || error.message.includes('fetch failed')) {
          const connError = new Error(
            'Unable to connect to MCP server - check URL and server availability'
          );
          (connError as any).status = 503;
          throw connError;
        }
      }

      throw error;
    } finally {
      if (client) {
        try {
          await client.close();
        } catch (closeError) {
          console.warn(
            `⚠️ [ToolsProviderService] Failed to close MCP client for ${providerLabel}:`,
            closeError
          );
        }
      }
    }
  }

  private async listToolsViaStdio(provider: MCPServerConfig): Promise<any[]> {
    if (!provider.cliConfig?.command) {
      throw new Error('STDIO MCP provider is missing command configuration');
    }

    const providerLabel = this.getProviderLabel(provider);
    const env = {
      ...process.env,
      ...(provider.cliConfig.env || {}),
    } as Record<string, string>;

    const transport = new StdioClientTransport({
      command: provider.cliConfig.command,
      args: provider.cliConfig.args ?? [],
      env,
      cwd:
        provider.cliConfig.projectPath && fs.existsSync(provider.cliConfig.projectPath)
          ? provider.cliConfig.projectPath
          : process.cwd(),
    });

    const client = new Client(
      { name: 'aglit-mcp-stdio-client', version: '1.0.0' },
      { capabilities: {} }
    );

    try {
      await client.connect(transport);
      const result = await client.listTools();
      console.log(
        `🔧 [ToolsProviderService] Found ${result.tools?.length || 0} tools from STDIO MCP server ${providerLabel}`
      );
      return result.tools ?? [];
    } finally {
      await client.close().catch(() => {});
    }
  }

  /**
   * Convert MCP tools to our internal format
   */
  private convertMCPToolsToFormat(mcpTools: any[], provider: MCPServerConfig): MCPTool[] {
    const providerId = provider.id;
    const normalizedProvider = normalizeProviderId(providerId);
    const providerBranding = this.resolveProviderBranding(provider);
    return mcpTools.map(tool => {
      const providerToolName = this.resolveProviderToolName(tool);
      const displayName = this.resolveToolDisplayName(tool, providerToolName);
      const normalizedName = normalizeToolName(providerToolName);
      const providerIdFull = `mcp-3p:${normalizedProvider}`;
      const toolId = buildToolId(providerIdFull, normalizedName);
      const providerMeta = deriveProviderMetadata(toolId);
      const toolWebsite = toTrimmedString(tool.website) || providerBranding.website;
      const toolAppIcon =
        toTrimmedString(tool.appIcon) ||
        resolveWebsiteFaviconUrl(toolWebsite) ||
        providerBranding.appIcon;

      return {
        id: toolId,
        name: providerToolName,
        displayName,
        description: tool.description || '',
        shortDescription: (tool.description || '').substring(0, 100),
        categories: this.inferToolCategories(tool, provider),
        providerId: providerIdFull,
        providerType: providerMeta.providerType,
        providerName: providerBranding.displayName.toLowerCase(),
        ...(toolAppIcon ? { appIcon: toolAppIcon } : {}),
        ...(toolWebsite ? { website: toolWebsite } : {}),
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        requiresAuth: provider.requiresAuth ?? false,
      };
    });
  }

  /**
   * Infer tool categories based on tool info and provider
   */
  private inferToolCategories(tool: any, provider: MCPServerConfig): string[] {
    const categories = [DEFAULT_EXTERNAL_CATEGORY];

    const providerHints =
      `${provider.id} ${provider.name || ''} ${provider.url || provider.cliConfig?.command || ''}`.toLowerCase();

    // Add provider-specific categories
    if (providerHints.includes('github')) categories.push('GitHub', 'Development');
    else if (providerHints.includes('notion')) categories.push('Notion', 'Productivity');
    else if (providerHints.includes('linear')) categories.push('Linear', 'Project Management');
    else if (providerHints.includes('google')) categories.push('Google', 'Productivity');
    else if (providerHints.includes('slack')) categories.push('Slack', 'Communication');
    else if (providerHints.includes('apple')) categories.push('Apple', 'System Integration');

    // Add categories based on tool name/description
    const text = `${tool.name} ${tool.description}`.toLowerCase();
    if (text.includes('file') || text.includes('document')) categories.push('Files');
    if (text.includes('search') || text.includes('query')) categories.push('Search');
    if (text.includes('create') || text.includes('write')) categories.push('Creation');
    if (text.includes('read') || text.includes('get')) categories.push('Reading');

    const deduped = Array.from(new Set(categories));
    return deduped.map(value =>
      value.toLowerCase() === DEFAULT_EXTERNAL_CATEGORY.toLowerCase()
        ? DEFAULT_EXTERNAL_CATEGORY
        : value
    );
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

  /**
   * Reconnect to an existing provider and refresh tools
   */
  async reconnectProvider(providerId: string): Promise<MCPServerConfig> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found`);
    }

    console.log(`🔄 [ToolsProviderService] Reconnecting to provider: ${providerId}`);

    // Reset status
    provider.status = 'disconnected';
    provider.errorMessage = undefined;
    provider.tools = [];
    await this.saveProviders();

    // Attempt to connect and discover tools
    try {
      await this.connectAndDiscoverTools(providerId);
      console.log(`✅ [ToolsProviderService] Successfully reconnected to ${providerId}`);
    } catch (error) {
      console.warn(
        `⚠️ [ToolsProviderService] Failed to reconnect to provider ${providerId}:`,
        error
      );

      // If connection fails, check if it's due to auth requirements
      if (this.isAuthError(error)) {
        await this.handleAuthRequirement(providerId, error);
      } else {
        // Update status to error for non-auth failures
        provider.status = 'error';
        provider.errorMessage = error instanceof Error ? error.message : 'Reconnection failed';
        await this.saveProviders();
      }
    }

    return this.providers.get(providerId) || provider;
  }

  private async discoverMCPCapabilities(provider: MCPServerConfig): Promise<string[]> {
    // Use the same attemptToolListing method to check capabilities
    try {
      await this.attemptToolListing(provider);
      return ['tools/list', 'tools/call', 'resources/list', 'resources/read'];
    } catch (error) {
      throw new Error(
        `Failed to discover MCP capabilities: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Complete OAuth flow using stored authorization code and code verifier
   */
  async completeStoredOAuthFlow(providerId: string): Promise<boolean> {
    try {
      console.log(
        `🔄 [ToolsProviderService] Attempting to complete stored OAuth flow for ${providerId}`
      );

      // Check for stored authorization code and code verifier
      let authCodeData, codeVerifier, clientInfo;
      try {
        authCodeData = (await this.storageManager.get(
          `mcp-oauth/${providerId}`,
          'auth-code'
        )) as any;
        codeVerifier = (await this.storageManager.get(
          `mcp-oauth/${providerId}`,
          'code-verifier'
        )) as string;
        clientInfo = (await this.storageManager.get(
          `mcp-oauth/${providerId}`,
          'client-info'
        )) as any;
      } catch (error) {
        console.log(`❌ [ToolsProviderService] Error reading OAuth data for ${providerId}:`, error);
        return false;
      }

      if (
        !authCodeData ||
        !authCodeData.code ||
        !codeVerifier ||
        !clientInfo ||
        !clientInfo.client_id
      ) {
        console.log(`❌ [ToolsProviderService] Missing OAuth data for ${providerId}:`, {
          hasAuthCode: !!authCodeData?.code,
          hasCodeVerifier: !!codeVerifier,
          hasClientInfo: !!clientInfo?.client_id,
        });
        return false;
      }

      const authCode = authCodeData.code;

      console.log(
        `✅ [ToolsProviderService] Found stored OAuth data for ${providerId}, exchanging for tokens`
      );

      // Discover OAuth configuration to get token URL
      const provider = this.providers.get(providerId);
      if (!provider) {
        console.log(`❌ [ToolsProviderService] Provider ${providerId} not found`);
        return false;
      }

      if (!provider.url) {
        console.log(
          `❌ [ToolsProviderService] Provider ${providerId} does not have a URL for OAuth discovery`
        );
        return false;
      }

      const providerUrl = provider.url as string;
      const oauthConfig = await this.discoverMCPOAuthConfig(providerUrl);
      if (!oauthConfig) {
        console.log(`❌ [ToolsProviderService] Failed to discover OAuth config for ${providerId}`);
        return false;
      }

      // Exchange authorization code for access token
      const redirectUrl = this.getRedirectUri();

      const tokenRequestBody = new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: redirectUrl,
        client_id: clientInfo.client_id,
        code_verifier: codeVerifier,
      });

      console.log(
        `🔄 [ToolsProviderService] Exchanging authorization code for access token at ${oauthConfig.tokenUrl}`
      );

      const tokenResponse = await fetch(oauthConfig.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': 'Aglit-MCP-Client/1.0',
        },
        body: tokenRequestBody.toString(),
      });

      if (!tokenResponse.ok) {
        const errorText = await tokenResponse.text();
        console.error(`❌ [ToolsProviderService] Token exchange failed:`, errorText);
        return false;
      }

      const tokenData = await tokenResponse.json();
      console.log(`✅ [ToolsProviderService] Successfully obtained OAuth tokens for ${providerId}`);

      // Store the tokens using OAuth provider (includes client_id)
      const oauthProvider = this.create3PMCPOAuthProvider(providerId, providerUrl);
      await oauthProvider.saveTokens({
        access_token: tokenData.access_token,
        token_type: tokenData.token_type || 'Bearer',
        refresh_token: tokenData.refresh_token,
        expires_in: tokenData.expires_in,
        scope: tokenData.scope,
      });

      // Clean up temporary auth data
      await this.storageManager.delete(`mcp-oauth/${providerId}`, 'auth-code');

      // Update provider status
      provider.status = 'connected';
      provider.requiresAuth = true;
      provider.authType = 'oauth';
      provider.errorMessage = undefined;
      await this.saveProviders();

      console.log(`🎉 [ToolsProviderService] OAuth flow completed successfully for ${providerId}`);
      return true;
    } catch (error) {
      console.error(
        `❌ [ToolsProviderService] Failed to complete stored OAuth flow for ${providerId}:`,
        error
      );
      return false;
    }
  }

  /**
   * Generate a PKCE code verifier
   */
  private generateCodeVerifier(): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
    let result = '';
    for (let i = 0; i < 128; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
  }

  /**
   * Generate a PKCE code challenge from a verifier
   */
  private async generateCodeChallenge(verifier: string): Promise<string> {
    const crypto = require('crypto');
    const hash = crypto.createHash('sha256').update(verifier).digest();
    return hash.toString('base64url');
  }

  /**
   * Perform Dynamic Client Registration (DCR) according to RFC7591
   */
  private async performDynamicClientRegistration(
    providerId: string,
    registrationEndpoint: string
  ): Promise<{
    client_id: string;
    client_secret?: string;
  } | null> {
    try {
      console.log(
        `🔧 [ToolsProviderService] Attempting Dynamic Client Registration for ${providerId}`
      );

      const redirectUrl = this.getRedirectUri();

      const registrationData = {
        client_name: 'Aglit AI MCP Client',
        client_uri: 'https://aglit.ai',
        redirect_uris: [redirectUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none', // Public client
        application_type: 'native',
      };

      const response = await fetch(registrationEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'Aglit-MCP-Client/1.0',
        },
        body: JSON.stringify(registrationData),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.warn(`⚠️ [ToolsProviderService] DCR failed: ${response.status} ${errorText}`);
        return null;
      }

      const clientInfo = await response.json();
      console.log(`✅ [ToolsProviderService] DCR successful for ${providerId}:`, {
        client_id: clientInfo.client_id,
        has_secret: !!clientInfo.client_secret,
      });

      // Store the client information for future use
      await this.storageManager.put(`mcp-oauth/${providerId}`, 'dcr-client-info', {
        client_id: clientInfo.client_id,
        client_secret: clientInfo.client_secret,
        registration_endpoint: registrationEndpoint,
        registered_at: Date.now(),
      });

      return {
        client_id: clientInfo.client_id,
        client_secret: clientInfo.client_secret,
      };
    } catch (error) {
      console.warn(`⚠️ [ToolsProviderService] DCR error for ${providerId}:`, error);
      return null;
    }
  }

  /**
   * Check if stored OAuth tokens are expired
   */
  private isTokenExpired(tokens: any): boolean {
    if (!tokens || !tokens.access_token || !tokens.timestamp || !tokens.expires_in) {
      return true;
    }

    const now = Date.now();
    const tokenAge = now - tokens.timestamp;
    const expiryTime = tokens.expires_in * 1000; // Convert seconds to milliseconds
    const isExpired = tokenAge >= expiryTime;

    console.log(
      `🔍 [ToolsProviderService] Token expiry check: age=${Math.round(tokenAge / 1000)}s, expires=${tokens.expires_in}s, expired=${isExpired}`
    );
    return isExpired;
  }

  /**
   * Refresh OAuth access token using stored refresh token
   */
  private async refreshAccessToken(providerId: string): Promise<boolean> {
    try {
      console.log(`🔄 [ToolsProviderService] Attempting to refresh access token for ${providerId}`);

      const tokenData = (await this.storageManager.get(`mcp-oauth/${providerId}`, 'tokens')) as any;
      const clientInfo = (await this.storageManager.get(
        `mcp-oauth/${providerId}`,
        'client-info'
      )) as any;

      if (!tokenData?.refresh_token || !clientInfo?.client_id) {
        console.warn(
          `⚠️ [ToolsProviderService] Missing refresh token or client info for ${providerId}`
        );
        return false;
      }

      // Get token endpoint from stored OAuth config or discovery
      let tokenEndpoint: string | null = null;

      // First try to get it from provider's authConfig
      const mcpProvider = this.providers.get(providerId);
      if (!mcpProvider) {
        console.warn(`⚠️ [ToolsProviderService] Provider ${providerId} not found`);
        return false;
      }

      if (mcpProvider.authConfig?.tokenUrl) {
        tokenEndpoint = mcpProvider.authConfig.tokenUrl;
        console.log(
          `🔍 [ToolsProviderService] Using stored token endpoint for ${providerId}: ${tokenEndpoint}`
        );
      } else {
        // Use known token endpoints for specific providers
        if (providerId.includes('notion')) {
          tokenEndpoint = 'https://mcp.notion.com/token';
          console.log(
            `🔍 [ToolsProviderService] Using known token endpoint for Notion: ${tokenEndpoint}`
          );
        } else {
          console.warn(
            `⚠️ [ToolsProviderService] No token endpoint configuration for ${providerId}`
          );
        }
      }

      if (!tokenEndpoint) {
        console.warn(`⚠️ [ToolsProviderService] No token endpoint found for ${providerId}`);
        return false;
      }

      // Prepare token refresh request
      const refreshParams = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokenData.refresh_token,
        client_id: clientInfo.client_id,
      });

      console.log(`🔗 [ToolsProviderService] Calling token refresh endpoint: ${tokenEndpoint}`);
      const response = await fetch(tokenEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': 'Aglit-MCP-Client/1.0',
        },
        body: refreshParams.toString(),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error(
          `❌ [ToolsProviderService] Token refresh failed: ${response.status} ${errorText}`
        );
        return false;
      }

      const newTokens = await response.json();
      console.log(`✅ [ToolsProviderService] Token refresh successful for ${providerId}:`, {
        has_access_token: !!newTokens.access_token,
        expires_in: newTokens.expires_in,
        scope: newTokens.scope,
      });

      // Update stored tokens with new access token and timestamp
      const updatedTokens = {
        access_token: newTokens.access_token,
        token_type: tokenData.token_type || 'Bearer',
        expires_in: newTokens.expires_in || tokenData.expires_in,
        timestamp: Date.now(), // Reset timestamp for new expiry calculation
        // Keep refresh token (it may or may not be rotated)
        refresh_token: newTokens.refresh_token || tokenData.refresh_token,
        scope: newTokens.scope || tokenData.scope,
      };

      // Use OAuth provider's saveTokens (includes client_id)
      if (!mcpProvider.url) {
        throw new Error(`Provider ${providerId} does not have a URL for token refresh`);
      }

      const oauthProvider = this.create3PMCPOAuthProvider(providerId, mcpProvider.url);
      await oauthProvider.saveTokens(updatedTokens);
      console.log(`💾 [ToolsProviderService] Updated tokens stored for ${providerId}`);

      return true;
    } catch (error) {
      console.error(`❌ [ToolsProviderService] Token refresh error for ${providerId}:`, error);
      return false;
    }
  }

  /**
   * Get or create a client ID using Dynamic Client Registration
   */
  private async getOrCreateClientId(
    providerId: string,
    oauthConfig: any
  ): Promise<{
    clientId: string;
    clientSecret: string;
  }> {
    // First, try to get existing DCR client info
    try {
      const existingClientInfo = (await this.storageManager.get(
        `mcp-oauth/${providerId}`,
        'dcr-client-info'
      )) as any;
      if (existingClientInfo && existingClientInfo.client_id) {
        console.log(`🔍 [ToolsProviderService] Using existing DCR client ID for ${providerId}`);
        return {
          clientId: existingClientInfo.client_id,
          clientSecret: existingClientInfo.client_secret || '',
        };
      }
    } catch (error) {
      // No existing client info, continue with DCR
    }

    // Try Dynamic Client Registration if endpoint is available
    if (oauthConfig.registrationEndpoint) {
      const dcrResult = await this.performDynamicClientRegistration(
        providerId,
        oauthConfig.registrationEndpoint
      );
      if (dcrResult) {
        return {
          clientId: dcrResult.client_id,
          clientSecret: dcrResult.client_secret || '',
        };
      }
    }

    // Fallback: Use the discovered or default client ID
    console.log(`🔄 [ToolsProviderService] Using fallback client ID for ${providerId}`);
    return {
      clientId: oauthConfig.clientId || 'mcp-client',
      clientSecret: oauthConfig.clientSecret || '',
    };
  }
}
