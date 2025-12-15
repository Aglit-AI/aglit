import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { AgentSyncService } from '../../../../default/agent-sync-service';

/**
 * Tool to publish a local agent as a shareable package.
 * This creates a downloadable ZIP archive that other users can import.
 */
export class PublishLocalAgentTool extends BaseTool {
  constructor(private readonly agentSyncService: AgentSyncService) {
    super();
  }

  get id(): string {
    return 'p1_system_publish_local_agent';
  }

  get description(): string {
    return 'Publish an agent as a shareable package. This creates a downloadable archive containing the agent configuration, tools, and profiles that other users can import into their own installation. Returns a share URL that can be distributed.';
  }

  get shortDescription(): string {
    return 'Publish agent as a shareable package for others to import.';
  }

  get categories(): string[] {
    return ['System', 'Builder'];
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description:
            'The ID of the agent to publish. If not provided, uses the current agent context.',
        },
      },
      required: [],
    };
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = (args.agentId as string) || context?.agentId;

    if (!agentId) {
      return this.createErrorResult(
        'Agent ID is required. Provide agentId parameter or call from an agent context.',
        {
          windowId: 'system',
        }
      );
    }

    try {
      this.logExecution('Publishing local agent', { agentId });

      const result = await this.agentSyncService.uploadAgent(agentId);

      return this.createSuccessResult(
        {
          agentId: result.localAgentId,
          publicAgentId: result.publicAgentId,
          shareUrl: result.shareUrl,
          pageUrl: result.pageUrl,
          status: 'published',
        },
        'system',
        `Agent published successfully!\n\nShare URL: ${result.shareUrl}\n\nOthers can use this URL to import the agent into their installation.`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logExecution('Failed to publish local agent', { agentId, error: errorMessage });
      return this.createErrorResult(`Failed to publish local agent: ${errorMessage}`, {
        windowId: 'system',
        agentId,
      });
    }
  }
}
