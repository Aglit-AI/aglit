import type { CallToolResult, P1SystemPublicChatInput } from '@aglit-ai/types';

import { RemoteAccessService } from '../../../../remote/remote-access-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

/**
 * Unified tool for public chat management
 * Actions: publish, unpublish
 */
export class PublicChatTool extends BaseTool {
  constructor(private readonly remoteAccessService: RemoteAccessService) {
    super();
  }

  get id(): string {
    return 'p1_system_public_chat';
  }

  get description(): string {
    return 'Manage public chat publication. Publish makes the agent accessible via a public URL, unpublish disables access.';
  }

  get shortDescription(): string {
    return 'Publish/unpublish agent public chat.';
  }

  get categories(): string[] {
    return ['System', 'Builder'];
  }

  get autoExecute(): boolean {
    return false;
  }

  async execute(
    args: P1SystemPublicChatInput,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = args.agentId || context?.agentId;

    switch (args.action) {
      case 'publish':
        return this.publish(agentId);
      case 'unpublish':
        return this.unpublish(agentId);
      default:
        return this.createErrorResult(`Unknown action: ${(args as any).action}`, {
          windowId: 'system',
        });
    }
  }

  private async publish(agentId?: string): Promise<CallToolResult> {
    if (!agentId) {
      return this.createErrorResult(
        'Agent ID is required. Provide agentId parameter or call from an agent context.',
        { windowId: 'system' }
      );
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

  private async unpublish(agentId?: string): Promise<CallToolResult> {
    if (!agentId) {
      return this.createErrorResult(
        'Agent ID is required. Provide agentId parameter or call from an agent context.',
        { windowId: 'system' }
      );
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
