import { CallToolResult } from '@aglit-ai/types';

import type { RemoteAccessChatConfig } from '../../../../remote/remote-access-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseChatBuilderTool } from '../base-chat-builder-tool';

type NormalizedChatConfig = {
  action: 'update_config';
  preferences: {
    showBrowserStream: boolean;
    showTerminalStream: boolean;
    hideToolUse: boolean;
  };
  requireApiKey: boolean;
  updatedAt: string;
  initialMessage?: string;
  customThemeCss?: string;
  remotePublicChatEnabled?: boolean;
  remotePublicChatUrl?: string;
  /** Default mode for remote chat: true = voice/avatar, false = text chat */
  defaultVoiceMode?: boolean;
};

const normalizeChatConfig = (config: RemoteAccessChatConfig): NormalizedChatConfig => {
  const preferences = config.preferences || {
    showBrowserStream: true,
    showTerminalStream: true,
    hideToolUse: false,
  };
  const normalized: NormalizedChatConfig = {
    action: 'update_config',
    preferences: {
      showBrowserStream: preferences.showBrowserStream !== false,
      showTerminalStream: preferences.showTerminalStream !== false,
      hideToolUse: preferences.hideToolUse === true,
    },
    requireApiKey: config.requireApiKey !== false,
    updatedAt: config.updatedAt,
  };

  if (typeof config.initialMessage === 'string') {
    normalized.initialMessage = config.initialMessage;
  }

  if (typeof config.customThemeCss === 'string') {
    normalized.customThemeCss = config.customThemeCss;
  }

  if (typeof config.remotePublicChatEnabled === 'boolean') {
    normalized.remotePublicChatEnabled = config.remotePublicChatEnabled;
  }

  if (typeof config.remotePublicChatUrl === 'string') {
    normalized.remotePublicChatUrl = config.remotePublicChatUrl;
  }

  if (typeof config.defaultVoiceMode === 'boolean') {
    normalized.defaultVoiceMode = config.defaultVoiceMode;
  }

  return normalized;
};

export class UpdateChatConfigTool extends BaseChatBuilderTool {
  get id(): string {
    return 'p1_system_update_chat_config';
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

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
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
      initialMessage?: string;
      customThemeCss?: string;
      defaultVoiceMode?: boolean;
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
      if (typeof args.initialMessage === 'string') {
        updates.initialMessage = args.initialMessage;
      }
    }

    if (Object.prototype.hasOwnProperty.call(args, 'customThemeCss')) {
      const cssValue = args.customThemeCss;
      if (typeof cssValue === 'string') {
        updates.customThemeCss = cssValue;
      }
    }

    if (typeof args.defaultVoiceMode === 'boolean') {
      updates.defaultVoiceMode = args.defaultVoiceMode;
    }

    if (
      !updates.preferences &&
      typeof updates.requireApiKey !== 'boolean' &&
      !Object.prototype.hasOwnProperty.call(updates, 'initialMessage') &&
      !Object.prototype.hasOwnProperty.call(updates, 'customThemeCss') &&
      typeof updates.defaultVoiceMode !== 'boolean'
    ) {
      return this.createErrorResult(
        'No updates were provided. Supply preferences, requireApiKey, initialMessage, customThemeCss, or defaultVoiceMode.'
      );
    }

    try {
      const remoteAccess = this.requireRemoteAccessService();
      const config = await remoteAccess.updateChatSettings(agentId, updates);
      const normalized = normalizeChatConfig(config);
      return this.createSuccessResult(
        normalized,
        `Updated chat configuration for agent ${agentId}.`
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to update chat configuration.'
      );
    }
  }
}
