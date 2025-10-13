import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for integrating with MCP (Model Context Protocol) servers
 * Handles OAuth authentication, provider registration, and connection verification
 */
export class IntegrateWithMcpTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_integrate_with_mcp';
  }

  get name(): string {
    return '1p_agent_builder_integrate_with_mcp';
  }

  get description(): string {
    return 'Integrate with an MCP (Model Context Protocol) server. Automatically handles OAuth authentication (opens browser if needed), registers the provider, and discovers available tools. Use this to connect to third-party MCP servers like Notion, GitHub, or custom MCP implementations.';
  }

  get shortDescription(): string {
    return 'Connect to MCP servers with automated OAuth';
  }

  get categories(): string[] {
    return ['Integration', 'MCP', 'OAuth', 'Development'];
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
        oauthUrl: provider.pendingOAuthUrl,
      };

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
            '\n'
        );
      } else if (provider.status === 'authenticating') {
        // pendingOAuthUrl comes from MCP OAuth well-known discovery performed by the provider service
        const oauthUrl = provider.pendingOAuthUrl;

        if (!oauthUrl) {
          return this.createErrorResult(
            `MCP server "${name}" requires OAuth authentication, but no authorization URL could be discovered from its well-known endpoints.\n\n` +
              `Provider ID: ${provider.id}\n` +
              'Please verify the server exposes OAuth discovery metadata and try again.',
            {
              reason: 'oauth_discovery_failed',
              providerId: provider.id,
              status: provider.status,
            }
          );
        }

        const textMessage =
          `MCP server "${name}" requires OAuth authentication.\n\n` +
          `Provider ID: ${provider.id}\n` +
          `Status: Authenticating\n\n` +
          `A browser window should open for authentication. Once you complete the OAuth flow, the provider will automatically connect and discover tools.\n\n` +
          `You can check the connection status later using the provider ID: ${provider.id}\n`;

        // Return success with open_url content type if OAuth URL is available
        return {
          content: [
            {
              type: 'text',
              text: textMessage,
            },
            {
              type: 'open_url',
              url: oauthUrl,
              title: `Authenticate with ${name}`,
              description: 'Complete OAuth authentication to connect this MCP server',
            } as any, // Cast to any since CallToolResult uses a union type
          ],
          isError: false,
          _meta: {
            toolName: this.name,
            result: {
              ...result,
              oauthUrl,
            },
          },
        };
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
