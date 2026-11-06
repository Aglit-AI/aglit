import { AgentToolContext, CallToolResult, ExtendedJSONSchema, MCPTool, Provider } from '@aglit-ai/types';
import type { SampleUtteranceConfig } from '@aglit-ai/types';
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
    employeeId?: string;
    /** Canonical task linked to this execution's session; diagnostic only. */
    taskId?: string;
    /** Authenticated request principal ID; never copied from tool arguments. */
    userId?: string;
    /** Additional tool context from agent configuration */
    toolContext?: AgentToolContext;
    /** Callback for streaming updates during execution */
    streamUpdate?: (type: string, data: any) => void;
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
 * Validate a tool name follows Go-like variable naming rules
 */
export declare const validateToolName: (name: string) => {
    valid: boolean;
    error?: string;
};
/**
 * Normalize provider ID by removing all non-alphanumeric characters.
 * Provider IDs must start with a letter and cannot contain underscores or hyphens.
 */
export declare const normalizeProviderId: (providerId: string) => string;
export declare const normalizeToolName: (name: string) => string;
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
export declare const buildToolId: (providerId: string, normalizedName: string, firstPartyProviderId?: string) => string;
/**
 * Parse a tool ID to extract provider and tool name information
 * Returns { prefix, providerId, toolName, originalId }
 *
 * For 1p tools:
 *   - providerId is always 'p1' (the unified first-party provider)
 *   - originalId contains the actual provider name (apple, browser, system, etc.) for routing
 */
export declare const parseToolId: (toolId: string) => {
    prefix: "p1" | "custom" | "mcp";
    providerId: string;
    toolName: string;
    originalId: string;
};
export declare const deriveProviderMetadata: (toolId: string) => {
    providerType: string;
    providerName: string;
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
    executeTool(providerId: string, toolName: string, args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult>;
    getOAuthProviderIdForTool?(toolName: string): string | undefined;
    /**
     * Get preview metadata for a tool before execution.
     * Used to compute diffs/previews for approval UI before the tool runs.
     * @param sessionId - Optional session ID for resolving relative file paths
     */
    getToolPreview?(toolName: string, args: Record<string, any>, sessionId?: string): Promise<Record<string, any> | null>;
}

export class ToolRegistry {
  constructor(adapters: Array<{ type: ProviderDescriptor['type']; adapter: ToolProviderAdapter }>);
  protected readonly adapters: Array<{ type: ProviderDescriptor['type']; adapter: ToolProviderAdapter }>;
  protected toolCache: Map<string, ProviderTool> | null;
  protected prepareTools(): void;
  protected isToolEnabled(tool: ProviderTool): boolean;
  protected collectProviderEntries(): Promise<Array<{descriptor: ProviderDescriptor; adapter: ToolProviderAdapter}>>;
  protected resolveProvider(providerId: string): Promise<{entry: {descriptor: ProviderDescriptor; adapter: ToolProviderAdapter}; normalizedProviderId: string}>;
  invalidateToolCache(): void;
  refreshToolCache(): Promise<void>;
  listProviders(): Promise<ProviderDescriptor[]>;
  getAllProviderTools(): Promise<ProviderTool[]>;
  getTool(identifier: string): Promise<ProviderTool | undefined>;
  findTool(identifier: string): Promise<ProviderTool | undefined>;
  getToolsByCategory(category: string): Promise<ProviderTool[]>;
  getOAuthProviderIdForTool(toolId: string): Promise<string | undefined>;
  getToolPreview(toolId: string, args: Record<string, any>, sessionId?: string): Promise<Record<string, any> | null>;
}

/** Cancellation/deadline ownership shared by native tool adapters. */
export function executeToolCall<R>(
  signal: AbortSignal,
  execute: (signal: AbortSignal) => Promise<R>,
  options?: { timeoutMs?: number | null; timeoutError?: Error }
): Promise<R>;

export type ToolCatalogue = ReadonlyArray<{ name: string; tools: ReadonlyArray<{ name: string }> }>;
/** Host adapters retain generated input validation, approvals and native authority. */
export function dispatchToolCall<R>(
  catalogue: ToolCatalogue, namespace: unknown, name: unknown, input: unknown, signal: AbortSignal,
  execute: (input: Record<string, unknown>, signal: AbortSignal) => Promise<R>
): Promise<R>;
