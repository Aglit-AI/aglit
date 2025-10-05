import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../../tool-provider-types';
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
          description: 'Friendly name for the MCP server (e.g., "Notion", "GitHub MCP")'
        },
        url: {
          type: 'string',
          description: 'Base URL of the MCP server (e.g., "https://mcp.notion.com")'
        },
        description: {
          type: 'string',
          description: 'Optional description of what this MCP server provides'
        },
        connectionType: {
          type: 'string',
          description: 'Connection type: "http", "sse", "streamable-http", or "stdio". Defaults to "http" if not specified.',
          enum: ['http', 'sse', 'streamable-http', 'stdio']
        }
      },
      required: ['name', 'url'] as string[]
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        providerId: { type: 'string', description: 'ID of the registered MCP provider' },
        status: { type: 'string', description: 'Connection status: connected, authenticating, disconnected, or error' },
        requiresAuth: { type: 'boolean', description: 'Whether OAuth authentication is required' },
        toolsDiscovered: { type: 'number', description: 'Number of tools discovered from the MCP server' },
        tools: { type: 'array', description: 'List of available tools from the MCP server' },
        errorMessage: { type: 'string', description: 'Error message if connection failed' }
      },
      required: ['providerId', 'status'] as string[]
    };
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const {
        name,
        url,
        description,
        connectionType = 'http'
      } = args;

      // Validate inputs
      if (!name || !url) {
        return this.createErrorResult('name and url are required');
      }

      // Validate URL format
      try {
        new URL(url);
      } catch (error) {
        return this.createErrorResult(`Invalid URL format: ${url}`);
      }

      this.logExecution('Integrating with MCP server', { name, url, connectionType });

      // Get the MCP tools provider service
      if (!this.toolsProviderService) {
        return this.createErrorResult('Tools provider service not available');
      }

      const mcpService = (this.toolsProviderService as any).mcpToolsProviderService;
      if (!mcpService) {
        return this.createErrorResult('MCP tools provider service not available');
      }

      // Add the MCP provider - this automatically handles OAuth, browser opening, and tool discovery
      this.logExecution('Adding MCP provider (OAuth will open browser if needed)', { name, url });

      const provider = await mcpService.addProvider({
        name,
        url,
        description,
        connectionType
      });

      this.logExecution('MCP provider registration completed', {
        providerId: provider.id,
        status: provider.status,
        requiresAuth: provider.requiresAuth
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
          description: t.description || t.shortDescription
        })),
        errorMessage: provider.errorMessage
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
            : 'No tools discovered yet.')
        );
      } else if (provider.status === 'authenticating') {
        return this.createSuccessResult(
          result,
          `MCP server "${name}" requires OAuth authentication.\n\n` +
          `Provider ID: ${provider.id}\n` +
          `Status: Authenticating\n\n` +
          `A browser window should have opened for authentication. ` +
          `Once you complete the OAuth flow, the provider will automatically connect and discover tools.\n\n` +
          `You can check the connection status later using the provider ID: ${provider.id}`
        );
      } else if (provider.status === 'error') {
        return this.createErrorResult(
          `Failed to connect to MCP server "${name}".\n\n` +
          `Provider ID: ${provider.id}\n` +
          `Error: ${provider.errorMessage || 'Unknown error'}\n\n` +
          `You can try reconnecting the provider later using the provider ID.`
        );
      } else {
        // Disconnected or other status
        return this.createSuccessResult(
          result,
          `MCP server "${name}" registered but not yet connected.\n\n` +
          `Provider ID: ${provider.id}\n` +
          `Status: ${provider.status}\n\n` +
          `The provider may still be initializing. Check back shortly.`
        );
      }

    } catch (error) {
      this.logExecution('MCP integration failed', { error });
      return this.createErrorResult(
        `Failed to integrate with MCP server: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}
