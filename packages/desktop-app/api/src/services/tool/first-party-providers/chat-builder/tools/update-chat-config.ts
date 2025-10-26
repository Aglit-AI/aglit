import { CallToolResult } from '@aglit-ai/types';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseChatBuilderTool } from '../base-chat-builder-tool';

export class UpdateChatConfigTool extends BaseChatBuilderTool {
  get id(): string {
    return '1p_chat_builder_update_chat_config';
  }

  get name(): string {
    return this.id;
  }

  get description(): string {
    return 'Update the remote chat configuration for an agent, including stream visibility, tool activity, API key requirements, initial message, and custom theme CSS.';
  }

  get shortDescription(): string {
    return 'Modify remote chat configuration for an agent';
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
          description: 'The agent ID to update.',
        },
        preferences: {
          type: 'object',
          description: 'Stream and visibility preferences to update.',
          properties: {
            showBrowserStream: { type: 'boolean' },
            showTerminalStream: { type: 'boolean' },
            hideToolUse: { type: 'boolean' },
          },
        },
        requireApiKey: {
          type: 'boolean',
          description: 'Whether the remote chat requires an API key.',
        },
        initialMessage: {
          type: 'string',
          nullable: true,
          description: 'Optional welcome message for the chat interface.',
        },
        customThemeCss: {
          type: 'string',
          nullable: true,
          description:
            'Custom CSS applied to the remote chat. Provide null or an empty string to clear the current override.',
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
          properties: {
            showBrowserStream: { type: 'boolean' },
            showTerminalStream: { type: 'boolean' },
            hideToolUse: { type: 'boolean' },
          },
        },
        requireApiKey: { type: 'boolean' },
        customThemeCss: { type: 'string', nullable: true },
        initialMessage: { type: 'string', nullable: true },
        updatedAt: { type: 'string' },
      },
      required: ['preferences', 'requireApiKey', 'customThemeCss', 'initialMessage', 'updatedAt'],
    };
  }

  async execute(args: Record<string, any>, _context?: ToolExecutionContext): Promise<CallToolResult> {
    const { agentId } = args ?? {};
    if (typeof agentId !== 'string' || agentId.trim().length === 0) {
      return this.createErrorResult('agentId is required to update chat configuration.');
    }

    const updates: {
      preferences?: {
        showBrowserStream?: boolean;
        showTerminalStream?: boolean;
        hideToolUse?: boolean;
      };
      requireApiKey?: boolean;
      initialMessage?: string | null;
      customThemeCss?: string | null;
    } = {};

    const preferences = args?.preferences;
    if (preferences && typeof preferences === 'object') {
      const preferenceUpdates: Record<string, boolean> = {};
      if (typeof preferences.showBrowserStream === 'boolean') {
        preferenceUpdates.showBrowserStream = preferences.showBrowserStream;
      }
      if (typeof preferences.showTerminalStream === 'boolean') {
        preferenceUpdates.showTerminalStream = preferences.showTerminalStream;
      }
      if (typeof preferences.hideToolUse === 'boolean') {
        preferenceUpdates.hideToolUse = preferences.hideToolUse;
      }
      if (Object.keys(preferenceUpdates).length > 0) {
        updates.preferences = preferenceUpdates;
      }
    }

    if (typeof args.requireApiKey === 'boolean') {
      updates.requireApiKey = args.requireApiKey;
    }

    if (Object.prototype.hasOwnProperty.call(args, 'initialMessage')) {
      updates.initialMessage =
        typeof args.initialMessage === 'string' ? args.initialMessage : null;
    }

    if (Object.prototype.hasOwnProperty.call(args, 'customThemeCss')) {
      const cssValue = args.customThemeCss;
      updates.customThemeCss =
        typeof cssValue === 'string' && cssValue.length > 0 ? cssValue : null;
    }

    if (
      !updates.preferences &&
      typeof updates.requireApiKey !== 'boolean' &&
      !Object.prototype.hasOwnProperty.call(updates, 'initialMessage') &&
      !Object.prototype.hasOwnProperty.call(updates, 'customThemeCss')
    ) {
      return this.createErrorResult(
        'No updates were provided. Supply preferences, requireApiKey, initialMessage, or customThemeCss.'
      );
    }

    try {
      const remoteAccess = this.requireRemoteAccessService();
      const config = await remoteAccess.updateChatSettings(agentId, updates);
      return this.createSuccessResult(
        config,
        `Updated chat configuration for agent ${agentId}.`
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to update chat configuration.'
      );
    }
  }
}
