import type { CallToolResult, P1SystemGetAgentVersionsInput } from '@aglit-ai/types';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

/**
 * Tool for getting the version history of an agent
 */
export class GetAgentVersionsTool extends BaseTool {
  constructor(private readonly agentManagementService: AgentManagementService) {
    super();
  }

  get id(): string {
    return 'p1_system_get_agent_versions';
  }

  get description(): string {
    return 'Get the version history of an agent, including all saved versions and their metadata.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description: 'The ID of the agent to get version history for',
        },
      },
      required: ['agentId'],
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
        versions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              version: { type: 'number' },
              createdAt: { type: 'string' },
              description: { type: 'string' },
            },
          },
          description: 'List of versions',
        },
        currentVersion: {
          type: 'number',
          description: 'The current/latest version number',
        },
      },
      required: ['agentId', 'versions'],
    };
  }

  async execute(
    args: P1SystemGetAgentVersionsInput,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId } = args;

    if (!agentId) {
      return {
        content: [{ type: 'text', text: 'Error: agentId is required' }],
        isError: true,
      };
    }

    try {
      const versionHistory = this.agentManagementService.getAgentVersionHistory(agentId);

      if (!versionHistory) {
        return {
          content: [{ type: 'text', text: `No version history found for agent: ${agentId}` }],
          _meta: { agentId, versions: [], currentVersion: null },
        };
      }

      const result = {
        agentId,
        versions: versionHistory.versions || [],
        currentVersion: versionHistory.currentVersion,
      };

      const versionCount = result.versions.length;

      return {
        content: [
          {
            type: 'text',
            text: `Agent ${agentId} has ${versionCount} version(s). Current version: ${result.currentVersion ?? 'N/A'}`,
          },
        ],
        _meta: result,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to get version history';
      return {
        content: [{ type: 'text', text: `Error: ${message}` }],
        isError: true,
      };
    }
  }
}
