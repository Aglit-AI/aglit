import type { CallToolResult, P1ChatInput } from '@aglit-ai/types';

import { RemoteAccessService } from '../../../../remote/remote-access-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

// Extract public chat variant types from P1ChatInput
type PublishInput = Extract<P1ChatInput, { action: 'publish' }>;
type UnpublishInput = Extract<P1ChatInput, { action: 'unpublish' }>;
type PublicChatInput = PublishInput | UnpublishInput;

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

/**
 * Unified tool for public chat management
 * Actions: publish, unpublish
 */
export class PublicChatTool extends BaseTool {
  constructor(private readonly remoteAccessService: RemoteAccessService) {
    super();
  }

  get id(): string {
    return 'p1_chat';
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
    args: PublicChatInput,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = args.agentId || context?.agentId;

    const action = args.action;

    // Exhaustive switch ensures all actions are handled
    switch (action) {
      case 'publish':
        return this.publish(agentId);
      case 'unpublish':
        return this.unpublish(agentId);
      default: {
        // TypeScript will error here if any action is not handled
        const _exhaustiveCheck: never = action;
        return assertNever(_exhaustiveCheck);
      }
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
      const publicKey = await this.remoteAccessService.getAppPublicKey();

      return this.createSuccessResult(
        {
          agentId,
          action: 'publish',
          subdomain: result.subdomainHash,
          domain: result.domain,
          publicKey,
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
          action: 'unpublish',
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
