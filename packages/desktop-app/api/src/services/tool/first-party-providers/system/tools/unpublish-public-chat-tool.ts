import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { RemoteAccessService } from '../../../../remote/remote-access-service';

/**
 * Tool to unpublish an agent's public chat, disabling external access.
 */
export class UnpublishPublicChatTool extends BaseTool {
  constructor(private readonly remoteAccessService: RemoteAccessService) {
    super();
  }

  get id(): string {
    return 'p1_system_unpublish_public_chat';
  }

  get description(): string {
    return 'Unpublish an agent\'s public chat to disable external access. The public URL will no longer work after unpublishing.';
  }

  get shortDescription(): string {
    return 'Unpublish agent public chat to disable external access.';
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
          description: 'The ID of the agent to unpublish. If not provided, uses the current agent context.',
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
      return this.createErrorResult('Agent ID is required. Provide agentId parameter or call from an agent context.', {
        windowId: 'system',
      });
    }

    try {
      this.logExecution('Unpublishing public chat', { agentId });

      await this.remoteAccessService.disableRemotePublicChat(agentId);

      return this.createSuccessResult(
        {
          agentId,
          status: 'unpublished',
        },
        'system',
        `Public chat unpublished successfully. The agent is no longer accessible via the public URL.`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logExecution('Failed to unpublish public chat', { agentId, error: errorMessage });
      return this.createErrorResult(`Failed to unpublish public chat: ${errorMessage}`, {
        windowId: 'system',
        agentId,
      });
    }
  }
}
