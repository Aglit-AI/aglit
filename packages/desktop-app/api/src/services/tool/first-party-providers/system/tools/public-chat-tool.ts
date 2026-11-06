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

  async execute(args: PublicChatInput, context?: ToolExecutionContext): Promise<CallToolResult> {
    const employeeId = args.employee_id || context?.employeeId;

    const action = args.action;

    // Exhaustive switch ensures all actions are handled
    switch (action) {
      case 'publish':
        return this.publish(employeeId);
      case 'unpublish':
        return this.unpublish(employeeId);
      default: {
        // TypeScript will error here if any action is not handled
        const _exhaustiveCheck: never = action;
        return assertNever(_exhaustiveCheck);
      }
    }
  }

  private async publish(employeeId?: string): Promise<CallToolResult> {
    if (!employeeId) {
      return this.createErrorResult(
        'Agent ID is required. Provide employee_id or call from an agent context.',
        { windowId: 'system' }
      );
    }

    try {
      this.logExecution('Publishing public chat', { employeeId });

      const result = await this.remoteAccessService.enableRemotePublicChat(employeeId);
      const publicKey = await this.remoteAccessService.getAppPublicKey();

      return this.createSuccessResult(
        {
          employeeId,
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
      this.logExecution('Failed to publish public chat', { employeeId, error: errorMessage });
      return this.createErrorResult(`Failed to publish public chat: ${errorMessage}`, {
        windowId: 'system',
        employeeId,
      });
    }
  }

  private async unpublish(employeeId?: string): Promise<CallToolResult> {
    if (!employeeId) {
      return this.createErrorResult(
        'Agent ID is required. Provide employeeId parameter or call from an agent context.',
        { windowId: 'system' }
      );
    }

    try {
      this.logExecution('Unpublishing public chat', { employeeId });

      await this.remoteAccessService.disableRemotePublicChat(employeeId);

      return this.createSuccessResult(
        {
          employeeId,
          action: 'unpublish',
          status: 'unpublished',
        },
        'system',
        `Public chat unpublished successfully. The agent is no longer accessible via the public URL.`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logExecution('Failed to unpublish public chat', { employeeId, error: errorMessage });
      return this.createErrorResult(`Failed to unpublish public chat: ${errorMessage}`, {
        windowId: 'system',
        employeeId,
      });
    }
  }
}
