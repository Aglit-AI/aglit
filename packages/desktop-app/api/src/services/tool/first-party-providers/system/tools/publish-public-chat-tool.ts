import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { RemoteAccessService } from '../../../../remote/remote-access-service';

/**
 * Tool to publish an agent's public chat, making it accessible via a public URL.
 * This enables remote access to the agent's chat functionality.
 */
export class PublishPublicChatTool extends BaseTool {
  constructor(private readonly remoteAccessService: RemoteAccessService) {
    super();
  }

  get id(): string {
    return 'p1_system_publish_public_chat';
  }

  get description(): string {
    return 'Publish an agent\'s public chat to make it accessible via a public URL. This enables external users to interact with the agent through a web interface. Returns the public chat URL that can be shared.';
  }

  get shortDescription(): string {
    return 'Publish agent public chat for external access.';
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
          description: 'The ID of the agent to publish. If not provided, uses the current agent context.',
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
      this.logExecution('Publishing public chat', { agentId });

      const result = await this.remoteAccessService.enableRemotePublicChat(agentId);

      return this.createSuccessResult(
        {
          agentId,
          publicChatUrl: result.publicChatUrl,
          tunnelUrl: result.tunnelUrl,
          status: 'published',
        },
        'system',
        `Public chat published successfully!\n\nURL: ${result.publicChatUrl}\n\nUsers can now access the agent's chat interface at this URL.`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logExecution('Failed to publish public chat', { agentId, error: errorMessage });
      return this.createErrorResult(`Failed to publish public chat: ${errorMessage}`, {
        windowId: 'system',
        agentId,
      });
    }
  }
}
