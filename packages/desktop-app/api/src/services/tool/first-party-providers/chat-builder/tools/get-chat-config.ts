import { CallToolResult } from '@aglit-ai/types';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseChatBuilderTool } from '../base-chat-builder-tool';

export class GetChatConfigTool extends BaseChatBuilderTool {
  get id(): string {
    return 'p1_chat_builder_get_chat_config';
  }

  get name(): string {
    return this.id;
  }

  get description(): string {
    return 'Retrieve the current remote chat configuration for a specific agent, including stream preferences, authentication requirements, and any custom theme CSS.';
  }

  get shortDescription(): string {
    return 'Fetch remote chat configuration for an agent';
  }

  get providerId(): string {
    return 'chat-builder';
  }

  get inputSchema() {
    return {
      type: 'object',
      properties: {
        agentId: {
          type: 'string',
          description: 'The agent ID to inspect.',
        },
      },
      required: ['agentId'],
    };
  }

  get outputSchema() {
    return {
      type: 'object',
      properties: {
        preferences: {
          type: 'object',
          description: 'Stream visibility preferences.',
          properties: {
            showBrowserStream: { type: 'boolean' },
            showTerminalStream: { type: 'boolean' },
            hideToolUse: { type: 'boolean' },
          },
        },
        requireApiKey: { type: 'boolean' },
        customThemeCss: {
          type: 'string',
          nullable: true,
          description: 'Custom CSS applied to the remote chat, if any.',
        },
        initialMessage: {
          type: 'string',
          nullable: true,
          description: 'Optional welcome/initial message for the chat interface.',
        },
        updatedAt: { type: 'string', description: 'Timestamp of last update.' },
      },
      required: ['preferences', 'requireApiKey', 'customThemeCss', 'initialMessage', 'updatedAt'],
    };
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId } = args ?? {};
    if (typeof agentId !== 'string' || agentId.trim().length === 0) {
      return this.createErrorResult('agentId is required to fetch chat configuration.');
    }

    try {
      const remoteAccess = this.requireRemoteAccessService();
      const config = await remoteAccess.getChatConfig(agentId);
      return this.createSuccessResult(
        config,
        `Chat configuration for agent ${agentId}:\n\n${JSON.stringify(config, null, 2)}`
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to retrieve chat configuration.'
      );
    }
  }
}
