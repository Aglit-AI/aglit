import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import agentConfigSchema from '@aglit-ai/types/schema/agent-config.schema.json';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Deep merge utility that:
 * - Merges objects recursively
 * - Uses null to explicitly remove/unset fields
 * - Overrides only the deepest level (leaf values)
 * - Arrays are replaced, not merged
 */
function deepMergeWithNull<T extends Record<string, any>>(
  base: T,
  updates: Record<string, any>
): T {
  const result = { ...base };

  for (const [key, value] of Object.entries(updates)) {
    if (value === null) {
      // null means explicitly remove/unset the field
      delete (result as any)[key];
    } else if (
      value !== undefined &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      value !== null &&
      typeof (result as any)[key] === 'object' &&
      !Array.isArray((result as any)[key]) &&
      (result as any)[key] !== null
    ) {
      // Recursively merge nested objects
      (result as any)[key] = deepMergeWithNull((result as any)[key], value);
    } else if (value !== undefined) {
      // Direct assignment for primitives, arrays, and new objects
      (result as any)[key] = value;
    }
  }

  return result;
}

/**
 * Unified tool for creating or updating agent configurations.
 *
 * - If `agentId` is provided and the agent exists, updates it
 * - If `agentId` is not provided, creates a new agent
 * - If `cloneFrom` is provided, clones from that agent and applies overrides
 * - Uses deep merge: nested objects are merged recursively, null removes fields
 */
export class CreateOrUpdateAgentTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_create_or_update_agent';
  }

  get name(): string {
    return 'p1_system_create_or_update_agent';
  }

  get description(): string {
    return `Create a new agent or update an existing one. If agentId is provided and exists, updates that agent. If cloneFrom is provided, creates a new agent based on the source agent's configuration with your overrides applied. Uses deep merge: nested objects are merged recursively, and setting a field to null explicitly removes it.`;
  }

  get shortDescription(): string {
    return 'Create or update an agent configuration';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema(): ExtendedJSONSchema {
    return {
      ...agentConfigSchema,
      properties: {
        agentId: {
          type: 'string',
          description: 'ID of an existing agent to update. If omitted, creates a new agent.',
        },
        cloneFrom: {
          type: 'string',
          description: 'ID of an agent to clone from. The new agent will inherit all settings from this agent, with your overrides applied via deep merge.',
        },
        ...agentConfigSchema.properties,
      },
      // For creation: name, systemPrompt, toolIds required (unless cloning)
      // For update: agentId required
      required: [],
    } as unknown as ExtendedJSONSchema;
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean', description: 'Whether the operation was successful' },
        operation: { type: 'string', description: 'Operation performed: "created", "updated", or "cloned"' },
        agentId: { type: 'string', description: 'ID of the agent' },
        config: { type: 'object', description: 'Full agent configuration' },
        changes: { type: 'array', description: 'Summary of changes made (for updates)' },
      },
      required: ['success', 'operation', 'agentId', 'config'] as string[],
    };
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { agentId, cloneFrom, ...rawConfigFields } = args;

      // Filter out internal fields (x_aglit_ai_* prefixed) that shouldn't be passed to agent management
      const configFields: Record<string, any> = {};
      for (const [key, value] of Object.entries(rawConfigFields)) {
        if (!key.startsWith('x_aglit_ai_')) {
          configFields[key] = value;
        }
      }

      this.ensureAgentManagementService();

      // Determine operation mode
      if (agentId) {
        // Update existing agent
        return await this.updateAgent(agentId, configFields);
      } else if (cloneFrom) {
        // Clone from existing agent
        return await this.cloneAgent(cloneFrom, configFields);
      } else {
        // Create new agent
        return await this.createAgent(configFields);
      }
    } catch (error) {
      return this.createErrorResult(`Failed to create/update agent: ${error}`, { windowId: 'system' });
    }
  }

  private async createAgent(config: Record<string, any>): Promise<CallToolResult> {
    const { name, systemPrompt, toolIds } = config;

    if (!name || !systemPrompt || !Array.isArray(toolIds)) {
      return this.createErrorResult(
        'For creating a new agent, name, systemPrompt, and toolIds are required. toolIds must be an array.',
        { windowId: 'system' }
      );
    }

    // Generate agent ID
    const agentId = `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

    // Create agent config
    const agentConfig = {
      ...config,
      id: agentId,
      shortDescription: config.shortDescription || systemPrompt.substring(0, 100),
    };

    this.logExecution('Creating new agent', {
      agentId,
      name,
      toolCount: toolIds.length,
    });

    const savedAgent = await this.agentManagementService!.createAgent(agentConfig);

    this.logExecution('Agent created successfully', { agentId: savedAgent.id });

    return this.createSuccessResult(
      {
        success: true,
        operation: 'created',
        agentId: savedAgent.id,
        config: savedAgent,
      },
      'system',
      `Agent created successfully:\n\nID: ${savedAgent.id}\nName: ${savedAgent.name}`
    );
  }

  private async updateAgent(agentId: string, updates: Record<string, any>): Promise<CallToolResult> {
    // Get existing agent
    const existingAgent = await this.agentManagementService!.getAgent(agentId);
    if (!existingAgent) {
      return this.createErrorResult(`Agent not found: ${agentId}`, { windowId: 'system' });
    }

    this.logExecution('Updating agent', {
      agentId,
      updateFields: Object.keys(updates),
    });

    // Validate tool IDs if provided
    if (updates.toolIds && Array.isArray(updates.toolIds)) {
      const invalidTools: string[] = [];
      for (const toolId of updates.toolIds) {
        const tool = await this.toolRegistry?.getTool(toolId as any);
        if (!tool) {
          invalidTools.push(toolId);
        }
      }
      if (invalidTools.length > 0) {
        return this.createErrorResult(`Invalid tool IDs: ${invalidTools.join(', ')}`, { windowId: 'system' });
      }
    }

    // Track changes
    const changes: any[] = [];
    const mergedConfig = deepMergeWithNull({ ...existingAgent }, updates);

    for (const [key, newValue] of Object.entries(updates)) {
      const oldValue = (existingAgent as any)[key];
      if (newValue === null) {
        changes.push({ field: key, action: 'removed', from: oldValue });
      } else if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
        changes.push({ field: key, action: 'updated', from: oldValue, to: newValue });
      }
    }

    // Remove fields that should not be changed
    delete mergedConfig.id; // Don't change the ID

    // Save updated agent
    const updatedAgent = await this.agentManagementService!.updateAgent(agentId, mergedConfig);

    this.logExecution('Agent updated successfully', {
      agentId,
      changeCount: changes.length,
    });

    return this.createSuccessResult(
      {
        success: true,
        operation: 'updated',
        agentId: updatedAgent.id,
        config: updatedAgent,
        changes,
      },
      'system',
      `Agent updated successfully:\n\nID: ${updatedAgent.id}\nChanges: ${changes.length} field(s) modified`
    );
  }

  private async cloneAgent(sourceAgentId: string, overrides: Record<string, any>): Promise<CallToolResult> {
    // Get the source agent
    const sourceAgent = await this.agentManagementService!.getAgent(sourceAgentId);
    if (!sourceAgent) {
      return this.createErrorResult(`Source agent not found: ${sourceAgentId}`, { windowId: 'system' });
    }

    this.logExecution('Cloning agent', {
      sourceAgentId,
      sourceName: sourceAgent.name,
      hasOverrides: Object.keys(overrides).length > 0,
    });

    // Generate new agent ID
    const agentId = `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

    // Deep merge source config with overrides
    const clonedConfig = deepMergeWithNull({ ...sourceAgent }, {
      ...overrides,
      id: agentId,
      name: overrides.name ?? `${sourceAgent.name} (Copy)`,
    });

    // Create the new agent
    const savedAgent = await this.agentManagementService!.createAgent(clonedConfig);

    this.logExecution('Agent cloned successfully', {
      sourceAgentId,
      newAgentId: savedAgent.id,
      newName: savedAgent.name,
    });

    return this.createSuccessResult(
      {
        success: true,
        operation: 'cloned',
        agentId: savedAgent.id,
        config: savedAgent,
        clonedFrom: sourceAgentId,
      },
      'system',
      `Agent cloned successfully:\n\nNew ID: ${savedAgent.id}\nName: ${savedAgent.name}\nCloned from: ${sourceAgent.name} (${sourceAgentId})`
    );
  }
}
