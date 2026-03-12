import {
  CallToolResult,
  P1McpInput,
  P1McpOauthInput,
  P1McpSearchInput,
  P1McpIntegrateInput,
  P1McpGetInput,
  P1McpCreateInput,
  P1McpDeleteInput,
  P1McpStatusInput,
  P1McpReconnectInput,
} from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

const ADMIN_REQUIRED_PATTERN =
  /\b(contact your admin|ask your admin|admin consent|administrator approval|workspace admin|org admin|tenant consent|not authorized by your organization|app is blocked)\b/i;
const AUTH_REQUIRED_PATTERN =
  /\b(oauth|auth|authentication|login|sign in|unauthorized|forbidden|not logged in)\b/i;

/**
 * Unified tool for MCP (Model Context Protocol) server management
 * Actions: search, integrate, list, get, create, delete, status, status_summary, oauth, reconnect
 */
export class McpTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_mcp';
  }

  get name(): string {
    return 'p1_mcp';
  }

  get displayName(): string {
    return 'MCP';
  }

  get description(): string {
    return 'Manage MCP servers. Search registries for servers or integrate with an MCP server (handles OAuth, registers provider, discovers tools).';
  }

  get shortDescription(): string {
    return 'Manage MCP servers';
  }

  get categories(): string[] {
    return ['Builder', 'System'];
  }

  private isAdminActionRequired(message?: string): boolean {
    return ADMIN_REQUIRED_PATTERN.test(String(message || ''));
  }

  private isAuthActionableError(message?: string): boolean {
    return AUTH_REQUIRED_PATTERN.test(String(message || ''));
  }

  private buildOAuthBrowserFallbackHint(oauthUrl?: string): string {
    const target = oauthUrl
      ? `to continue login at ${oauthUrl}`
      : 'to continue login in the same provider tab';
    return `LLM fallback: use p1_browser ${target} instead of restarting p1_mcp integration.`;
  }

  private buildOAuthUserActionPayload(
    provider: any,
    providerName: string,
    oauthUrl?: string
  ): {
    needsUserAction: true;
    reason: 'oauth_required' | 'admin_action_required';
    ready: false;
    browserFallbackHint: string;
    nextStepHint: string;
    oauthUrl?: string;
  } {
    const message = String(provider?.errorMessage || '');
    const adminRequired = this.isAdminActionRequired(message);
    const effectiveOauthUrl =
      oauthUrl ||
      (typeof provider?.pendingOAuthUrl === 'string' && provider.pendingOAuthUrl.length > 0
        ? provider.pendingOAuthUrl
        : undefined);
    const browserFallbackHint = this.buildOAuthBrowserFallbackHint(effectiveOauthUrl);
    const actionLine = adminRequired
      ? message ||
        'An org/workspace admin must approve this OAuth app/scopes before API automation can continue.'
      : `Complete OAuth sign-in for "${providerName}" in the opened page, then continue from the same tab.`;

    return {
      needsUserAction: true,
      reason: adminRequired ? 'admin_action_required' : 'oauth_required',
      ready: false,
      browserFallbackHint,
      nextStepHint: `${actionLine} ${browserFallbackHint}`,
      ...(effectiveOauthUrl ? { oauthUrl: effectiveOauthUrl } : {}),
    };
  }

  async execute(
    args: P1McpInput,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    // Exhaustive switch ensures all actions are handled
    switch (args.action) {
      case 'search':
        return this.searchServers(args);
      case 'integrate':
        return this.integrateWithMcp(args, context);
      case 'list':
        return this.listProviders();
      case 'get':
        return this.getProvider(args);
      case 'create':
        return this.createProvider(args);
      case 'delete':
        return this.removeProvider(args);
      case 'status':
        return this.getProviderStatus(args);
      case 'status_summary':
        return this.getProviderSummary();
      case 'oauth':
        return this.initiateProviderOAuth(args);
      case 'reconnect':
        return this.reconnectProvider(args);
      default: {
        // TypeScript will error here if any action is not handled
        const _exhaustiveCheck: never = args;
        return assertNever(_exhaustiveCheck);
      }
    }
  }

  /**
   * Search MCP server registries
   */
  private async searchServers(args: P1McpSearchInput): Promise<CallToolResult> {
    try {
      const query = (args.query || '').toLowerCase().trim();
      const registry = args.registry || 'all';
      const limit = args.limit || 10;

      this.logExecution('Searching MCP servers', { query, registry, limit });

      const servers: any[] = [];

      // Search Claude MCP Registry
      if (registry === 'all' || registry === 'claude') {
        const claudeServers = await this.searchClaudeMcpRegistry(query);
        servers.push(...claudeServers);
      }

      // Search Rube.dev
      if (registry === 'all' || registry === 'rube') {
        const rubeServers = await this.searchRubeDev(query);
        servers.push(...rubeServers);
      }

      // Search GitHub
      if (registry === 'all' || registry === 'github') {
        const githubServers = await this.searchGitHub(query);
        servers.push(...githubServers);
      }

      // Filter and deduplicate results
      const uniqueServers = this.deduplicateServers(servers);
      const filteredServers = query
        ? uniqueServers.filter(
            s =>
              s.name.toLowerCase().includes(query) ||
              s.description?.toLowerCase().includes(query) ||
              s.url.toLowerCase().includes(query)
          )
        : uniqueServers;

      const limitedServers = filteredServers.slice(0, limit);
      const resultText = this.formatSearchResults(limitedServers, query, registry);

      return this.createSuccessResult(
        {
          servers: limitedServers,
          totalResults: filteredServers.length,
          searchQuery: query || 'all',
          registry,
        },
        'system',
        resultText
      );
    } catch (error) {
      this.logExecution('MCP server search failed', { error });
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(
        `Unable to search MCP servers.\n\nError: ${errorMessage}\n\nPlease try again or check your network connection.`
      );
    }
  }

  /**
   * Integrate with an MCP server
   */
  private async integrateWithMcp(
    args: P1McpIntegrateInput,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { name, url, description, connectionType = 'http' } = args;

      // Validate inputs
      if (!name || !url) {
        return this.createErrorResult(
          'Unable to integrate with MCP server: name and url are required parameters.\n\n' +
            'Please provide both a name (e.g., "Notion") and a URL (e.g., "https://mcp.notion.com").'
        );
      }

      // Validate URL format
      try {
        new URL(url);
      } catch (error) {
        return this.createErrorResult(
          `Unable to integrate with MCP server: Invalid URL format "${url}".\n\n` +
            'Please provide a valid HTTP or HTTPS URL (e.g., "https://mcp.notion.com").'
        );
      }

      this.logExecution('Integrating with MCP server', { name, url, connectionType });

      // Get the MCP tools provider service
      if (!this.toolsProviderService) {
        return this.createErrorResult(
          'Unable to integrate with MCP server: Tools provider service is not available.\n\n' +
            'This may indicate a system initialization issue. Please try again later.'
        );
      }

      // Add the MCP provider
      this.logExecution('Adding MCP provider (OAuth will open browser if needed)', { name, url });

      const providerRecord = await this.toolsProviderService.addProvider({
        name,
        url,
        description,
        connectionType,
      });

      const provider =
        (providerRecord && providerRecord.id
          ? await this.toolsProviderService.getProvider(providerRecord.id)
          : null) || providerRecord;

      if (!provider) {
        return this.createErrorResult(
          'Unable to integrate with MCP server: Provider registration failed.'
        );
      }

      this.logExecution('MCP provider registration completed', {
        providerId: provider.id,
        status: provider.status,
        requiresAuth: provider.requiresAuth,
      });

      // Build response based on provider status
      const tools = provider.tools || [];
      const toolsDiscovered = tools.length;

      const result = {
        providerId: provider.id,
        status: provider.status,
        requiresAuth: provider.requiresAuth || false,
        toolsDiscovered,
        tools: tools.map((t: any) => ({
          name: t.name || t.displayName,
          description: t.description || t.shortDescription,
        })),
        errorMessage: provider.errorMessage,
        oauthUrl: undefined as string | undefined,
      };

      // If provider requires OAuth authentication, initiate OAuth flow and wait for completion
      if (provider.requiresAuth && provider.status !== 'connected') {
        this.logExecution('Provider requires OAuth - initiating OAuth flow', {
          providerId: provider.id,
        });

        try {
          const oauthResult = await this.toolsProviderService.initiateOAuth(provider.id);
          const oauthUrl = oauthResult.authUrl;

          this.logExecution('OAuth flow initiated successfully', {
            providerId: provider.id,
            hasAuthUrl: !!oauthUrl,
          });

          result.oauthUrl = oauthUrl;
          const providerAfterOAuthInit = await this.toolsProviderService.getProvider(provider.id);
          const currentProvider = providerAfterOAuthInit || provider;
          const hasOAuthMetadata = Boolean(
            currentProvider?.authConfig?.authUrl && currentProvider?.authConfig?.clientId
          );
          const adminRequired = this.isAdminActionRequired(currentProvider?.errorMessage);
          if (!hasOAuthMetadata || adminRequired) {
            const userActionPayload = this.buildOAuthUserActionPayload(
              currentProvider,
              name,
              oauthUrl
            );
            return this.createSuccessResult(
              {
                ...result,
                status: 'authenticating',
                message: 'OAuth requires user action',
                ...userActionPayload,
              },
              'system',
              `OAuth sign-in was opened for "${name}".\n\n` +
                `Provider ID: ${provider.id}\n` +
                `Status: authenticating\n` +
                `${userActionPayload.nextStepHint}`
            );
          }

          const pollingPromise = this.waitForOAuthCompletion(provider.id, name);
          const oauthCompletionResult = await Promise.race([
            pollingPromise,
            new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), 180000)),
          ]);

          if (oauthCompletionResult === 'timeout') {
            this.logExecution('OAuth completion timed out after 3 minutes', {
              providerId: provider.id,
            });
            const latestProvider =
              (await this.toolsProviderService.getProvider(provider.id)) || provider;
            const userActionPayload = this.buildOAuthUserActionPayload(latestProvider, name, oauthUrl);

            return this.createSuccessResult(
              {
                ...result,
                status: 'authenticating',
                message: 'OAuth timeout - check provider status manually',
                ...userActionPayload,
              },
              'system',
              `OAuth authentication initiated for "${name}", but timed out waiting for completion.\n\n` +
                `Provider ID: ${provider.id}\n\n` +
                `${userActionPayload.nextStepHint}\n`
            );
          }

          // OAuth completed! Get the updated provider with tools
          const updatedProvider = await this.toolsProviderService.getProvider(provider.id);
          if (!updatedProvider) {
            throw new Error('Provider not found after OAuth completion');
          }

          const finalTools = updatedProvider.tools || [];
          const finalToolsDiscovered = finalTools.length;

          this.logExecution('OAuth completed successfully', {
            providerId: provider.id,
            status: updatedProvider.status,
            toolsDiscovered: finalToolsDiscovered,
          });

          return this.createSuccessResult(
            {
              providerId: updatedProvider.id,
              status: updatedProvider.status,
              requiresAuth: updatedProvider.requiresAuth || false,
              toolsDiscovered: finalToolsDiscovered,
              tools: finalTools.map((t: any) => ({
                name: t.name || t.displayName,
                description: t.description || t.shortDescription,
              })),
            },
            'system',
            `Successfully integrated with MCP server "${name}"!\n\n` +
              `Provider ID: ${updatedProvider.id}\n` +
              `Status: ${updatedProvider.status}\n` +
              `Authentication: OAuth completed\n` +
              `Tools discovered: ${finalToolsDiscovered}\n\n` +
              (finalToolsDiscovered > 0
                ? `Available tools:\n${finalTools.map((t: any) => `  - ${t.displayName || t.name}: ${t.shortDescription || t.description}`).join('\n')}`
                : 'No tools discovered.') +
              '\n\n' +
              `These tools are now registered and available.`
          );
        } catch (oauthError) {
          this.logExecution('OAuth flow failed', { error: oauthError });
          const oauthErrorMessage = oauthError instanceof Error ? oauthError.message : String(oauthError);
          const providerAfterFailure =
            (await this.toolsProviderService.getProvider(provider.id)) || provider;
          if (
            this.isAuthActionableError(oauthErrorMessage) ||
            this.isAuthActionableError(providerAfterFailure?.errorMessage)
          ) {
            const userActionPayload = this.buildOAuthUserActionPayload(
              providerAfterFailure,
              name,
              result.oauthUrl
            );
            return this.createSuccessResult(
              {
                ...result,
                status: 'authenticating',
                message: 'OAuth requires user action',
                ...userActionPayload,
              },
              'system',
              `MCP server "${name}" needs OAuth completion.\n\n` +
                `Provider ID: ${provider.id}\n` +
                `${userActionPayload.nextStepHint}`
            );
          }

          return this.createErrorResult(
            `MCP server "${name}" requires OAuth authentication, but the OAuth flow failed.\n\n` +
              `Provider ID: ${provider.id}\n` +
              `Error: ${oauthErrorMessage}\n\n` +
              'Please try again or check the MCP server documentation for authentication setup.'
          );
        }
      }

      // Format success message based on status
      if (provider.status === 'connected') {
        return this.createSuccessResult(
          result,
          'system',
          `Successfully integrated with MCP server "${name}"!\n\n` +
            `Provider ID: ${provider.id}\n` +
            `Status: Connected\n` +
            `Authentication: ${provider.requiresAuth ? 'OAuth (completed)' : 'Not required'}\n` +
            `Tools discovered: ${toolsDiscovered}\n\n` +
            (toolsDiscovered > 0
              ? `Available tools:\n${tools.map((t: any) => `  - ${t.displayName || t.name}: ${t.shortDescription || t.description}`).join('\n')}`
              : 'No tools discovered yet.') +
            '\n\n' +
            `These tools are now registered and available.`
        );
      } else if (provider.status === 'error') {
        return this.createErrorResult(
          `MCP server "${name}" registration completed with issues.\n\n` +
            `Provider ID: ${provider.id}\n` +
            `Status: Error\n` +
            `Issue: ${provider.errorMessage || 'Unknown error'}\n\n` +
            `The provider has been registered but could not connect.`
        );
      } else {
        return this.createSuccessResult(
          result,
          'system',
          `MCP server "${name}" registered but not yet connected.\n\n` +
            `Provider ID: ${provider.id}\n` +
            `Status: ${provider.status}\n\n` +
            `The provider may still be initializing. Check back shortly.\n`
        );
      }
    } catch (error) {
      this.logExecution('MCP integration failed', { error });
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(
        `Unable to integrate with MCP server.\n\nError: ${errorMessage}`
      );
    }
  }

  private async listProviders(): Promise<CallToolResult> {
    if (!this.toolsProviderService) {
      return this.createErrorResult('Tools provider service is not available.');
    }

    try {
      const providers = await this.toolsProviderService.listProviders();
      return this.createSuccessResult(
        {
          providers,
          total: providers.length,
        },
        'system',
        `Found ${providers.length} MCP provider${providers.length === 1 ? '' : 's'}.`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list MCP providers: ${errorMessage}`);
    }
  }

  private async getProvider(args: P1McpGetInput): Promise<CallToolResult> {
    if (!this.toolsProviderService) {
      return this.createErrorResult('Tools provider service is not available.');
    }

    const { providerId } = args;

    try {
      const provider = await this.toolsProviderService.getProvider(args.providerId);
      if (!provider) {
        return this.createErrorResult(`Provider ${args.providerId} not found.`);
      }
      return this.createSuccessResult({ provider }, 'system');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to get MCP provider: ${errorMessage}`);
    }
  }

  private parseCliArgs(input: unknown): string[] | undefined {
    if (!input) return undefined;
    if (Array.isArray(input)) {
      return input.map(item => String(item));
    }
    if (typeof input === 'string' && input.trim()) {
      try {
        const parsed = JSON.parse(input.trim());
        if (Array.isArray(parsed)) {
          return parsed.map(item => String(item));
        }
      } catch (_) {
        // fall through
      }
      return input
        .trim()
        .split(/\s+/)
        .map(part => part.trim())
        .filter(Boolean);
    }
    return undefined;
  }

  private parseCliEnv(input: unknown): Record<string, string> | undefined {
    if (!input) return undefined;
    if (typeof input === 'object' && !Array.isArray(input)) {
      const result: Record<string, string> = {};
      Object.entries(input as Record<string, unknown>).forEach(([key, value]) => {
        if (key) {
          result[key] = value === undefined || value === null ? '' : String(value);
        }
      });
      return Object.keys(result).length ? result : undefined;
    }
    if (typeof input === 'string' && input.trim()) {
      const env: Record<string, string> = {};
      input
        .trim()
        .split(/\r?\n/)
        .forEach(line => {
          const clean = line.trim();
          if (!clean) return;
          const [key, ...rest] = clean.split('=');
          if (!key) return;
          env[key.trim()] = rest.length ? rest.join('=').trim() : '';
        });
      return Object.keys(env).length ? env : undefined;
    }
    return undefined;
  }

  private async createProvider(args: P1McpCreateInput): Promise<CallToolResult> {
    if (!this.toolsProviderService) {
      return this.createErrorResult('Tools provider service is not available.');
    }

    const name = args.name.trim();
    const normalizedType: 'http' | 'stdio' = args.connectionType === 'stdio' ? 'stdio' : 'http';
    const url = args.url?.trim();

    if (normalizedType === 'http' && !url) {
      return this.createErrorResult('url is required for HTTP MCP providers.');
    }

    let cliConfig:
      | {
          provider?: 'codex' | 'claude';
          command?: string;
          args?: string[];
          env?: Record<string, string>;
          projectPath?: string;
        }
      | undefined;

    if (normalizedType === 'stdio') {
      const command = args.cliConfig?.command?.trim();
      if (!command) {
        return this.createErrorResult('cliConfig.command is required for stdio providers.');
      }
      cliConfig = {
        provider: args.cliConfig?.provider,
        command,
        args: this.parseCliArgs(args.cliConfig?.args),
        env: this.parseCliEnv(args.cliConfig?.env),
        projectPath: args.cliConfig?.projectPath?.trim() || undefined,
      };
    }

    try {
      const provider = await this.toolsProviderService.addProvider({
        name,
        url,
        description: args.description,
        connectionType: normalizedType,
        cliConfig,
      });
      return this.createSuccessResult({ provider }, 'system');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to add MCP provider: ${errorMessage}`);
    }
  }

  private async removeProvider(args: P1McpDeleteInput): Promise<CallToolResult> {
    if (!this.toolsProviderService) {
      return this.createErrorResult('Tools provider service is not available.');
    }

    const { providerId } = args;

    try {
      await this.toolsProviderService.removeProvider(providerId);
      return this.createSuccessResult(
        { providerId },
        'system',
        `Provider ${providerId} removed.`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to remove MCP provider: ${errorMessage}`);
    }
  }

  private async getProviderStatus(args: P1McpStatusInput): Promise<CallToolResult> {
    if (!this.toolsProviderService) {
      return this.createErrorResult('Tools provider service is not available.');
    }

    const { providerId } = args;

    try {
      const connectionStatus = await this.toolsProviderService.testConnection(providerId);
      return this.createSuccessResult(
        { providerId, connectionStatus },
        'system'
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to check provider status: ${errorMessage}`);
    }
  }

  private async getProviderSummary(): Promise<CallToolResult> {
    if (!this.toolsProviderService) {
      return this.createErrorResult('Tools provider service is not available.');
    }

    try {
      const summary = await this.toolsProviderService.getProviderStatus();
      return this.createSuccessResult({ summary }, 'system');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to fetch provider summary: ${errorMessage}`);
    }
  }

  private async initiateProviderOAuth(args: P1McpOauthInput): Promise<CallToolResult> {
    if (!this.toolsProviderService) {
      return this.createErrorResult('Tools provider service is not available.');
    }

    const { providerId } = args;

    try {
      const oauthResult = await this.toolsProviderService.initiateOAuth(providerId);
      const provider = await this.toolsProviderService.getProvider(providerId);
      const userActionPayload = this.buildOAuthUserActionPayload(
        provider,
        provider?.name || providerId,
        oauthResult.authUrl
      );
      return this.createSuccessResult(
        { authUrl: oauthResult.authUrl, providerId, ...userActionPayload },
        'system',
        `OAuth sign-in was opened for provider "${provider?.name || providerId}". ${userActionPayload.nextStepHint}`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to initiate OAuth: ${errorMessage}`);
    }
  }

  private async reconnectProvider(args: P1McpReconnectInput): Promise<CallToolResult> {
    if (!this.toolsProviderService) {
      return this.createErrorResult('Tools provider service is not available.');
    }

    const { providerId } = args;

    try {
      const provider = await this.toolsProviderService.reconnectProvider(providerId);
      return this.createSuccessResult({ provider }, 'system');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to reconnect provider: ${errorMessage}`);
    }
  }

  /**
   * Poll provider status until OAuth completes
   */
  private async waitForOAuthCompletion(
    providerId: string,
    _providerName: string
  ): Promise<'completed' | 'failed'> {
    const maxPolls = 90;
    const pollInterval = 2000;

    this.logExecution('Starting OAuth completion polling', {
      providerId,
      maxPolls,
      pollInterval,
    });

    for (let i = 0; i < maxPolls; i++) {
      if (i > 0) {
        await new Promise(resolve => setTimeout(resolve, pollInterval));
      }

      try {
        const provider = await this.toolsProviderService!.getProvider(providerId);

        if (!provider) {
          this.logExecution('Provider not found during polling', { providerId });
          return 'failed';
        }

        this.logExecution(`OAuth poll ${i + 1}/${maxPolls}`, {
          providerId,
          status: provider.status,
          hasTools: !!provider.tools,
          toolCount: provider.tools?.length || 0,
        });

        if (provider.status === 'connected') {
          this.logExecution('OAuth completed - provider connected', {
            providerId,
            pollCount: i + 1,
            toolsDiscovered: provider.tools?.length || 0,
          });
          return 'completed';
        }

        if (provider.status === 'error') {
          this.logExecution('OAuth failed - provider in error state', {
            providerId,
            errorMessage: provider.errorMessage,
          });
          return 'failed';
        }
      } catch (error) {
        this.logExecution('Error during OAuth polling', {
          providerId,
          pollCount: i + 1,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    this.logExecution('OAuth polling timed out', {
      providerId,
      maxPollsReached: maxPolls,
    });

    return 'failed';
  }

  // Search helpers

  private async searchClaudeMcpRegistry(_query: string): Promise<any[]> {
    try {
      const knownServers = [
        {
          name: 'Brave Search MCP',
          url: 'https://mcp.brave.com',
          description: 'Search the web using Brave Search API',
          source: 'claude',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Search', 'Web'],
        },
        {
          name: 'GitHub MCP',
          url: 'https://api.githubcopilot.com/mcp/',
          description: 'Interact with GitHub repositories, issues, and pull requests',
          source: 'claude',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Development', 'GitHub'],
        },
        {
          name: 'Google Drive MCP',
          url: 'https://mcp.google.com/drive',
          description: 'Access and manage Google Drive files',
          source: 'claude',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Files', 'Google', 'Productivity'],
        },
        {
          name: 'Google Maps MCP',
          url: 'https://mcp.google.com/maps',
          description: 'Search locations and get directions using Google Maps',
          source: 'claude',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Maps', 'Google', 'Location'],
        },
        {
          name: 'Slack MCP',
          url: 'https://mcp.slack.com',
          description: 'Send messages and interact with Slack workspaces',
          source: 'claude',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Communication', 'Slack'],
        },
        {
          name: 'Sentry MCP',
          url: 'https://mcp.sentry.io',
          description: 'Query and analyze error tracking data from Sentry',
          source: 'claude',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Development', 'Monitoring'],
        },
        {
          name: 'Postgres MCP',
          url: 'https://mcp.postgres.com',
          description: 'Connect to and query PostgreSQL databases',
          source: 'claude',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Database', 'Development'],
        },
      ];
      return knownServers;
    } catch (error) {
      console.warn('Failed to search Claude MCP registry:', error);
      return [];
    }
  }

  private async searchRubeDev(_query: string): Promise<any[]> {
    try {
      const knownServers = [
        {
          name: 'Notion MCP',
          url: 'https://mcp.notion.com',
          description: 'Access and update Notion pages and databases',
          source: 'rube',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Productivity', 'Notion', 'Documents'],
        },
        {
          name: 'Linear MCP',
          url: 'https://mcp.linear.app',
          description: 'Manage Linear issues and projects',
          source: 'rube',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Project Management', 'Development'],
        },
        {
          name: 'Airtable MCP',
          url: 'https://mcp.airtable.com',
          description: 'Query and update Airtable bases',
          source: 'rube',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Database', 'Productivity'],
        },
        {
          name: 'Figma MCP',
          url: 'https://mcp.figma.com',
          description: 'Access Figma files and design data',
          source: 'rube',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Design', 'Collaboration'],
        },
        {
          name: 'Jira MCP',
          url: 'https://mcp.atlassian.com/jira',
          description: 'Manage Jira issues and projects',
          source: 'rube',
          connectionType: 'http',
          requiresAuth: true,
          categories: ['Project Management', 'Development'],
        },
      ];
      return knownServers;
    } catch (error) {
      console.warn('Failed to search Rube.dev registry:', error);
      return [];
    }
  }

  private async searchGitHub(_query: string): Promise<any[]> {
    try {
      const knownServers = [
        {
          name: 'Filesystem MCP',
          url: 'npx -y @modelcontextprotocol/server-filesystem',
          description: 'Access local filesystem (stdio)',
          source: 'github',
          connectionType: 'stdio',
          requiresAuth: false,
          categories: ['Files', 'Local'],
        },
        {
          name: 'SQLite MCP',
          url: 'npx -y @modelcontextprotocol/server-sqlite',
          description: 'Query SQLite databases (stdio)',
          source: 'github',
          connectionType: 'stdio',
          requiresAuth: false,
          categories: ['Database', 'Local'],
        },
        {
          name: 'Git MCP',
          url: 'npx -y @modelcontextprotocol/server-git',
          description: 'Interact with Git repositories (stdio)',
          source: 'github',
          connectionType: 'stdio',
          requiresAuth: false,
          categories: ['Development', 'Git'],
        },
      ];
      return knownServers;
    } catch (error) {
      console.warn('Failed to search GitHub for MCP servers:', error);
      return [];
    }
  }

  private deduplicateServers(servers: any[]): any[] {
    const seen = new Set<string>();
    return servers.filter(server => {
      const key = server.url.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  private formatSearchResults(servers: any[], query: string, registry: string): string {
    if (servers.length === 0) {
      return query
        ? `No MCP servers found matching "${query}" in ${registry} registry.\n\nTry a different search term or browse all available servers.`
        : `No MCP servers found in ${registry} registry.`;
    }

    const header = query
      ? `Found ${servers.length} MCP servers matching "${query}" in ${registry} registry:\n\n`
      : `Found ${servers.length} MCP servers in ${registry} registry:\n\n`;

    const serverList = servers
      .map((server, index) => {
        const auth = server.requiresAuth ? 'Requires OAuth' : 'No auth required';
        const type = server.connectionType.toUpperCase();
        const categories = server.categories?.join(', ') || 'General';

        return `${index + 1}. **${server.name}**
   URL: ${server.url}
   Type: ${type} | ${auth}
   Categories: ${categories}
   ${server.description}
   Source: ${server.source}`;
      })
      .join('\n\n');

    return (
      header +
      serverList +
      '\n\n' +
      'To integrate an MCP server, use p1_system_mcp with action: "integrate".'
    );
  }
}
