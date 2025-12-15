import type { CallToolResult, P1SystemImportAgentInput } from '@aglit-ai/types';
import { AgentSyncService } from '../../../../default/agent-sync-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

/**
 * Tool for importing a published agent from the public API
 */
export class ImportAgentTool extends BaseTool {
  constructor(private readonly agentSyncService: AgentSyncService) {
    super();
  }

  get id(): string {
    return 'p1_system_import_agent';
  }

  get description(): string {
    return 'Import a published agent from the public agent store. Provide either a share URL or the ownerId and agentId.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        url: {
          type: 'string',
          description: 'The share URL of the agent to import',
        },
        ownerId: {
          type: 'string',
          description: 'The owner ID of the published agent (alternative to url)',
        },
        agentId: {
          type: 'string',
          description: 'The public agent ID (alternative to url)',
        },
      },
      required: [],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the import was successful',
        },
        agents: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              description: { type: 'string' },
            },
          },
          description: 'The imported agents',
        },
      },
      required: ['success', 'agents'],
    };
  }

  async execute(
    args: P1SystemImportAgentInput,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { url, ownerId, agentId } = args;

    if (!url && (!ownerId || !agentId)) {
      return {
        content: [
          { type: 'text', text: 'Error: Either url or both ownerId and agentId are required' },
        ],
        isError: true,
      };
    }

    try {
      const agents = await this.agentSyncService.downloadAgent({ url, ownerId, agentId });

      const result = {
        success: true,
        agents: agents.map(agent => ({
          id: agent.id,
          name: agent.name,
          description: agent.description,
        })),
      };

      const agentNames = agents.map(a => a.name || a.id).join(', ');

      return {
        content: [
          {
            type: 'text',
            text: `Successfully imported ${agents.length} agent(s): ${agentNames}`,
          },
        ],
        _meta: result,
      };
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to import agent archive. Please try again.';
      return {
        content: [{ type: 'text', text: `Error: ${message}` }],
        isError: true,
      };
    }
  }
}
