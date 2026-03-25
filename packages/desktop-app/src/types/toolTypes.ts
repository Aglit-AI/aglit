import { ExtendedJSONSchema, JSONRPCResponse } from '@aglit-ai/types';

// MCP Connection interface
export interface MCPConnection {
  id: string;
  providerId: string;
  providerName: string;
  createdAt: string;
  updatedAt: string;
}

// MCP Tool interface
export interface MCPTool {
  id: string;
  name: string;
  displayName?: string;
  humanReadableName?: string;
  description: string;
  shortDescription?: string;
  providerId?: string;
  category?: string;
  categories?: string[];
  tags?: string[];
  requiredScopes?: string[];
  inputSchema?: ExtendedJSONSchema | null;
  outputSchema?: ExtendedJSONSchema | null;
  appId?: string;
  website?: string;
  appIcon?: string;
  icon?: string;
  metadata?: Record<string, unknown>;
  security?: Record<string, unknown>;
  isDefault?: boolean;
  requiresAuth?: boolean;
  isReadOnly?: boolean | string[];
  sampleUtterances?: string[];
  examplePhrases?: Array<string | { phrase: string; description?: string }>;
}

// MCP Provider interface
export interface MCPProvider {
  id: string;
  name: string;
  scopes: string[];
}

// Re-export for backward compatibility with MCP types
export type ToolExecutionResult = JSONRPCResponse;
export type ToolExecutionSuccess = JSONRPCResponse;
export type ToolExecutionError = JSONRPCResponse;
