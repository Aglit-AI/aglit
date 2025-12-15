import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { AgentSyncService } from '../../../../default/agent-sync-service';

/**
 * Tool to unpublish a local agent, removing its shareable package from the store.
 */
export class UnpublishLocalAgentTool extends BaseTool {
  constructor(private readonly agentSyncService: AgentSyncService) {
    super();
  }

  get id(): string {
    return 'p1_system_unpublish_local_agent';
  }

  get description(): string {
    return 'Unpublish a previously published local agent, removing it from the store. This deletes the shareable archive and makes the share URL inactive. Requires the publicAgentId that was returned when the agent was published.';
  }

  get shortDescription(): string {
    return 'Unpublish agent and remove from store.';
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
          description: 'The local agent ID. If not provided, uses the current agent context.',
        },
        publicAgentId: {
          type: 'string',
          description:
            'The public agent ID that was returned when the agent was published. This is required to identify which published agent to remove.',
        },
      },
      required: ['publicAgentId'],
    };
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = (args.agentId as string) || context?.agentId;
    const publicAgentId = args.publicAgentId as string;

    if (!publicAgentId) {
      return this.createErrorResult(
        'publicAgentId is required. This is the ID returned when the agent was published.',
        {
          windowId: 'system',
        }
      );
    }

    try {
      this.logExecution('Unpublishing local agent', { agentId, publicAgentId });

      await this.agentSyncService.deletePublishedAgent(publicAgentId);

      return this.createSuccessResult(
        {
          agentId: agentId || publicAgentId,
          publicAgentId,
          status: 'unpublished',
        },
        'system',
        `Agent unpublished successfully. The share URL is no longer active.`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logExecution('Failed to unpublish local agent', {
        agentId,
        publicAgentId,
        error: errorMessage,
      });
      return this.createErrorResult(`Failed to unpublish local agent: ${errorMessage}`, {
        windowId: 'system',
        agentId,
        publicAgentId,
      });
    }
  }
}
