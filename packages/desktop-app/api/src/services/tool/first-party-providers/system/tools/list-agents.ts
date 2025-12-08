import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for listing all available agents in the system
 * Use this to discover existing agents and their capabilities
 */
export class ListAgentsTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_list_agents';
  }

  get name(): string {
    return 'p1_system_list_agents';
  }

  get description(): string {
    return 'List all available agents in the system. Use this to discover existing agents and their capabilities.';
  }

  get shortDescription(): string {
    return 'List all available agents';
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
        includeUserCreated: {
          type: 'boolean',
          description: 'Whether to include user-created agents (default: true)',
          default: true,
        },
      },
      required: [] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agents: {
          type: 'array',
          description: 'Array of agent configurations',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Agent ID' },
              name: { type: 'string', description: 'Agent name' },
              description: { type: 'string', description: 'Agent description' },
              toolIds: {
                type: 'array',
                items: { type: 'string' },
                description: 'Tool IDs available to agent',
              },
              toolIdToAgentSpecificToolContext: {
                type: 'object',
                description: 'Tool configuration overrides for each agent',
              },
            },
          },
        },
        total: { type: 'number', description: 'Total number of agents' },
      },
      required: ['agents', 'total'] as string[],
    };
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { includeUserCreated = true } = args;

      this.logExecution('Listing agents', { includeUserCreated });

      const agents = await this.agentManagementService!.getAllAgents();

      const result = {
        agents: agents,
        total: agents.length,
      };

      return this.createSuccessResult(
        result,
        'system',
        `Found ${agents.length} agents:\n\n${JSON.stringify(result, null, 2)}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to list agents: ${error}`, { windowId: 'system' });
    }
  }
}
