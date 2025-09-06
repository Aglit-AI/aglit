import { ToolExecutionResponse } from '../../../shared/types/api.js';
import { Chat } from '../../../shared/types/message-types.js';
import { UserConnection } from './auth.js';
import { ContextMiddleware } from '../middleware/context-middleware.js';
import { ToolExecutionContext } from '../tool-registry.js';

export interface ExtendedTool {
  id: string;
  name: string;
  description: string;
  category: string;
  providerId: string;
  requiresAuth: boolean;
  inputSchema?: ToolInputSchema;
  outputSchema?: ToolOutputSchema;
}

export interface ToolInputSchema {
  type: 'object';
  properties: Record<string, ToolProperty>;
  required?: string[];
}

export interface ToolProperty {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  description?: string;
  enum?: any[];
  items?: ToolProperty;
  properties?: Record<string, ToolProperty>;
}

export interface ToolOutputSchema {
  type: 'object';
  properties: Record<string, ToolProperty>;
}

export abstract class ToolProvider {
  abstract name: string;
  abstract requiresAuth: boolean;
  authProviderId?: string;
  abstract getTools(): ExtendedTool[];
  abstract executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: UserConnection,
    context?: ToolExecutionContext
  ): Promise<ToolExecutionResponse>;
  initialize?(): Promise<void>;
  executeToolsWithContext(
    toolName: string, 
    args: Record<string, any>, 
    userConnection?: UserConnection, 
    chat?: Chat,
    contextMiddleware?: ContextMiddleware,
    userId?: string
  ): Promise<ToolExecutionResponse> {
    // Create the ToolExecutionContext with all required fields
    const context = chat && contextMiddleware && userId ? { 
      chat, 
      contextMiddleware, 
      userId,
      chatId: chat.id 
    } : undefined;
    
    // If we have both chat and context middleware, perform variable substitution on arguments
    if (chat && contextMiddleware) {
      const substitutedArgs = this.substituteVariablesInArgs(args, chat, contextMiddleware);
      console.log(`🔧 [TOOL CONTEXT] Variable substitution for ${toolName}:`, {
        originalArgsString: JSON.stringify(args),
        substitutedArgsString: JSON.stringify(substitutedArgs),
        hasVariables: JSON.stringify(args).includes('${')
      });
      return this.executeTool(toolName, substitutedArgs, userConnection, context);
    }
    
    // Fallback to original method with context
    return this.executeTool(toolName, args, userConnection, context);
  }

  /**
   * Recursively substitute variables in tool arguments
   * Looks for ${VAR_X} patterns and replaces them with actual values from context
   */
  private substituteVariablesInArgs(
    args: Record<string, any>, 
    chat: Chat, 
    contextMiddleware: ContextMiddleware
  ): Record<string, any> {
    const result: Record<string, any> = {};
    
    for (const [key, value] of Object.entries(args)) {
      if (typeof value === 'string') {
        // Replace variables in string values
        result[key] = contextMiddleware.substituteVariables(value, chat);
      } else if (typeof value === 'object' && value !== null) {
        if (Array.isArray(value)) {
          // Handle arrays
          result[key] = value.map(item => {
            if (typeof item === 'string') {
              return contextMiddleware.substituteVariables(item, chat);
            } else if (typeof item === 'object' && item !== null) {
              return this.substituteVariablesInArgs(item, chat, contextMiddleware);
            }
            return item;
          });
        } else {
          // Handle nested objects
          result[key] = this.substituteVariablesInArgs(value, chat, contextMiddleware);
        }
      } else {
        // Keep non-string, non-object values as-is
        result[key] = value;
      }
    }
    
    return result;
  }
}

export interface ToolExecutionRequest {
  toolName: string;
  arguments: Record<string, any>;
  userId: string;
  agentId?: string;
  provider?: string;
}

export interface ToolExecution {
  id: string;
  toolName: string;
  userId: string;
  arguments: Record<string, any>;
  status: 'running' | 'completed' | 'failed';
  startedAt: Date;
  completedAt?: Date;
  result?: any;
  error?: string;
  metadata: Record<string, any>;
}
