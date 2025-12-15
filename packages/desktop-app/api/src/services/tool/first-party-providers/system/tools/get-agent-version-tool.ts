import type { CallToolResult, P1SystemGetAgentVersionInput } from '@aglit-ai/types';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

/**
 * Tool for getting a specific version of an agent
 */
export class GetAgentVersionTool extends BaseTool {
  constructor(private readonly agentManagementService: AgentManagementService) {
    super();
  }

  get id(): string {
    return 'p1_system_get_agent_version';
  }

  get description(): string {
    return 'Get a specific version of an agent configuration.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description: 'The ID of the agent',
        },
        versionId: {
          type: 'number',
          description: 'The version number to retrieve',
        },
      },
      required: ['agentId', 'versionId'],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description: 'The agent ID',
        },
        version: {
          type: 'number',
          description: 'The version number',
        },
        agent: {
          type: 'object',
          description: 'The agent configuration at this version',
        },
        found: {
          type: 'boolean',
          description: 'Whether the version was found',
        },
      },
      required: ['agentId', 'found'],
    };
  }

  async execute(
    args: P1SystemGetAgentVersionInput,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId, versionId } = args;

    if (!agentId) {
      return {
        content: [{ type: 'text', text: 'Error: agentId is required' }],
        isError: true,
      };
    }

    if (versionId === undefined || versionId === null) {
      return {
        content: [{ type: 'text', text: 'Error: versionId is required' }],
        isError: true,
      };
    }

    try {
      const agentVersion = this.agentManagementService.getAgentVersion(agentId, versionId);

      if (!agentVersion) {
        return {
          content: [{ type: 'text', text: `Version ${versionId} not found for agent: ${agentId}` }],
          _meta: { agentId, version: versionId, found: false },
        };
      }

      const result = {
        agentId,
        version: versionId,
        agent: agentVersion,
        found: true,
      };

      return {
        content: [
          {
            type: 'text',
            text: `Retrieved version ${versionId} of agent ${agentId}: ${agentVersion.name || 'Unnamed'}`,
          },
        ],
        _meta: result,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to get agent version';
      return {
        content: [{ type: 'text', text: `Error: ${message}` }],
        isError: true,
      };
    }
  }
}
