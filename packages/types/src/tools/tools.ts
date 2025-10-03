import { CallToolResult } from '../api';
import { UserConnection } from './auth';

export interface ExtendedTool {
  id: string;
  name: string;
  description: string;
  categories: string[];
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
    context?: Record<string, any>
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
