import { CallToolResult } from '../../../shared/types/api.js';
import { Chat } from '../../../shared/types/message-types.js';
import { UserConnection } from './auth.js';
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
  ): Promise<CallToolResult>;
  initialize?(): Promise<void>;
  executeToolsWithContext(
    toolName: string, 
    args: Record<string, any>, 
    userConnection?: UserConnection, 
    chat?: Chat,
    userId?: string
  ): Promise<CallToolResult> {
    // Create the ToolExecutionContext with all required fields
    const context = chat && userId ? { 
      chat, 
      userId,
      chatId: chat.id 
    } : undefined;
    
    // Execute tool with context - no variable substitution here, frontend handles it
    return this.executeTool(toolName, args, userConnection, context);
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
