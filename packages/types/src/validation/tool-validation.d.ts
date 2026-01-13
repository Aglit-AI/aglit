/**
 * Tool ID and Name Validation
 *
 * Shared validation for tool identifiers following Go-like variable naming rules.
 * Used by desktop-app, public-api, and published-agents packages.
 */
export declare const MAX_TOOL_ID_LENGTH = 50;
export declare const MAX_TOOL_NAME_LENGTH = 50;
export declare const MAX_PROVIDER_ID_LENGTH = 30;
/**
 * Tool ID prefixes for different tool types
 */
export declare const TOOL_ID_PREFIXES: {
  readonly FIRST_PARTY: 'p1';
  readonly CUSTOM: 'custom';
  readonly MCP: 'mcp';
};
export type ToolIdPrefix = (typeof TOOL_ID_PREFIXES)[keyof typeof TOOL_ID_PREFIXES];
export interface ToolValidationResult {
  valid: boolean;
  error?: string;
}
/**
 * Validate a tool name follows Go-like variable naming rules
 */
export declare function validateToolName(name: string): ToolValidationResult;
/**
 * Validate a provider ID follows naming rules
 */
export declare function validateProviderId(providerId: string): ToolValidationResult;
/**
 * Validate a complete tool ID
 *
 * Valid formats:
 * - p1_<provider>_<name> (first-party tools)
 * - custom_<name> (custom tools)
 * - mcp_<provider>_<name> (MCP third-party tools)
 */
export declare function validateToolId(toolId: string): ToolValidationResult;
/**
 * Parse a tool ID into its components
 */
export declare function parseToolId(toolId: string): {
  prefix: ToolIdPrefix;
  provider?: string;
  name: string;
} | null;
/**
 * Normalize a raw name to a valid tool name
 * Converts to lowercase, replaces invalid chars with underscores
 */
export declare function normalizeToolName(rawName: string): string;
/**
 * Build a complete tool ID from components
 */
export declare function buildToolId(prefix: ToolIdPrefix, name: string, provider?: string): string;
