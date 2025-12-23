import type { CallToolResult, P1AgentInput } from '@aglit-ai/types';

// Extract preview variant from unified agent input
type PreviewInput = Extract<P1AgentInput, { action: 'preview' }>;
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

  async execute(
    args: PreviewInput,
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
        // Return full agent configs so UI can display all fields (systemPrompt, examplePhrases, etc.)
        agents,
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
