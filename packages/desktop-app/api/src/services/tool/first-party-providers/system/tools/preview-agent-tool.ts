import type { CallToolResult, P1SystemPreviewAgentInput } from '@aglit-ai/types';
import { AgentSyncService } from '../../../../default/agent-sync-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

/**
 * Tool for previewing a published agent without importing it
 */
export class PreviewAgentTool extends BaseTool {
  constructor(private readonly agentSyncService: AgentSyncService) {
    super();
  }

  get id(): string {
    return 'p1_system_preview_agent';
  }

  get description(): string {
    return 'Preview a published agent from the public agent store without importing it. Returns agent details and included profiles.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        url: {
          type: 'string',
          description: 'The share URL of the agent to preview',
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
          description: 'Whether the preview was successful',
        },
        agents: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              description: { type: 'string' },
              toolIds: {
                type: 'array',
                items: { type: 'string' },
              },
            },
          },
          description: 'Preview of the agents in the package',
        },
        profiles: {
          type: 'object',
          properties: {
            browserProfiles: {
              type: 'object',
            },
            terminalProfiles: {
              type: 'object',
            },
            desktopAppProfiles: {
              type: 'object',
            },
          },
          description: 'Profiles included in the agent package',
        },
      },
      required: ['success', 'agents'],
    };
  }

  async execute(
    args: P1SystemPreviewAgentInput,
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
      const { agents, profiles } = await this.agentSyncService.previewAgent({
        url,
        ownerId,
        agentId,
      });

      const result = {
        success: true,
        agents: agents.map(agent => ({
          id: agent.id,
          name: agent.name,
          description: agent.description,
          toolIds: agent.toolIds || [],
        })),
        profiles,
      };

      const agentNames = agents.map(a => a.name || a.id).join(', ');
      const profileCounts = [
        profiles?.browserProfiles && Object.keys(profiles.browserProfiles).length
          ? `${Object.keys(profiles.browserProfiles).length} browser`
          : null,
        profiles?.terminalProfiles && Object.keys(profiles.terminalProfiles).length
          ? `${Object.keys(profiles.terminalProfiles).length} terminal`
          : null,
        profiles?.desktopAppProfiles && Object.keys(profiles.desktopAppProfiles).length
          ? `${Object.keys(profiles.desktopAppProfiles).length} desktop app`
          : null,
      ]
        .filter(Boolean)
        .join(', ');

      return {
        content: [
          {
            type: 'text',
            text: `Agent preview:\n- Agents: ${agentNames}${profileCounts ? `\n- Profiles: ${profileCounts}` : ''}`,
          },
        ],
        _meta: result,
      };
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to preview agent archive. Please try again.';
      return {
        content: [{ type: 'text', text: `Error: ${message}` }],
        isError: true,
      };
    }
  }
}
