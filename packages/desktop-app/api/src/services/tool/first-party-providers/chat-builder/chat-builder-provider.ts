import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';

import { RemoteAccessService } from '../../../remote/remote-access-service';
import {
  FirstPartyToolProvider,
  RegisteredTool,
} from '../../first-party-tools-provider-service';
import { ProviderTool, ToolExecutionContext, deriveProviderMetadata } from '../../tool-provider-types';
import { BaseChatBuilderTool } from './base-chat-builder-tool';
import * as logger from '../../../../utils/mcp-logger';
import { GetChatConfigTool } from './tools/get-chat-config';
import { UpdateChatConfigTool } from './tools/update-chat-config';

const ensureObjectSchema = (schema?: ExtendedJSONSchema): ExtendedJSONSchema & { type: 'object' } => {
  const normalized: ExtendedJSONSchema = {
    ...(schema ?? {}),
    type: 'object',
  };

  if (!normalized.properties) {
    normalized.properties = {};
  }

  return normalized as ExtendedJSONSchema & { type: 'object' };
};

@injectable()
export class ChatBuilderProvider implements FirstPartyToolProvider {
  name = 'ChatBuilder';
  requiresAuth = false;

  private tools = new Map<string, BaseChatBuilderTool>();

  constructor(
    @inject('RemoteAccessService') private readonly remoteAccessService?: RemoteAccessService
  ) {
    this.registerTools([GetChatConfigTool, UpdateChatConfigTool]);
  }

  private registerTools(toolClasses: Array<new () => BaseChatBuilderTool>) {
    for (const ToolClass of toolClasses) {
      try {
        const tool = new ToolClass();
        tool.setDependencies(this.remoteAccessService);
        this.tools.set(tool.id, tool);
        // Allow lookup by name as well
        this.tools.set(tool.name, tool);
      } catch (error) {
        console.error(`❌ [ChatBuilderProvider] Failed to register tool ${ToolClass.name}:`, error);
        throw error;
      }
    }

    logger.log(`🎨 [ChatBuilderProvider] Initialized with ${this.tools.size / 2} tools`);
  }

  getTools(): ProviderTool[] {
    const uniqueTools = Array.from(
      new Map(
        Array.from(this.tools.values()).map(tool => [tool.id, tool])
      ).values()
    );

    return uniqueTools.map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      return {
        id: tool.id,
        name: tool.id,
        displayName: tool.displayName,
        description: tool.description,
        shortDescription:
          typeof (tool as any).shortDescription === 'string'
            ? (tool as any).shortDescription
            : tool.description,
        categories: ['System', 'Chat Builder'],
        providerId: `${providerType}_${providerName}`,
        providerType,
        providerName,
        requiresAuth: false,
        inputSchema: ensureObjectSchema(tool.inputSchema),
        outputSchema: tool.outputSchema ? ensureObjectSchema(tool.outputSchema) : undefined,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    _userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const tool = this.tools.get(toolName);
    if (!tool) {
      return {
        content: [
          {
            type: 'text',
            text: `Unknown chat builder tool: ${toolName}`,
          },
        ],
        isError: true,
        _meta: {
          toolName,
        },
      };
    }

    tool.setDependencies(this.remoteAccessService);

    try {
      tool.validateArgs(args);
    } catch (validationError) {
      return {
        content: [
          {
            type: 'text',
            text:
              validationError instanceof Error
                ? validationError.message
                : `Invalid arguments: ${validationError}`,
          },
        ],
        isError: true,
        _meta: {
          toolName,
        },
      };
    }

    return tool.execute(args, context);
  }
}
