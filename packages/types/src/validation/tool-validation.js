'use strict';
/**
 * Tool ID and Name Validation
 *
 * Shared validation for tool identifiers following Go-like variable naming rules.
 * Used by desktop-app, public-api, and published-agents packages.
 */
Object.defineProperty(exports, '__esModule', { value: true });
exports.TOOL_ID_PREFIXES =
  exports.MAX_PROVIDER_ID_LENGTH =
  exports.MAX_TOOL_NAME_LENGTH =
  exports.MAX_TOOL_ID_LENGTH =
    void 0;
exports.validateToolName = validateToolName;
exports.validateProviderId = validateProviderId;
exports.validateToolId = validateToolId;
exports.parseToolId = parseToolId;
exports.normalizeToolName = normalizeToolName;
exports.buildToolId = buildToolId;
// Maximum lengths
exports.MAX_TOOL_ID_LENGTH = 50;
exports.MAX_TOOL_NAME_LENGTH = 50;
exports.MAX_PROVIDER_ID_LENGTH = 30;
/**
 * Tool ID prefixes for different tool types
 */
exports.TOOL_ID_PREFIXES = {
  FIRST_PARTY: 'p1',
  CUSTOM: 'custom',
  MCP: 'mcp',
};
/**
 * Validation patterns for tool naming (Go-like variable naming rules):
 * - Must start with a lowercase letter
 * - Can only contain lowercase letters, digits, and underscores
 * - No consecutive underscores
 * - Cannot end with an underscore
 */
const TOOL_NAME_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9]*$/;
/**
 * Full tool ID patterns for each prefix type
 */
const TOOL_ID_PATTERNS = {
  // p1_<provider>_<name> - e.g., p1_browser_session
  p1: /^p1_[a-z][a-z0-9]*_[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/,
  // custom_<name> - e.g., custom_my_tool
  custom: /^custom_[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/,
  // mcp_<provider>_<name> - e.g., mcp_notion_search
  mcp: /^mcp_[a-z][a-z0-9]*_[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/,
};
/**
 * Validate a tool name follows Go-like variable naming rules
 */
function validateToolName(name) {
  if (!name || typeof name !== 'string') {
    return { valid: false, error: 'Tool name must be a non-empty string' };
  }
  if (name.length > exports.MAX_TOOL_NAME_LENGTH) {
    return {
      valid: false,
      error: `Tool name exceeds maximum length of ${exports.MAX_TOOL_NAME_LENGTH} characters`,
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
}
/**
 * Validate a provider ID follows naming rules
 */
function validateProviderId(providerId) {
  if (!providerId || typeof providerId !== 'string') {
    return { valid: false, error: 'Provider ID must be a non-empty string' };
  }
  if (providerId.length > exports.MAX_PROVIDER_ID_LENGTH) {
    return {
      valid: false,
      error: `Provider ID exceeds maximum length of ${exports.MAX_PROVIDER_ID_LENGTH} characters`,
    };
  }
  if (!/^[a-z]/.test(providerId)) {
    return { valid: false, error: 'Provider ID must start with a lowercase letter' };
  }
  if (!PROVIDER_ID_PATTERN.test(providerId)) {
    return {
      valid: false,
      error: 'Provider ID can only contain lowercase letters and digits (no underscores)',
    };
  }
  return { valid: true };
}
/**
 * Validate a complete tool ID
 *
 * Valid formats:
 * - p1_<provider>_<name> (first-party tools)
 * - custom_<name> (custom tools)
 * - mcp_<provider>_<name> (MCP third-party tools)
 */
function validateToolId(toolId) {
  if (!toolId || typeof toolId !== 'string') {
    return { valid: false, error: 'Tool ID must be a non-empty string' };
  }
  if (toolId.length > exports.MAX_TOOL_ID_LENGTH) {
    return {
      valid: false,
      error: `Tool ID exceeds maximum length of ${exports.MAX_TOOL_ID_LENGTH} characters`,
    };
  }
  // Check which pattern applies
  if (toolId.startsWith('p1_')) {
    if (!TOOL_ID_PATTERNS.p1.test(toolId)) {
      return {
        valid: false,
        error: 'Invalid first-party tool ID format. Expected: p1_<provider>_<name>',
      };
    }
    return { valid: true };
  }
  if (toolId.startsWith('custom_')) {
    if (!TOOL_ID_PATTERNS.custom.test(toolId)) {
      return { valid: false, error: 'Invalid custom tool ID format. Expected: custom_<name>' };
    }
    return { valid: true };
  }
  if (toolId.startsWith('mcp_')) {
    if (!TOOL_ID_PATTERNS.mcp.test(toolId)) {
      return { valid: false, error: 'Invalid MCP tool ID format. Expected: mcp_<provider>_<name>' };
    }
    return { valid: true };
  }
  return { valid: false, error: 'Tool ID must start with p1_, custom_, or mcp_' };
}
/**
 * Parse a tool ID into its components
 */
function parseToolId(toolId) {
  const validation = validateToolId(toolId);
  if (!validation.valid) {
    return null;
  }
  if (toolId.startsWith('p1_')) {
    const parts = toolId.substring(3).split('_');
    const provider = parts[0];
    const name = parts.slice(1).join('_');
    return { prefix: 'p1', provider, name };
  }
  if (toolId.startsWith('custom_')) {
    const name = toolId.substring(7);
    return { prefix: 'custom', name };
  }
  if (toolId.startsWith('mcp_')) {
    const parts = toolId.substring(4).split('_');
    const provider = parts[0];
    const name = parts.slice(1).join('_');
    return { prefix: 'mcp', provider, name };
  }
  return null;
}
/**
 * Normalize a raw name to a valid tool name
 * Converts to lowercase, replaces invalid chars with underscores
 */
function normalizeToolName(rawName) {
  if (!rawName || typeof rawName !== 'string') {
    throw new Error('Tool name must be a non-empty string');
  }
  let normalized = rawName
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  // Ensure it starts with a letter
  if (/^[0-9]/.test(normalized)) {
    normalized = 'x' + normalized;
  }
  if (!normalized.length || !/^[a-z]/.test(normalized)) {
    throw new Error('Tool name must start with a lowercase letter');
  }
  return normalized;
}
/**
 * Build a complete tool ID from components
 */
function buildToolId(prefix, name, provider) {
  const nameValidation = validateToolName(name);
  if (!nameValidation.valid) {
    throw new Error(nameValidation.error);
  }
  if (prefix === 'p1') {
    if (!provider) {
      throw new Error('First-party tools require a provider ID');
    }
    const providerValidation = validateProviderId(provider);
    if (!providerValidation.valid) {
      throw new Error(providerValidation.error);
    }
    return `p1_${provider}_${name}`;
  }
  if (prefix === 'custom') {
    return `custom_${name}`;
  }
  if (prefix === 'mcp') {
    if (!provider) {
      throw new Error('MCP tools require a provider ID');
    }
    const providerValidation = validateProviderId(provider);
    if (!providerValidation.valid) {
      throw new Error(providerValidation.error);
    }
    return `mcp_${provider}_${name}`;
  }
  throw new Error(`Unknown tool ID prefix: ${prefix}`);
}
