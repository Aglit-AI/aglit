import { CallToolResult } from '../api';
import { Chat } from '../message-types';
import { UserConnection } from './auth';
import { AgentToolContext } from '../agent-types';

export interface ToolExecutionContext {
  userId: string;
  chatId?: string;
  chat?: any; // The actual chat object with contextVariables and contextVectorSets
  agentId?: string; // The agent ID for context-specific tool execution
  toolContext?: AgentToolContext; // Tool-specific configuration overrides including security settings
  streamUpdate?: (type: string, data: any) => void;
  // Codex-specific properties
  selectedCodexAgent?: any; // Currently selected Codex agent configuration
  codexSessionConfig?: any; // Codex session configuration
}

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
