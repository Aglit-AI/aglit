"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deriveProviderMetadata = exports.parseToolId = exports.buildToolId = exports.normalizeToolName = exports.normalizeProviderId = exports.validateToolName = void 0;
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
const validateToolName = (name) => {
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
exports.validateToolName = validateToolName;
const normalizeValue = (value) => {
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
const normalizeProviderId = (providerId) => {
    let normalized = providerId.toLowerCase().replace(/[^a-z0-9]/g, ''); // Remove all non-alphanumeric characters
    // Ensure it starts with a letter - prepend 'x' if it starts with a digit
    if (/^[0-9]/.test(normalized)) {
        normalized = 'x' + normalized;
    }
    if (!normalized.length || !/^[a-z]/.test(normalized)) {
        throw new Error('Provider IDs must start with a lowercase letter.');
    }
    if (!PROVIDER_ID_PATTERN.test(normalized)) {
        throw new Error('Provider IDs must start with a lowercase letter and only contain lowercase alphanumeric characters.');
    }
    return normalized;
};
exports.normalizeProviderId = normalizeProviderId;
const normalizeToolName = (name) => normalizeValue(name);
exports.normalizeToolName = normalizeToolName;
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
const buildToolId = (providerId, normalizedName, firstPartyProviderId) => {
    const validation = (0, exports.validateToolName)(normalizedName);
    if (!validation.valid) {
        throw new Error(validation.error);
    }
    const normalizedProvider = (0, exports.normalizeProviderId)(providerId);
    // Detect provider type and use appropriate prefix
    let toolId;
    if (normalizedProvider === 'p1') {
        if (!firstPartyProviderId) {
            throw new Error('First-party tools must include a provider ID (e.g., browser, apple, system)');
        }
        const normalizedFirstPartyProvider = (0, exports.normalizeProviderId)(firstPartyProviderId);
        toolId = `p1_${normalizedFirstPartyProvider}_${normalizedName}`;
    }
    else if (normalizedProvider === 'custom') {
        toolId = `custom_${normalizedName}`;
    }
    else {
        // Third-party MCP tools: extract clean provider name from mcp__ prefix if present
        const cleanProvider = normalizedProvider.startsWith('mcp')
            ? normalizedProvider.substring(3)
            : normalizedProvider;
        toolId = `mcp_${cleanProvider}_${normalizedName}`;
    }
    if (toolId.length > MAX_TOOL_ID_LENGTH) {
        throw new Error(`Tool ID "${toolId}" exceeds maximum length of ${MAX_TOOL_ID_LENGTH} characters. ` +
            'Please choose a shorter provider or tool name.');
    }
    return toolId;
};
exports.buildToolId = buildToolId;
/**
 * Parse a tool ID to extract provider and tool name information
 * Returns { prefix, providerId, toolName, originalId }
 *
 * For 1p tools:
 *   - providerId is always 'p1' (the unified first-party provider)
 *   - originalId contains the actual provider name (apple, browser, system, etc.) for routing
 */
const parseToolId = (toolId) => {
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
    }
    else if (toolId.startsWith('custom_')) {
        // Format: custom_<tool_name>
        const toolName = toolId.substring(7);
        return {
            prefix: 'custom',
            providerId: 'custom',
            toolName,
            originalId: 'custom',
        };
    }
    else if (toolId.startsWith('local_')) {
        // Legacy/local custom tool IDs: local_<tool_id>
        const toolName = toolId.substring(6);
        return {
            prefix: 'custom',
            providerId: 'custom',
            toolName,
            originalId: 'custom',
        };
    }
    else if (toolId.startsWith('mcp_')) {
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
exports.parseToolId = parseToolId;
const deriveProviderMetadata = (toolId) => {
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
exports.deriveProviderMetadata = deriveProviderMetadata;

/** Portable registration and dispatch metadata. Platform adapters retain execution authority. */
class ToolRegistry {
  constructor(adapters) {
    this.adapters = adapters;
    this.toolCache = null;
    this.refreshPromise = null;
  }
  prepareTools() {}
  isToolEnabled(_tool) { return true; }
  invalidateToolCache() { this.toolCache = null; }
  async collectProviderEntries() {
    this.prepareTools();
    const groups = await Promise.all(this.adapters.map(async ({ type, adapter }) =>
      (await adapter.getProviderDescriptors()).map(descriptor => ({
        descriptor: { ...descriptor, type: descriptor.type || type }, adapter,
      }))));
    return groups.flat();
  }
  async listProviders() {
    return (await this.collectProviderEntries()).map(entry => entry.descriptor);
  }
  async resolveProvider(providerId) {
    const normalized = normalizeProviderId(providerId);
    const entry = (await this.collectProviderEntries()).find(({ descriptor }) =>
      [descriptor.id, descriptor.originalId].some(id => id === providerId || normalizeProviderId(id) === normalized));
    if (!entry) throw new Error(`Provider ${providerId} not found`);
    return { entry, normalizedProviderId: normalizeProviderId(entry.descriptor.id) };
  }
  async refreshToolCache() {
    this.prepareTools();
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = (async () => {
      const groups = await Promise.all(this.adapters.map(async ({ adapter }) => {
        try { return await adapter.listTools(); }
        catch (error) { console.warn('[ToolRegistry] Failed to list adapter tools:', error); return []; }
      }));
      const next = new Map();
      for (const tools of groups) for (const tool of tools) {
        if (!this.isToolEnabled(tool)) continue;
        const key = tool.name || tool.id;
        if (!next.has(key)) next.set(key, tool);
      }
      this.toolCache = next;
    })();
    try { await this.refreshPromise; } finally { this.refreshPromise = null; }
  }
  async getAllProviderTools() {
    this.prepareTools();
    if (!this.toolCache) await this.refreshToolCache();
    return Array.from(this.toolCache.values()).filter(tool => this.isToolEnabled(tool));
  }
  async getTool(identifier) {
    const find = () => Array.from(this.toolCache?.values() || []).find(tool =>
      this.isToolEnabled(tool) && (tool.id === identifier || tool.name === identifier));
    if (!this.toolCache) await this.refreshToolCache();
    const tool = find();
    if (tool) return tool;
    await this.refreshToolCache();
    return find();
  }
  async findTool(identifier) {
    if (!identifier) return undefined;
    const direct = await this.getTool(identifier);
    if (direct) return direct;
    const lower = identifier.toLowerCase();
    const normalized = normalizeToolName(identifier);
    return (await this.getAllProviderTools()).find(tool => {
      if ([tool.displayName, tool.humanReadableName].some(name => typeof name === 'string' && name.toLowerCase() === lower)) return true;
      if (tool.normalizedName === normalized || tool.name?.endsWith(`:${normalized}`)) return true;
      try { return Boolean(tool.providerId && tool.name === buildToolId(tool.providerId, normalized)); }
      catch { return false; }
    });
  }
  async getToolsByCategory(category) {
    return (await this.getAllProviderTools()).filter(tool => tool.categories?.includes(category));
  }
  async getOAuthProviderIdForTool(toolId) {
    for (const { adapter } of this.adapters) {
      const id = adapter.getOAuthProviderIdForTool?.(toolId);
      if (id) return id;
    }
  }
  async getToolPreview(toolId, args, sessionId) {
    if (typeof toolId !== 'string' || !toolId.trim()) return null;
    const ids = new Set();
    const add = value => {
      if (typeof value !== 'string' || !value.trim()) return;
      ids.add(value.trim());
      const suffix = value.split('__').map(part => part.trim()).filter(Boolean).pop();
      if (suffix) ids.add(suffix);
    };
    add(toolId);
    const resolved = await this.findTool(toolId.trim());
    add(resolved?.id); add(resolved?.name);
    for (const { adapter } of this.adapters) {
      if (!adapter.getToolPreview) continue;
      for (const id of ids) {
        const preview = await adapter.getToolPreview(id, args, sessionId);
        if (preview) return preview;
      }
    }
    return null;
  }
}
exports.ToolRegistry = ToolRegistry;

/** One execution lifetime. Native adapters must honor the supplied abort signal. */
async function executeToolCall(signal, execute, options = {}) {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(signal.reason);
  const cancelled = () => controller.signal.reason instanceof Error
    ? controller.signal.reason : new Error('Tool execution cancelled');
  let timer, onAbort;
  signal.addEventListener('abort', forwardAbort, { once: true });
  try {
    if (signal.aborted) forwardAbort();
    if (controller.signal.aborted) throw cancelled();
    const stopped = new Promise((_, reject) => {
      onAbort = () => reject(cancelled());
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    if (options.timeoutMs != null) {
      timer = setTimeout(() => controller.abort(options.timeoutError ?? new Error('Tool execution timed out')), options.timeoutMs);
    }
    const result = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw cancelled();
      return execute(controller.signal);
    });
    return await Promise.race([result, stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', forwardAbort);
    if (onAbort) controller.signal.removeEventListener('abort', onAbort);
  }
}
exports.executeToolCall = executeToolCall;

/** Dispatch only registered tools. The owning adapter validates generated inputs and authority. */
async function dispatchToolCall(catalogue, namespace, name, input, signal, execute) {
  const group = catalogue.find(group => group.name === namespace);
  if (!group?.tools.some(tool => tool.name === name)) throw new Error('Tool is not registered in this conversation');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Tool arguments must be an object');
  return executeToolCall(signal, executionSignal => execute(input, executionSignal));
}
exports.dispatchToolCall = dispatchToolCall;
