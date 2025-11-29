import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import agentConfigSchema from '@aglit-ai/types/schema/agent-config.schema.json';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for creating new agent configurations.
 * Uses the AgentConfigReference schema directly for input validation.
 */
export class CreateAgentTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_agent_builder_create_agent';
  }

  get name(): string {
    return 'p1_agent_builder_create_agent';
  }

  get description(): string {
    return `${agentConfigSchema.description} For cloning an existing agent with modifications, use clone_agent instead.`;
  }

  get shortDescription(): string {
    return 'Create new custom agents';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get inputSchema(): ExtendedJSONSchema {
    // Use the schema directly, just override required fields for creation
    return {
      ...agentConfigSchema,
      required: ['name', 'systemPrompt', 'toolIds'],
    } as unknown as ExtendedJSONSchema;
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: { type: 'string', description: 'ID of the created agent' },
        config: { type: 'object', description: 'Full agent configuration' },
        validation: { type: 'object', description: 'Validation results for the configuration' },
      },
      required: ['agentId', 'config', 'validation'] as string[],
    };
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { name, systemPrompt, toolIds } = args;

      this.ensureAgentManagementService();

      if (!name || !systemPrompt || !Array.isArray(toolIds)) {
        return this.createErrorResult(
          'name, systemPrompt, and toolIds are required. toolIds must be an array.'
        );
      }

      // Generate agent ID
      const agentId = `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

      // Create agent config from all provided args
      const agentConfig = {
        ...args,
        id: agentId,
        // Default shortDescription if not provided
        shortDescription: args.shortDescription || systemPrompt.substring(0, 100),
      };

      this.logExecution('Creating new agent', {
        agentId,
        name,
        toolCount: toolIds.length,
      });

      // Save to agent management service
      const savedAgent = await this.agentManagementService!.createAgent(agentConfig);

      const result = {
        agentId: savedAgent.id,
        config: savedAgent,
        validation: {
          toolsConfigured: toolIds.length,
          agentIdGenerated: true,
        },
      };

      this.logExecution('Agent created successfully', { agentId: savedAgent.id });

      return this.createSuccessResult(
        result,
        `Agent created successfully:\n\n${JSON.stringify(result, null, 2)}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to create agent: ${error}`);
    }
  }
}
