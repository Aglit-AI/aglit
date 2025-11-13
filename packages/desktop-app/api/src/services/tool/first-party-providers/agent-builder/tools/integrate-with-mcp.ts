import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for integrating with MCP (Model Context Protocol) servers
 * Handles OAuth authentication, provider registration, and connection verification
 */
export class IntegrateWithMcpTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_system_integrate_with_mcp';
  }

  get name(): string {
    return '1p_system_integrate_with_mcp';
  }

  get description(): string {
    return 'Integrate with an MCP (Model Context Protocol) server. Automatically handles OAuth authentication (opens browser if needed), waits for authentication to complete, registers the provider, and discovers available tools. Use this to connect to third-party MCP servers like Notion, GitHub, or custom MCP implementations.\n\nBehavior:\n- For servers requiring OAuth: Opens browser window and WAITS (up to 3 minutes) for user to complete authentication\n- Returns complete list of discovered tools once OAuth succeeds\n- For servers without auth: Connects immediately and returns tool list\n\nIMPORTANT: After calling this tool:\n1. If successful, you will receive the full list of available tools from the MCP server\n2. You can immediately use these tools in the same session - no need to wait or send follow-up message\n3. Tell the user what tools were successfully integrated and suggest trying one\n4. If OAuth times out, the user may need to complete authentication and you can check status later';
  }

  get shortDescription(): string {
    return 'Connect to MCP servers with automated OAuth';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        name: {
          type: 'string',
          description: 'Friendly name for the MCP server (e.g., "Notion", "GitHub MCP")',
        },
        url: {
          type: 'string',
          description: 'Base URL of the MCP server (e.g., "https://mcp.notion.com")',
        },
        description: {
          type: 'string',
          description: 'Optional description of what this MCP server provides',
        },
        connectionType: {
          type: 'string',
          description:
            'Connection type: "http", "sse", "streamable-http", or "stdio". Defaults to "http" if not specified.',
          enum: ['http', 'sse', 'streamable-http', 'stdio'],
        },
      },
      required: ['name', 'url'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        providerId: { type: 'string', description: 'ID of the registered MCP provider' },
        status: {
          type: 'string',
          description: 'Connection status: connected, authenticating, disconnected, or error',
        },
        requiresAuth: { type: 'boolean', description: 'Whether OAuth authentication is required' },
        toolsDiscovered: {
          type: 'number',
          description: 'Number of tools discovered from the MCP server',
        },
        tools: { type: 'array', description: 'List of available tools from the MCP server' },
        errorMessage: { type: 'string', description: 'Error message if connection failed' },
        oauthUrl: {
          type: 'string',
          description: 'OAuth URL for authentication (when status is authenticating)',
        },
      },
      required: ['providerId', 'status'] as string[],
    };
  }

  /**
   * Poll provider status until OAuth completes (status changes from 'authenticating')
   * @param providerId Provider ID to monitor
   * @param providerName Provider display name for logging
   * @returns Promise that resolves when OAuth completes or fails
   */
  private async waitForOAuthCompletion(
    providerId: string,
    providerName: string
  ): Promise<'completed' | 'failed'> {
    const maxPolls = 90; // 90 polls * 2 seconds = 3 minutes
    const pollInterval = 2000; // 2 seconds

    this.logExecution('Starting OAuth completion polling', {
      providerId,
      maxPolls,
      pollInterval,
    });

    for (let i = 0; i < maxPolls; i++) {
      // Wait before polling (except first iteration)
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

        // Check if OAuth completed successfully
        if (provider.status === 'connected') {
          this.logExecution('OAuth completed - provider connected', {
            providerId,
            pollCount: i + 1,
            toolsDiscovered: provider.tools?.length || 0,
          });
          return 'completed';
        }

        // Check if OAuth failed
        if (provider.status === 'error') {
          this.logExecution('OAuth failed - provider in error state', {
            providerId,
            errorMessage: provider.errorMessage,
          });
          return 'failed';
        }

        // Still authenticating, continue polling
      } catch (error) {
        this.logExecution('Error during OAuth polling', {
          providerId,
          pollCount: i + 1,
          error: error instanceof Error ? error.message : String(error),
        });
        // Continue polling even if there's an error
      }
    }

    // Max polls reached without completion
    this.logExecution('OAuth polling timed out', {
      providerId,
      maxPollsReached: maxPolls,
    });

    return 'failed';
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { name, url, description, connectionType = 'http' } = args;

      // Validate inputs
      if (!name || !url) {
        return this.createErrorResult(
          'Unable to integrate with MCP server: name and url are required parameters.\n\n' +
            'Please provide both a name (e.g., "Notion") and a URL (e.g., "https://mcp.notion.com").',
          {
            reason: 'validation_error',
            missing: [!name ? 'name' : null, !url ? 'url' : null].filter(Boolean) as string[],
          }
        );
      }

      // Validate URL format
      try {
        new URL(url);
      } catch (error) {
        return this.createErrorResult(
          `Unable to integrate with MCP server: Invalid URL format "${url}".\n\n` +
            'Please provide a valid HTTP or HTTPS URL (e.g., "https://mcp.notion.com").',
          {
            reason: 'validation_error',
            invalidUrl: url,
          }
        );
      }

      this.logExecution('Integrating with MCP server', { name, url, connectionType });

      // Get the MCP tools provider service
      if (!this.toolsProviderService) {
        return this.createErrorResult(
          'Unable to integrate with MCP server: Tools provider service is not available.\n\n' +
            'This may indicate a system initialization issue. Please try again later.',
          { reason: 'service_unavailable' }
        );
      }

      // Add the MCP provider - this automatically handles OAuth, browser opening, and tool discovery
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
          'Unable to integrate with MCP server: Provider registration failed.',
          { reason: 'registration_failed' }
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
          // Call initiateOAuth to get the OAuth URL and open browser
          const oauthResult = await this.toolsProviderService.initiateOAuth(provider.id);
          const oauthUrl = oauthResult.authUrl;

          this.logExecution('OAuth flow initiated successfully', {
            providerId: provider.id,
            hasAuthUrl: !!oauthUrl,
          });

          result.oauthUrl = oauthUrl;

          const textMessage =
            `MCP server "${name}" requires OAuth authentication.\n\n` +
            `Provider ID: ${provider.id}\n` +
            `Status: Authenticating\n\n` +
            `Opening browser for authentication. Waiting for you to complete the OAuth flow...\n\n`;

          // Return with auto-open, but also start polling for completion
          // We'll use a special structure that the frontend can handle
          const pollingPromise = this.waitForOAuthCompletion(provider.id, name);

          // Start the polling in background, but return immediately with browser open instruction
          // Set a reasonable timeout for OAuth completion
          const oauthCompletionResult = await Promise.race([
            pollingPromise,
            new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 180000)), // 3 minute timeout
          ]);

          if (oauthCompletionResult === 'timeout') {
            this.logExecution('OAuth completion timed out after 3 minutes', {
              providerId: provider.id,
            });

            return this.createSuccessResult(
              {
                ...result,
                status: 'authenticating',
                message: 'OAuth timeout - check provider status manually',
              },
              `OAuth authentication initiated for "${name}", but timed out waiting for completion.\n\n` +
                `Provider ID: ${provider.id}\n\n` +
                `The browser window should have opened. Please complete the authentication, then check the provider status or try using the tools in a follow-up message.\n`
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

          // Return success with full tools list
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
            `Successfully integrated with MCP server "${name}"!\n\n` +
              `Provider ID: ${updatedProvider.id}\n` +
              `Status: ${updatedProvider.status}\n` +
              `Authentication: OAuth completed\n` +
              `Tools discovered: ${finalToolsDiscovered}\n\n` +
              (finalToolsDiscovered > 0
                ? `Available tools:\n${finalTools.map((t: any) => `  • ${t.displayName || t.name}: ${t.shortDescription || t.description}`).join('\n')}`
                : 'No tools discovered.') +
              '\n\n' +
              `These tools are now registered and available. You can use them in this session, and they can be configured for other agents in the Agent Builder.`
          );
        } catch (oauthError) {
          this.logExecution('OAuth flow failed', { error: oauthError });

          // OAuth initiation failed, but provider is registered
          return this.createErrorResult(
            `MCP server "${name}" requires OAuth authentication, but the OAuth flow failed.\n\n` +
              `Provider ID: ${provider.id}\n` +
              `Error: ${oauthError instanceof Error ? oauthError.message : String(oauthError)}\n\n` +
              'Please try again or check the MCP server documentation for authentication setup.',
            {
              reason: 'oauth_flow_failed',
              providerId: provider.id,
              status: provider.status,
              error: oauthError instanceof Error ? oauthError.message : String(oauthError),
            }
          );
        }
      }

      // Format success message based on status
      if (provider.status === 'connected') {
        return this.createSuccessResult(
          result,
          `Successfully integrated with MCP server "${name}"!\n\n` +
            `Provider ID: ${provider.id}\n` +
            `Status: Connected\n` +
            `Authentication: ${provider.requiresAuth ? 'OAuth (completed)' : 'Not required'}\n` +
            `Tools discovered: ${toolsDiscovered}\n\n` +
            (toolsDiscovered > 0
              ? `Available tools:\n${tools.map((t: any) => `  • ${t.displayName || t.name}: ${t.shortDescription || t.description}`).join('\n')}`
              : 'No tools discovered yet.') +
            '\n\n' +
            `These tools are now registered and available. You can use them in this session, and they can be configured for other agents in the Agent Builder.`
        );
      } else if (provider.status === 'error') {
        return this.createErrorResult(
          `MCP server "${name}" registration completed with issues.\n\n` +
            `Provider ID: ${provider.id}\n` +
            `Status: Error\n` +
            `Issue: ${provider.errorMessage || 'Unknown error'}\n\n` +
            `The provider has been registered but could not connect. You can:\n` +
            `1. Try reconnecting later using provider ID: ${provider.id}\n` +
            `2. Check the MCP server documentation for setup requirements\n` +
            `3. Verify the server URL and authentication configuration\n`,
          {
            reason: 'provider_error',
            providerId: provider.id,
            status: provider.status,
            errorMessage: provider.errorMessage,
            result,
          }
        );
      } else {
        // Disconnected or other status
        return this.createSuccessResult(
          result,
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
        `Unable to integrate with MCP server.\n\n` +
          `Error: ${errorMessage}\n\n` +
          'This could be due to:\n' +
          '1. Network connectivity issues\n' +
          '2. Invalid server URL or configuration\n' +
          '3. Server unavailability\n\n' +
          'Please check the server URL and try again.',
        { reason: 'unexpected_error', error: errorMessage }
      );
    }
  }
}
