import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for getting detailed information about a specific agent by ID
 * Use this to understand agent capabilities and configuration
 */
export class GetAgentTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_get_agent';
  }

  get name(): string {
    return 'p1_system_get_agent';
  }

  get description(): string {
    return 'Get detailed information about a specific agent by ID. Use this to understand agent capabilities and configuration.';
  }

  get shortDescription(): string {
    return 'Get agent details and configuration';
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
        agentId: {
          type: 'string',
          description: 'ID of the agent to retrieve',
        },
      },
      required: ['agentId'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agent: {
          type: 'object',
          description: 'Detailed agent configuration',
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
              description:
                'Tool configuration overrides for this agent including descriptions, auto execute, and security settings',
            },
          },
        },
        found: { type: 'boolean', description: 'Whether the agent was found' },
      },
      required: ['agent', 'found'] as string[],
    };
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { agentId } = args;

      if (!agentId) {
        return this.createErrorResult('agentId is required', { windowId: 'system' });
      }

      this.logExecution('Getting agent', { agentId });

      const agent = await this.agentManagementService!.getAgent(agentId);

      const result = {
        agent: agent,
        found: !!agent,
      };

      if (!agent) {
        return this.createErrorResult(`Agent not found: ${agentId}`, {
          windowId: 'system',
          toolName: 'get_agent',
          result,
        });
      }

      return this.createSuccessResult(
        result,
        'system',
        `Agent details:\n\n${JSON.stringify(result, null, 2)}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to get agent: ${error}`, { windowId: 'system' });
    }
  }
}
