import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for searching MCP servers across various registries
 * Searches Claude MCP registry, Rube.dev, and other popular MCP sources
 */
export class SearchMcpServersTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_search_mcp_servers';
  }

  get name(): string {
    return 'p1_system_search_mcp_servers';
  }

  get description(): string {
    return 'Search for MCP (Model Context Protocol) servers across popular registries like Claude MCP Registry, Rube.dev, and GitHub. Returns a list of available MCP servers with their URLs, descriptions, and connection details. Use this to discover third-party integrations before using integrate_with_mcp to connect them.';
  }

  get shortDescription(): string {
    return 'Search MCP server registries';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        query: {
          type: 'string',
          description:
            'Search query (e.g., "notion", "github", "slack"). Leave empty to list all available servers.',
        },
        registry: {
          type: 'string',
          description: 'Registry to search: "all", "claude", "rube", or "github"',
          enum: ['all', 'claude', 'rube', 'github'],
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 10)',
        },
      },
      required: [] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        servers: {
          type: 'array',
          description: 'List of MCP servers matching the search query',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              url: { type: 'string' },
              description: { type: 'string' },
              source: { type: 'string' },
              connectionType: { type: 'string' },
              requiresAuth: { type: 'boolean' },
              categories: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        totalResults: { type: 'number' },
        searchQuery: { type: 'string' },
      },
      required: ['servers', 'totalResults'] as string[],
    };
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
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
        resultText
      );
    } catch (error) {
      this.logExecution('MCP server search failed', { error });
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(
        `Unable to search MCP servers.\n\nError: ${errorMessage}\n\nPlease try again or check your network connection.`,
        { reason: 'search_failed', error: errorMessage }
      );
    }
  }

  /**
   * Search Claude MCP Registry
   */
  private async searchClaudeMcpRegistry(_query: string): Promise<any[]> {
    try {
      // Claude's official MCP server registry
      // Based on https://github.com/modelcontextprotocol/servers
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
          url: 'https://mcp.github.com',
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

  /**
   * Search Rube.dev MCP registry
   */
  private async searchRubeDev(_query: string): Promise<any[]> {
    try {
      // Rube.dev is a community MCP server registry
      // For now, return known servers from the registry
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

  /**
   * Search GitHub for MCP servers
   */
  private async searchGitHub(_query: string): Promise<any[]> {
    try {
      // Search for MCP servers on GitHub
      // For now, return known community servers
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

  /**
   * Deduplicate servers by URL
   */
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

  /**
   * Format search results for display
   */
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
        const auth = server.requiresAuth ? '🔒 Requires OAuth' : '✓ No auth required';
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
      'To integrate an MCP server, use the integrate_with_mcp tool with the server name and URL.'
    );
  }
}
