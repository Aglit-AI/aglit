import { AgentToolContext, CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for creating new agent configurations with specified tools and settings
 * Use this to build agents tailored to specific use cases
 */
export class CreateAgentTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_create_agent';
  }

  get name(): string {
    return '1p_agent_builder_create_agent';
  }

  get description(): string {
    return 'Create a new agent configuration with specified tools and settings. Use this to build agents tailored to specific use cases.';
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

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        name: {
          type: 'string',
          description: 'Name of the new agent',
        },
        description: {
          type: 'string',
          description: 'Description of what the agent does',
        },
        toolIds: {
          type: 'array',
          description: 'Array of tool names to give the agent access to',
          items: { type: 'string' },
        },
        toolConfigurations: {
          type: 'array',
          description:
            'Optional overrides for specific tools. Provide one entry per tool you want to customize.',
          items: {
            type: 'object',
            required: ['toolId'],
            properties: {
              toolId: {
                type: 'string',
                description: 'Tool ID these overrides apply to',
              },
              customDescription: {
                type: 'string',
                description: 'Agent-specific description or usage guidance for the tool',
              },
              autoExecute: {
                type: 'boolean',
                description: 'Whether this tool should execute automatically without confirmation',
              },
              securitySettings: {
                type: 'object',
                description: 'Tool-specific security configuration (passed to tool providers)',
              },
              fixedInputs: {
                type: 'object',
                description:
                  'Preset inputs that should always be provided to the tool when executed',
              },
              tags: {
                type: 'array',
                description: 'Optional tags to categorize or search for customized tools',
                items: { type: 'string' },
              },
            },
          },
        },
      },
      required: ['name', 'description', 'toolIds'] as string[],
    };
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
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { name, description, toolIds, toolConfigurations = [] } = args;
      const legacyToolContext = args.toolIdToAgentSpecificToolContext;

      this.ensureAgentManagementService();

      if (!name || !description || !Array.isArray(toolIds)) {
        return this.createErrorResult(
          'name, description, and toolIds are required. toolIds must be an array.'
        );
      }

      // Validate tool IDs exist in registry, MCP providers, or custom tools
      const invalidTools: string[] = [];
      const validTools: string[] = [];

      for (const toolId of toolIds) {
        let isValid = false;

        // Check static registry
        const tool = await this.toolRegistry?.getTool(toolId as any);
        if (tool) {
          isValid = true;
        } else if (this.userToolsService) {
          // Check custom tools
          try {
            const customTool = await this.userToolsService.getCustomTool('default-user', toolId);
            if (customTool) {
              isValid = true;
              console.log(`✅ [CreateAgent] Found custom tool: ${toolId}`);
            }
          } catch (error) {
            console.warn(`⚠️ [CreateAgent] Error checking custom tool ${toolId}:`, error);
          }
        }

        if (isValid) {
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

      if (
        legacyToolContext &&
        typeof legacyToolContext === 'object' &&
        !Array.isArray(legacyToolContext)
      ) {
        Object.entries(legacyToolContext as Record<string, AgentToolContext>).forEach(
          ([toolId, context]) => {
            normalizedContext[toolId] = {
              ...(normalizedContext[toolId] || {}),
              ...context,
            };
          }
        );
      }

      const agentConfig = {
        id: agentId,
        name,
        description,
        toolIds: validTools,
        toolIdToAgentSpecificToolContext: normalizedContext,
      };

      this.logExecution('Creating new agent', {
        agentId,
        name,
        toolCount: validTools.length,
      });

      // Save to agent management service
      const savedAgent = await this.agentManagementService!.createAgent(agentConfig);

      // Validation results
      const validation = {
        toolsValidated: validTools.length,
        autoExecuteConfigured: Object.values(normalizedContext).filter(ctx => ctx.autoExecute)
          .length,
        agentIdGenerated: true,
        toolConfigurationsProcessed: Object.keys(normalizedContext).length,
        invalidToolConfigurations: invalidToolContextEntries,
      };

      const result = {
        agentId: savedAgent.id,
        config: savedAgent,
        validation,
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
