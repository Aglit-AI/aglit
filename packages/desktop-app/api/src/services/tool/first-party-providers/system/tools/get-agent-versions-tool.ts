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
