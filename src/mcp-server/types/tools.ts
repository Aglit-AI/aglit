import { Tool } from '@modelcontextprotocol/sdk/types.js';

export interface ToolProvider {
  id: string;
  name: string;
  description: string;
  requiresAuth: boolean;
  authProviderId?: string;
  tools: ExtendedTool[];
  initialize(): Promise<void>;
  getTools(): ExtendedTool[];
  executeTool(name: string, args: Record<string, any>, userConnection?: any): Promise<any>;
}

export interface ExtendedTool extends Tool {
  providerId: string;
  category: string;
  requiredScopes?: string[];
  rateLimit?: {
    requests: number;
    per: string; // 'minute', 'hour', 'day'
  };
}

export interface ToolExecution {
  id: string;
  toolName: string;
  providerId: string;
  userId: string;
  arguments: Record<string, any>;
  result?: any;
  error?: string;
  executedAt: Date;
  duration: number;
}

export interface ProviderCapabilities {
  supportedScopes: string[];
  rateLimits: Record<string, { requests: number; per: string }>;
  webhooks?: boolean;
  realtime?: boolean;
}