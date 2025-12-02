import { AgentToolContext, CallToolResult, ExtendedJSONSchema, MCPTool } from '@aglit-ai/types';

/**
 * Standard tool representation returned by provider services.
 */
export type ProviderTool = MCPTool & {
  /** Provider identifier that registered the tool */
  id: string;
  providerId: string;
  providerName: string;
  providerType: string;
  normalizedName?: string;
  /** Normalized tool name (lowercase alphanumeric)./
  name?: string;
  /** Human friendly display name */
  displayName?: string;
  shortDescription?: string;
  categories?: string[];
  inputSchema?: ExtendedJSONSchema;
  outputSchema?: ExtendedJSONSchema;
  browserStreamLabel?: string;
  requiresAuth?: boolean;
  autoExecute?: boolean;
  maxTimeout?: number;
  defaultTimeout?: number;
  validateArgs?: (args: Record<string, any>) => void;
  /** macOS desktop app name for desktop streaming (e.g., "Mail", "Calendar") */
  desktopApp?: string;
  security?: {
    browserProfileId?: string;
    terminalProfileId?: string;
  };
};

/**
 * Execution context forwarded to tools. Mirrors the original tool registry context
 * so existing tools can continue to function without modification.
 */
export type ToolExecutionContext = {
  sessionId?: string;
  terminalId?: string;
  browserId?: string;
  agentId?: string;
  toolContext?: AgentToolContext;
  streamUpdate?: (type: string, data: any) => void;
  selectedCodexAgent?: any;
  codexSessionConfig?: any;
  /** Optional timeout (ms) for tooling that supports early cancellation */
  timeoutMs?: number;
  /** Optional abort signal for cooperative cancellation */
  abortSignal?: AbortSignal;
  /** Human-readable display name of the tool being executed */
  toolDisplayName?: string;
  /** Tool ID being executed */
  toolId?: string;
};

export interface ToolExecutionParams {
  name: string;
  arguments: Record<string, any>;
  context?: ToolExecutionContext;
}

const NORMALIZED_PATTERN = /^[a-z0-9_]+$/;
const PROVIDER_ID_PATTERN = /^[a-z0-9]+$/;
const MAX_TOOL_ID_LENGTH = 50;

const normalizeValue = (value: string): string => {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_') // Replace multiple underscores with single
    .replace(/^_|_$/g, ''); // Remove leading/trailing underscores

  if (!normalized.length) {
    throw new Error('Tool names must include at least one alphanumeric character.');
  }

  return normalized;
};

/**
 * Normalize provider ID by removing all non-alphanumeric characters.
 * Provider IDs cannot contain underscores or hyphens to ensure clean separation in tool IDs.
 */
export const normalizeProviderId = (providerId: string): string => {
  const normalized = providerId.toLowerCase().replace(/[^a-z0-9]/g, ''); // Remove all non-alphanumeric characters

  if (!normalized.length) {
    throw new Error('Provider IDs must include at least one alphanumeric character.');
  }

  if (!PROVIDER_ID_PATTERN.test(normalized)) {
    throw new Error(
      'Provider IDs must only contain lowercase alphanumeric characters (no underscores or hyphens).'
    );
  }

  return normalized;
};

export const normalizeToolName = (name: string): string => normalizeValue(name);

/**
 * Build a tool ID with the new naming scheme:
 * - p1_<provider_id>_<tool_name> for first-party tools
 * - local_<tool_name> for custom/local tools
 * - p3_<provider>_<tool_name> for third-party MCP tools
 *
 * @param providerId - The provider identifier (e.g., 'browser', 'apple', 'google-workspace')
 * @param normalizedName - The normalized tool name
 * @param firstPartyProviderId - Optional: For first-party tools, the actual provider name (not 'p1')
 */
export const buildToolId = (
  providerId: string,
  normalizedName: string,
  firstPartyProviderId?: string
): string => {
  if (!NORMALIZED_PATTERN.test(normalizedName)) {
    throw new Error('Normalized tool names may only contain lowercase alphanumeric characters.');
  }

  const normalizedProvider = normalizeProviderId(providerId);

  // Detect provider type and use appropriate prefix
  let toolId: string;
  if (normalizedProvider === 'p1') {
    if (!firstPartyProviderId) {
      throw new Error(
        'First-party tools must include a provider ID (e.g., browser, apple, system)'
      );
    }
    const normalizedFirstPartyProvider = normalizeProviderId(firstPartyProviderId);
    toolId = `p1_${normalizedFirstPartyProvider}_${normalizedName}`;
  } else if (normalizedProvider === 'local') {
    toolId = `local_${normalizedName}`;
  } else {
    // Third-party MCP tools: extract clean provider name from mcp__ prefix if present
    const cleanProvider = normalizedProvider.startsWith('mcp')
      ? normalizedProvider.substring(3)
      : normalizedProvider;
    toolId = `p3_${cleanProvider}_${normalizedName}`;
  }

  if (toolId.length > MAX_TOOL_ID_LENGTH) {
    throw new Error(
      `Tool ID "${toolId}" exceeds maximum length of ${MAX_TOOL_ID_LENGTH} characters. ` +
        'Please choose a shorter provider or tool name.'
    );
  }

  return toolId;
};

/**
 * Parse a tool ID to extract provider and tool name information
 * Returns { prefix, providerId, toolName, originalId }
 *
 * For 1p tools:
 *   - providerId is always 'p1' (the unified first-party provider)
 *   - originalId contains the actual provider name (apple, browser, system, etc.) for routing
 */
export const parseToolId = (
  toolId: string
): {
  prefix: 'p1' | 'local' | 'p3';
  providerId: string;
  toolName: string;
  originalId: string;
} => {
  if (toolId.startsWith('p1_')) {
    // Format: p1_<provider_id>_<tool_name>
    const parts = toolId.substring(3).split('_');
    if (parts.length < 2) {
      throw new Error(
        `Invalid 1p tool ID format: ${toolId}. Expected format: p1_<provider_id>_<tool_name>`
      );
    }
    const actualProvider = parts[0]; // e.g., 'apple', 'browser', 'system'
    const toolName = parts.slice(1).join('_');
    return {
      prefix: 'p1',
      providerId: 'p1', // All first-party tools use the unified 'p1' provider
      toolName,
      originalId: actualProvider, // Store actual provider name for routing within first-party service
    };
  } else if (toolId.startsWith('local_')) {
    const toolName = toolId.substring(6);
    return {
      prefix: 'local',
      providerId: 'local',
      toolName,
      originalId: 'local',
    };
  } else if (toolId.startsWith('p3_')) {
    // Format: p3_<provider>_<tool_name>
    const parts = toolId.substring(3).split('_');
    if (parts.length < 2) {
      throw new Error(`Invalid 3p tool ID format: ${toolId}`);
    }
    const providerId = parts[0];
    const toolName = parts.slice(1).join('_');
    return {
      prefix: 'p3',
      providerId: `p3_${providerId}`,
      toolName,
      originalId: `p3_${providerId}`,
    };
  }

  throw new Error(`Unable to parse tool ID: ${toolId}`);
};

export const deriveProviderMetadata = (
  toolId: string
): { providerType: string; providerName: string } => {
  if (!toolId || typeof toolId !== 'string') {
    return { providerType: 'unknown', providerName: 'unknown' };
  }

  const prefixMatch = toolId.match(/^([a-z0-9]+)_/);
  if (!prefixMatch) {
    return { providerType: 'unknown', providerName: toolId };
  }

  const providerType = prefixMatch[1];
  const remainder = toolId.slice(providerType.length + 1);

  if (!remainder) {
    const defaultName = providerType === 'local' ? 'custom' : 'unknown';
    return { providerType, providerName: defaultName };
  }

  const providerNameSegmentRaw = remainder.split('_')[0] || remainder;
  const providerNameSegment = providerType === 'local' ? 'custom' : providerNameSegmentRaw;
  return { providerType, providerName: providerNameSegment };
};

/**
 * Metadata describing an individual provider surfaced by a provider service.
 */
export type ProviderDescriptor = {
  /** Normalized provider identifier (lowercase alphanumeric) */
  id: string;
  /** Human readable provider identifier */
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
  executeTool(
    providerId: string,
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult>;
  getOAuthProviderIdForTool?(toolName: string): string | undefined;
}
