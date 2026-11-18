const PERSONAL_TEAM_NAME = 'Personal Team';
/** Saved employee data only. The host authorizes writes and owns the storage adapter. */
class EmployeeProfileStore {
  constructor(storage) {
    this.storage = storage;
    this.records = new Map();
    this.pending = Promise.resolve();
  }

  enqueue(operation) {
    const result = this.pending.then(operation);
    this.pending = result.catch(() => {});
    return result;
  }

  load() {
    return this.enqueue(async () => {
      const profiles = await this.storage.read();
      if (!Array.isArray(profiles)) throw new Error('Employee profiles must be an array');
      const next = new Map();
      for (const profile of profiles) {
        this.validate(profile);
        next.set(profile.id, profile);
      }
      this.records = next;
    });
  }

  validate(profile) {
    if (!profile || typeof profile.id !== 'string' || !profile.id.trim() ||
        typeof profile.name !== 'string' || !profile.name.trim()) {
      throw new Error('Employee ID and name are required');
    }
    if (profile.systemPrompt !== undefined && typeof profile.systemPrompt !== 'string') {
      throw new Error('Employee system prompt must be text');
    }
  }

  save(profile) {
    this.validate(profile);
    // Snapshot the accepted input before storage work can yield to another caller.
    const saved = JSON.parse(JSON.stringify(profile));
    return this.enqueue(async () => {
      const next = new Map(this.records);
      next.set(saved.id, saved);
      await this.storage.write(Array.from(next.values()));
      this.records = next;
      return saved;
    });
  }

  updateMany(transform) {
    return this.enqueue(async () => {
      let changed = false;
      const next = new Map();
      for (const profile of this.records.values()) {
        const updated = await transform(profile);
        this.validate(updated);
        if (updated.id !== profile.id) throw Error('Employee identity changed');
        if (updated !== profile) changed = true;
        next.set(profile.id, updated);
      }
      if (!changed) return;
      await this.storage.write(Array.from(next.values()));
      this.records = next;
    });
  }

  remove(id, fallback) {
    return this.enqueue(async () => {
      const profile = this.records.get(id) ?? fallback;
      if (!profile || profile.id !== id) return false;
      const now = new Date().toISOString();
      const next = new Map(this.records);
      next.set(id, { ...profile, deletedAt: now, updatedAt: now });
      await this.storage.write(Array.from(next.values()));
      this.records = next;
      return true;
    });
  }
}

module.exports = { EmployeeProfileStore, PERSONAL_TEAM_NAME };

const MIN_TOOL_TIMEOUT_SECONDS = 1, MAX_TOOL_TIMEOUT_SECONDS = Infinity;
function normalizeEmployeeAssets(assets) {
    if (!Array.isArray(assets)) {
        return [];
    }
    const seenIds = new Set();
    const normalized = [];
    for (const entry of assets) {
        if (!entry || typeof entry !== 'object') {
            continue;
        }
        const id = typeof entry.id === 'string' ? entry.id.trim() : '';
        const label = typeof entry.label === 'string' ? entry.label.trim() : '';
        const uri = typeof entry.uri === 'string' ? entry.uri.trim() : '';
        const type = entry.type === 'url' ? 'url' : entry.type === 'file' ? 'file' : null;
        if (!id || !label || !uri || !type) {
            continue;
        }
        if (seenIds.has(id)) {
            continue;
        }
        seenIds.add(id);
        const description = typeof entry.description === 'string' ? entry.description.trim() : undefined;
        normalized.push({
            id,
            label,
            type,
            uri,
            ...(description ? { description } : {}),
        });
    }
    return normalized;
}
async function validateEmployeeProfileConfig(agentConfig, tools) {
    const errors = [];
    const warnings = [];
    // Basic required fields validation
    if (!agentConfig.id || agentConfig.id.trim() === '') {
        errors.push('Agent ID is required');
    }
    if (!agentConfig.name || agentConfig.name.trim() === '') {
        errors.push('Agent name is required');
    }
    if (agentConfig.systemPrompt !== undefined && typeof agentConfig.systemPrompt !== 'string') {
        errors.push('systemPrompt must be a string');
    }
    if (agentConfig.toolIds !== undefined && !Array.isArray(agentConfig.toolIds)) {
        errors.push('toolIds must be an array');
    }
    else if (Array.isArray(agentConfig.toolIds) &&
        agentConfig.toolIds.length === 0) {
        warnings.push('Agent has no tools configured');
    }
    // Validate tool IDs exist in registry and auto-remove invalid ones
    if (Array.isArray(agentConfig.toolIds)) {
        const invalidToolIds = [];
        const validToolIds = [];
        for (const toolId of agentConfig.toolIds) {
            const tool = await tools.getTool(toolId);
            if (!tool) {
                invalidToolIds.push(toolId);
            }
            else {
                validToolIds.push(toolId);
            }
        }
        if (invalidToolIds.length > 0) {
            console.warn(`⚠️ [AGENT-VALIDATION] Removing invalid tool IDs from agent ${agentConfig.id || 'unknown'}:`, invalidToolIds.join(', '));
            // Auto-fix by removing invalid tools
            agentConfig.toolIds = validToolIds;
            warnings.push(`Removed invalid tool IDs: ${invalidToolIds.join(', ')}`);
        }
    }
    const normalizedAssets = normalizeEmployeeAssets(agentConfig.assets);
    if (Array.isArray(agentConfig.assets) &&
        normalizedAssets.length !== agentConfig.assets.length) {
        warnings.push('Removed invalid or duplicate asset entries');
    }
    agentConfig.assets = normalizedAssets;
    if (agentConfig.startDirectory !== undefined) {
        if (typeof agentConfig.startDirectory !== 'string') {
            errors.push('startDirectory must be a string');
        }
        else if (agentConfig.startDirectory.trim() === '') {
            warnings.push('startDirectory is empty and will be ignored');
        }
    }
    if (agentConfig.toolTimeoutSeconds !== undefined) {
        if (agentConfig.toolTimeoutSeconds === null) {
            // Null means "inherit defaults" – leave as-is
        }
        else if (typeof agentConfig.toolTimeoutSeconds !== 'number' ||
            Number.isNaN(agentConfig.toolTimeoutSeconds)) {
            errors.push('toolTimeoutSeconds must be a number');
        }
        else {
            const normalizedTimeout = Math.round(agentConfig.toolTimeoutSeconds);
            if (normalizedTimeout < MIN_TOOL_TIMEOUT_SECONDS ||
                normalizedTimeout > MAX_TOOL_TIMEOUT_SECONDS) {
                errors.push(`toolTimeoutSeconds must be between ${MIN_TOOL_TIMEOUT_SECONDS} and ${MAX_TOOL_TIMEOUT_SECONDS}`);
            }
            else {
                agentConfig.toolTimeoutSeconds = normalizedTimeout;
            }
        }
    }
    if (agentConfig.enableAutopilotByDefault !== undefined &&
        typeof agentConfig.enableAutopilotByDefault !== 'boolean') {
        errors.push('enableAutopilotByDefault must be a boolean');
    }
    if (agentConfig.riskInstructions !== undefined &&
        typeof agentConfig.riskInstructions !== 'string') {
        errors.push('riskInstructions must be a string');
    }
    const effectiveToolIdsForContextValidation = new Set([
        ...(Array.isArray(agentConfig.toolIds) ? agentConfig.toolIds : []),
    ]);
    // Validate toolIdToAgentSpecificToolContext configuration
    if (agentConfig.toolIdToAgentSpecificToolContext) {
        for (const [toolId, toolContext] of Object.entries(agentConfig.toolIdToAgentSpecificToolContext)) {
            if (toolId !== '__default__' && !effectiveToolIdsForContextValidation.has(toolId)) {
                warnings.push(`toolIdToAgentSpecificToolContext contains tool '${toolId}' not in toolIds`);
            }
            if (toolContext) {
                // Validate custom description
                if (toolContext.customDescription && typeof toolContext.customDescription !== 'string') {
                    errors.push(`toolIdToAgentSpecificToolContext.${toolId}.customDescription must be string`);
                }
                // Validate auto-execute setting
                if (toolContext.isReadOnly !== undefined) {
                    const isBoolean = typeof toolContext.isReadOnly === 'boolean';
                    const isStringList = Array.isArray(toolContext.isReadOnly) &&
                        toolContext.isReadOnly.every(value => typeof value === 'string');
                    if (!isBoolean && !isStringList) {
                        errors.push(`toolIdToAgentSpecificToolContext.${toolId}.isReadOnly must be boolean or string[]`);
                    }
                }
                // Validate security settings
                if (toolContext.securitySettings && typeof toolContext.securitySettings !== 'object') {
                    errors.push(`toolIdToAgentSpecificToolContext.${toolId}.securitySettings must be object`);
                }
                if (toolContext.sampleUtterances !== undefined) {
                    const isStringList = Array.isArray(toolContext.sampleUtterances) &&
                        toolContext.sampleUtterances.every(value => typeof value === 'string');
                    const isConfigList = Array.isArray(toolContext.sampleUtterances) &&
                        toolContext.sampleUtterances.every(value => value &&
                            typeof value === 'object' &&
                            typeof value.utterance === 'string');
                    if (!isStringList && !isConfigList) {
                        errors.push(`toolIdToAgentSpecificToolContext.${toolId}.sampleUtterances must be string[] or SampleUtteranceConfig[]`);
                    }
                }
            }
        }
    }
    return {
        isValid: errors.length === 0,
        errors,
        warnings,
    };
}

module.exports.normalizeEmployeeAssets = normalizeEmployeeAssets;
module.exports.validateEmployeeProfileConfig = validateEmployeeProfileConfig;
