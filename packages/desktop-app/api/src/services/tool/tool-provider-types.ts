import {
  AgentToolContext,
  CallToolResult,
  ExtendedJSONSchema,
  MCPTool,
  Provider,
} from '@aglit-ai/types';
import type { SampleUtteranceConfig } from './sample-utterance-matching-service';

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
  /** Normalized tool name (lowercase alphanumeric). */
  name?: string;
  /** Human friendly display name */
  displayName?: string;
  shortDescription?: string;
  categories?: string[];
  /** Sample utterances with optional fixedInputs for action mapping */
  sampleUtterances?: SampleUtteranceConfig[];
  appId?: string;
  appIcon?: string;
  website?: string;
  metadata?: Record<string, unknown>;
  inputSchema?: ExtendedJSONSchema;
  outputSchema?: ExtendedJSONSchema;
  propertiesByAction?: Record<string, string[]>;
  browserStreamLabel?: string;
  requiresAuth?: boolean;
  isReadOnly?: boolean | string[];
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
  /**
   * The user already approved this exact deferred execution. A later chat message
   * must be delivered after the tool starts instead of invalidating the approval.
   */
  approvedExecution?: boolean;
  employeeTaskDelegation?: import('@aglit-ai/types/employee-task-delegation').EmployeeTaskDelegation;
  /** Unique ID for this specific tool execution */
  id: string;
  /**
   * Whether this request may persist conversation/session execution state.
   * Read-only UI hydration sets this to false so providers cannot mutate or
   * resurrect the session merely by resolving presentation context.
   */
  persistExecution?: boolean;
  /** Session ID this execution belongs to */
  sessionId?: string;
  /** Window ID for desktop/browser context */
  windowId?: string;
  /** Browser tab ID for tab-scoped browser automation */
  tabId?: number;
  /** Agent ID that initiated this execution */
  agentId?: string;
  /** Canonical task linked to this execution's session; diagnostic only. */
  taskId?: string;
  /** Authenticated request principal ID; never copied from tool arguments. */
  userId?: string;
  /** Additional tool context from agent configuration */
  toolContext?: AgentToolContext;
  /** Callback for streaming updates during execution */
  streamUpdate?: (type: string, data: any) => void;
  /** Selected Codex agent configuration */
  selectedCodexAgent?: any;
  /** Codex session configuration */
  codexSessionConfig?: any;
  /** Optional timeout (ms) for tooling that supports early cancellation */
  timeoutMs?: number;
  /** Optional abort signal for cooperative cancellation */
  abortSignal?: AbortSignal;
  /** Human-readable display name of the tool being executed */
  displayName?: string;
  /** Explicit app icon override for UI/live-stream presentation */
  appIcon?: string;
  /** Tool ID being executed */
  toolId?: string;
  /** Request source that initiated this execution, for example mcp_stdio or user. */
  source?: string;
  /** Hide this execution from conversation history and LLM-facing follow-up delivery. */
  hiddenFromConversation?: boolean;
  /** Optional request metadata forwarded by direct/internal tool callers. */
  metadata?: Record<string, unknown>;
  /** Whether this invocation originated from an authenticated remote session */
  isRemoteSession?: boolean;
  /** Suppress local visual "Aglit is controlling" effects for remote-surface tool calls. */
  suppressControlIndicator?: boolean;
  /** Request-scoped public API token forwarded from signed remote/public auth. */
  publicApiAccessToken?: string;
  /** Provider used for this session (e.g., 'claude', 'codex', 'gemini') */
  provider?: Provider;
  /** Model used for this session */
  model?: string;
  /** Vision-capable provider for this session (e.g., 'gemini', 'claude', 'qwen') */
  visionProvider?: Provider;
  /** Vision model to use for this session */
  visionModel?: string | null;
  /**
   * Maximum size (in bytes) tools should target when producing large textual output.
   * Defaults to 20KB (20480 bytes). Set to null for no limit.
   * Tools should use this value or fall back to DEFAULT_MAX_TOOL_RESPONSE_SIZE
   * from tool-response-size.ts if not specified.
   */
  maxToolResponseSize?: number | null;
};

export interface ToolExecutionParams {
  name: string;
  arguments: Record<string, any>;
  context?: ToolExecutionContext;
}

/**
 * Tool name validation pattern (Go-like variable naming rules):
 * - Must start with a lowercase letter
 * - Can only contain lowercase letters, digits, and underscores
 * - No consecutive underscores
 * - Cannot end with an underscore
 */
const TOOL_NAME_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9]*$/;
const MAX_TOOL_ID_LENGTH = 50;

/**
 * Validate a tool name follows Go-like variable naming rules
 */
export const validateToolName = (name: string): { valid: boolean; error?: string } => {
  if (!name || typeof name !== 'string') {
    return { valid: false, error: 'Tool name must be a non-empty string' };
  }

  if (name.length > MAX_TOOL_ID_LENGTH) {
    return {
      valid: false,
      error: `Tool name exceeds maximum length of ${MAX_TOOL_ID_LENGTH} characters`,
    };
  }

  if (!/^[a-z]/.test(name)) {
    return { valid: false, error: 'Tool name must start with a lowercase letter' };
  }

  if (/_$/.test(name)) {
    return { valid: false, error: 'Tool name cannot end with an underscore' };
  }

  if (/__/.test(name)) {
    return { valid: false, error: 'Tool name cannot contain consecutive underscores' };
  }

  if (!TOOL_NAME_PATTERN.test(name)) {
    return {
      valid: false,
      error: 'Tool name can only contain lowercase letters, digits, and single underscores',
    };
  }

  return { valid: true };
};

const normalizeValue = (value: string): string => {
  let normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_') // Replace multiple underscores with single
    .replace(/^_+|_+$/g, ''); // Remove leading/trailing underscores

  // Ensure it starts with a letter - prepend 'x' if it starts with a digit
  if (/^[0-9]/.test(normalized)) {
    normalized = 'x' + normalized;
  }

  if (!normalized.length || !/^[a-z]/.test(normalized)) {
    throw new Error('Tool names must start with a lowercase letter.');
  }

  return normalized;
};

/**
 * Normalize provider ID by removing all non-alphanumeric characters.
 * Provider IDs must start with a letter and cannot contain underscores or hyphens.
 */
export const normalizeProviderId = (providerId: string): string => {
  let normalized = providerId.toLowerCase().replace(/[^a-z0-9]/g, ''); // Remove all non-alphanumeric characters

  // Ensure it starts with a letter - prepend 'x' if it starts with a digit
  if (/^[0-9]/.test(normalized)) {
    normalized = 'x' + normalized;
  }

  if (!normalized.length || !/^[a-z]/.test(normalized)) {
    throw new Error('Provider IDs must start with a lowercase letter.');
  }

  if (!PROVIDER_ID_PATTERN.test(normalized)) {
    throw new Error(
      'Provider IDs must start with a lowercase letter and only contain lowercase alphanumeric characters.'
    );
  }

  return normalized;
};

export const normalizeToolName = (name: string): string => normalizeValue(name);

/**
 * Build a tool ID with the new naming scheme:
 * - p1_<provider_id>_<tool_name> for first-party tools
 * - custom_<tool_name> for custom/local tools
 * - mcp_<provider>_<tool_name> for third-party MCP tools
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
  const validation = validateToolName(normalizedName);
  if (!validation.valid) {
    throw new Error(validation.error);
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
  } else if (normalizedProvider === 'custom') {
    toolId = `custom_${normalizedName}`;
  } else {
    // Third-party MCP tools: extract clean provider name from mcp__ prefix if present
    const cleanProvider = normalizedProvider.startsWith('mcp')
      ? normalizedProvider.substring(3)
      : normalizedProvider;
    toolId = `mcp_${cleanProvider}_${normalizedName}`;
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
  prefix: 'p1' | 'custom' | 'mcp';
  providerId: string;
  toolName: string;
  originalId: string;
} => {
  if (toolId.startsWith('p1_')) {
    // Format: p1_<tool_name> (consolidated) or p1_<provider_id>_<tool_name> (legacy)
    const parts = toolId.substring(3).split('_');
    if (parts.length === 1) {
      // New consolidated format: p1_chat, p1_agent, p1_tool, etc.
      const toolName = parts[0];
      return {
        prefix: 'p1',
        providerId: 'p1',
        toolName,
        originalId: 'system', // Consolidated tools route through system provider
      };
    }
    // Legacy format: p1_<provider>_<tool_name>
    const actualProvider = parts[0]; // e.g., 'apple', 'browser', 'system'
    const toolName = parts.slice(1).join('_');
    return {
      prefix: 'p1',
      providerId: 'p1', // All first-party tools use the unified 'p1' provider
      toolName,
      originalId: actualProvider, // Store actual provider name for routing within first-party service
    };
  } else if (toolId.startsWith('custom_')) {
    // Format: custom_<tool_name>
    const toolName = toolId.substring(7);
    return {
      prefix: 'custom',
      providerId: 'custom',
      toolName,
      originalId: 'custom',
    };
  } else if (toolId.startsWith('local_')) {
    // Legacy/local custom tool IDs: local_<tool_id>
    const toolName = toolId.substring(6);
    return {
      prefix: 'custom',
      providerId: 'custom',
      toolName,
      originalId: 'custom',
    };
  } else if (toolId.startsWith('mcp_')) {
    // Format: mcp_<provider>_<tool_name>
    const parts = toolId.substring(4).split('_');
    if (parts.length < 2) {
      throw new Error(`Invalid MCP tool ID format: ${toolId}`);
    }
    const providerId = parts[0];
    const toolName = parts.slice(1).join('_');
    return {
      prefix: 'mcp',
      providerId: `mcp_${providerId}`,
      toolName,
      originalId: `mcp_${providerId}`,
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
    const defaultName = providerType === 'custom' ? 'custom' : 'unknown';
    return { providerType, providerName: defaultName };
  }

  const providerNameSegmentRaw = remainder.split('_')[0] || remainder;
  const providerNameSegment = providerType === 'custom' ? 'custom' : providerNameSegmentRaw;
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
  type: 'first-party' | 'custom' | 'third-party' | string;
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
  /**
   * Get preview metadata for a tool before execution.
   * Used to compute diffs/previews for approval UI before the tool runs.
   * @param sessionId - Optional session ID for resolving relative file paths
   */
  getToolPreview?(
    toolName: string,
    args: Record<string, any>,
    sessionId?: string
  ): Promise<Record<string, any> | null>;
}
