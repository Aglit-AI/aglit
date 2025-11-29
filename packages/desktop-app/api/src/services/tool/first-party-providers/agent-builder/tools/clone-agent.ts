import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import agentConfigSchema from '@aglit-ai/types/schema/agent-config.schema.json';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for cloning an existing agent with optional overrides.
 * Uses the AgentConfigReference schema for override fields.
 */
export class CloneAgentTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_agent_builder_clone_agent';
  }

  get name(): string {
    return 'p1_agent_builder_clone_agent';
  }

  get description(): string {
    return `Clone an existing agent to create a new agent with the same configuration. Creates a complete copy including all tools, system prompt, security settings, and other configurations. You can optionally override any field from the AgentConfigReference schema.`;
  }

  get shortDescription(): string {
    return 'Clone an agent with optional overrides';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get inputSchema(): ExtendedJSONSchema {
    // Use the schema directly, add sourceAgentId as required
    return {
      ...agentConfigSchema,
      properties: {
        sourceAgentId: {
          type: 'string',
          description: 'ID of the agent to clone (e.g., "root-agent")',
        },
        ...agentConfigSchema.properties,
      },
      required: ['sourceAgentId'],
    } as unknown as ExtendedJSONSchema;
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean', description: 'Whether the clone was successful' },
        agentId: { type: 'string', description: 'ID of the newly cloned agent' },
        name: { type: 'string', description: 'Name of the cloned agent' },
        config: { type: 'object', description: 'Full configuration of the cloned agent' },
      },
      required: ['success', 'agentId', 'name', 'config'] as string[],
    };
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { sourceAgentId, ...overrides } = args;

      if (!sourceAgentId) {
        return this.createErrorResult('sourceAgentId is required');
      }

      this.ensureAgentManagementService();

      // Get the source agent
      const sourceAgent = await this.agentManagementService!.getAgent(sourceAgentId);
      if (!sourceAgent) {
        return this.createErrorResult(`Source agent not found: ${sourceAgentId}`);
      }

      this.logExecution('Cloning agent', {
        sourceAgentId,
        sourceName: sourceAgent.name,
        hasOverrides: Object.keys(overrides).length > 0,
      });

      // Generate new agent ID
      const agentId = `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

      // Build the cloned agent config - spread source, then overrides
      const clonedConfig = {
        ...sourceAgent,
        ...overrides,
        id: agentId,
        name: overrides.name ?? `${sourceAgent.name} (Copy)`,
      };

      // Create the new agent
      const savedAgent = await this.agentManagementService!.createAgent(clonedConfig);

      this.logExecution('Agent cloned successfully', {
        sourceAgentId,
        newAgentId: savedAgent.id,
        newName: savedAgent.name,
      });

      const result = {
        success: true,
        agentId: savedAgent.id,
        name: savedAgent.name,
        config: savedAgent,
        clonedFrom: sourceAgentId,
      };

      return this.createSuccessResult(
        result,
        `Agent cloned successfully:\n\nNew Agent ID: ${savedAgent.id}\nName: ${savedAgent.name}\nCloned from: ${sourceAgent.name} (${sourceAgentId})`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to clone agent: ${error}`);
    }
  }
}
