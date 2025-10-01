import { AgentToolContext, CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-registry';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for creating new agent configurations with specified tools and settings
 * Use this to build agents tailored to specific use cases
 */
export class CreateAgentTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'create_agent';
  }

  get name(): string {
    return 'Create Agent';
  }

  get description(): string {
    return 'Create a new agent configuration with specified tools and settings. Use this to build agents tailored to specific use cases.';
  }

  get shortDescription(): string {
    return 'Create new custom agents';
  }

  get categories(): string[] {
    return ['Agent', 'Development', 'AI Tools'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        name: {
          type: 'string',
          description: 'Name of the new agent'
        },
        description: {
          type: 'string',
          description: 'Description of what the agent does'
        },
        toolIds: {
          type: 'array',
          description: 'Array of tool names to give the agent access to',
          items: { type: 'string' }
        },
        toolConfigurations: {
          type: 'array',
          description: 'Optional overrides for specific tools. Provide one entry per tool you want to customize.',
          items: {
            type: 'object',
            required: ['toolId'],
            properties: {
              toolId: {
                type: 'string',
                description: 'Tool ID these overrides apply to'
              },
              customDescription: {
                type: 'string',
                description: 'Agent-specific description or usage guidance for the tool'
              },
              autoExecute: {
                type: 'boolean',
                description: 'Whether this tool should execute automatically without confirmation'
              },
              securitySettings: {
                type: 'object',
                description: 'Tool-specific security configuration (passed to tool providers)'
              },
              fixedInputs: {
                type: 'object',
                description: 'Preset inputs that should always be provided to the tool when executed'
              },
              tags: {
                type: 'array',
                description: 'Optional tags to categorize or search for customized tools',
                items: { type: 'string' }
              }
            }
          }
        },
        model: {
          type: 'string',
          description: 'Model to use for this agent (optional)',
          default: 'qwen3:4b-instruct'
        }
      },
      required: ['name', 'description', 'toolIds'] as string[]
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: { type: 'string', description: 'ID of the created agent' },
        config: { type: 'object', description: 'Full agent configuration' },
        validation: { type: 'object', description: 'Validation results for the configuration' }
      },
      required: ['agentId', 'config', 'validation'] as string[]
    };
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const {
        name,
        description,
        toolIds,
        toolConfigurations = [],
        model = 'qwen3:4b-instruct'
      } = args;
      const legacyToolContext = args.toolIdToAgentSpecificToolContext;

      this.ensureAgentManagementService();

      if (!name || !description || !Array.isArray(toolIds)) {
        return this.createErrorResult('name, description, and toolIds are required. toolIds must be an array.');
      }

      // Validate tool IDs exist in registry
      const invalidTools: string[] = [];
      const validTools: string[] = [];

      for (const toolId of toolIds) {
        const tool = this.toolRegistry?.getTool(toolId as any); // Cast to bypass type check for dynamic tools
        if (tool) {
          validTools.push(toolId);
        } else {
          invalidTools.push(toolId);
        }
      }

      if (invalidTools.length > 0) {
        return this.createErrorResult(
          `Invalid tool IDs: ${invalidTools.join(', ')}. Available tools can be found using list_tool_names.`
        );
      }

      // Create agent configuration
      const agentId = `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const normalizedContext: Record<string, AgentToolContext> = {};
      const invalidToolContextEntries: string[] = [];

      if (Array.isArray(toolConfigurations)) {
        for (const configuration of toolConfigurations) {
          if (!configuration || typeof configuration !== 'object') {
            invalidToolContextEntries.push('non-object configuration entry');
            continue;
          }

          const { toolId, ...context } = configuration as Record<string, any>;

          if (!toolId || typeof toolId !== 'string') {
            invalidToolContextEntries.push(JSON.stringify(configuration));
            continue;
          }

          normalizedContext[toolId] = {
            ...(context as AgentToolContext),
          };
        }
      } else if (toolConfigurations !== undefined && toolConfigurations !== null) {
        invalidToolContextEntries.push('toolConfigurations must be an array');
      }

      if (legacyToolContext && typeof legacyToolContext === 'object' && !Array.isArray(legacyToolContext)) {
        Object.entries(legacyToolContext as Record<string, AgentToolContext>).forEach(([toolId, context]) => {
          normalizedContext[toolId] = {
            ...(normalizedContext[toolId] || {}),
            ...context,
          };
        });
      }

      const agentConfig = {
        id: agentId,
        name,
        description,
        model,
        toolIds: validTools,
        toolIdToAgentSpecificToolContext: normalizedContext
      };

      this.logExecution('Creating new agent', {
        agentId,
        name,
        toolCount: validTools.length,
        model
      });

      // Save to agent management service
      const savedAgent = await this.agentManagementService!.createAgent(agentConfig);

      // Validation results
      const validation = {
        toolsValidated: validTools.length,
        autoExecuteConfigured: Object.values(normalizedContext).filter(ctx => ctx.autoExecute).length,
        modelSupported: true, // Note: Model validation requires ModelManagementService DI
        agentIdGenerated: true,
        toolConfigurationsProcessed: Object.keys(normalizedContext).length,
        invalidToolConfigurations: invalidToolContextEntries
      };

      const result = {
        agentId: savedAgent.id,
        config: savedAgent,
        validation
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
