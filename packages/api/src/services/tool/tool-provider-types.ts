import { AgentToolContext, CallToolResult, ExtendedJSONSchema, MCPTool } from '@aglit-ai/types';

/**
 * Standard tool representation returned by provider services.
 */
export type ProviderTool = MCPTool & {
  /** Provider identifier that registered the tool */
  id: string;
  providerId: string;
  /** Normalized tool name (lowercase alphanumeric). Optional for legacy providers. */
  normalizedName?: string;
  /** Human friendly display name */
  displayName?: string;
  shortDescription?: string;
  categories?: string[];
  inputSchema?: ExtendedJSONSchema;
  outputSchema?: ExtendedJSONSchema;
  requiresAuth?: boolean;
  maxTimeout?: number;
  defaultTimeout?: number;
  validateArgs?: (args: Record<string, any>) => void;
};

/**
 * Execution context forwarded to tools. Mirrors legacy tool registry context
 * so existing tools can continue to function without modification.
 */
export type ToolExecutionContext = {
  sessionId?: string;
  agentId?: string;
  toolContext?: AgentToolContext;
  streamUpdate?: (type: string, data: any) => void;
  selectedCodexAgent?: any;
  codexSessionConfig?: any;
};

export interface ToolExecutionParams {
  name: string;
  arguments: Record<string, any>;
  context?: ToolExecutionContext;
}

const NORMALIZED_PATTERN = /^[a-z0-9]+$/;

const normalizeValue = (value: string): string => {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

  if (!normalized.length) {
    throw new Error('Tool names must include at least one alphanumeric character.');
  }

  return normalized;
};

export const normalizeProviderId = (providerId: string): string => normalizeValue(providerId);

export const normalizeToolName = (name: string): string => normalizeValue(name);

export const buildToolId = (providerId: string, normalizedName: string): string => {
  if (!NORMALIZED_PATTERN.test(normalizedName)) {
    throw new Error('Normalized tool names may only contain lowercase alphanumeric characters.');
  }

  const normalizedProvider = normalizeProviderId(providerId);
  return `${normalizedProvider}:${normalizedName}`;
};

/**
 * Metadata describing an individual provider surfaced by a provider service.
 */
export type ProviderDescriptor = {
  /** Normalized provider identifier (lowercase alphanumeric) */
  id: string;
  /** Human readable provider identifier (legacy id) */
  displayName: string;
  /** Original provider identifier as registered by implementation */
  originalId: string;
  type: 'first-party' | 'local' | 'third-party' | string;
  requiresAuth?: boolean;
  metadata?: Record<string, any>;
};

/**
 * Contract implemented by services that manage one or more tool providers.
 */
export interface ToolProviderAdapter {
  getProviderDescriptors(): Promise<ProviderDescriptor[]>;
  listTools(): Promise<ProviderTool[]>;
  executeTool(providerId: string, toolName: string, args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult>;
  getOAuthProviderIdForTool?(toolName: string): string | undefined;
}
