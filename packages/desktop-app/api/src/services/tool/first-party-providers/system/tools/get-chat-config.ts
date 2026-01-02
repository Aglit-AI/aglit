import { CallToolResult } from '@aglit-ai/types';

import type { RemoteAccessChatConfig } from '../../../../remote/remote-access-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseChatBuilderTool } from '../base-chat-builder-tool';

type NormalizedChatConfig = {
  action: 'get_config';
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
    action: 'get_config',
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

export class GetChatConfigTool extends BaseChatBuilderTool {
  get id(): string {
    return 'p1_system_get_chat_config';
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
      const normalized = normalizeChatConfig(config);
      return this.createSuccessResult(
        normalized,
        `Chat configuration for agent ${agentId}:\n\n${JSON.stringify(normalized, null, 2)}`
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to retrieve chat configuration.'
      );
    }
  }
}
