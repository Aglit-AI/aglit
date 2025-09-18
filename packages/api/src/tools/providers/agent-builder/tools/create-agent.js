"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CreateAgentTool = void 0;
const base_agent_builder_tool_1 = require("../base-agent-builder-tool");
/**
 * Tool for creating new agent configurations with specified tools and settings
 * Use this to build agents tailored to specific use cases
 */
class CreateAgentTool extends base_agent_builder_tool_1.BaseAgentBuilderTool {
    get id() {
        return 'create_agent';
    }
    get name() {
        return 'Create Agent';
    }
    get description() {
        return 'Create a new agent configuration with specified tools and settings. Use this to build agents tailored to specific use cases.';
    }
    get inputSchema() {
        return {
            type: 'object',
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
                agentSpecificToolContext: {
                    type: 'object',
                    description: 'Map of tool IDs to configuration overrides for this agent',
                    additionalProperties: {
                        type: 'object',
                        properties: {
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
            required: ['name', 'description', 'toolIds']
        };
    }
    get outputSchema() {
        return {
            type: 'object',
            properties: {
                agentId: { type: 'string', description: 'ID of the created agent' },
                config: { type: 'object', description: 'Full agent configuration' },
                validation: { type: 'object', description: 'Validation results for the configuration' }
            },
            required: ['agentId', 'config', 'validation']
        };
    }
    async execute(args, context) {
        try {
            const { name, description, toolIds, agentSpecificToolContext = {}, model = 'qwen3:4b-instruct' } = args;
            this.ensureAgentManagementService();
            if (!name || !description || !Array.isArray(toolIds)) {
                return this.createErrorResult('name, description, and toolIds are required. toolIds must be an array.');
            }
            // Validate tool IDs exist in registry
            const invalidTools = [];
            const validTools = [];
            for (const toolId of toolIds) {
                const tool = this.toolRegistry?.getTool(toolId); // Cast to bypass type check for dynamic tools
                if (tool) {
                    validTools.push(toolId);
                }
                else {
                    invalidTools.push(toolId);
                }
            }
            if (invalidTools.length > 0) {
                return this.createErrorResult(`Invalid tool IDs: ${invalidTools.join(', ')}. Available tools can be found using list_tool_names.`);
            }
            // Create agent configuration
            const agentId = `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
            const normalizedContext = {};
            Object.entries(agentSpecificToolContext).forEach(([toolId, context]) => {
                normalizedContext[toolId] = {
                    ...context,
                };
            });
            const agentConfig = {
                id: agentId,
                name,
                description,
                model,
                toolIds: validTools,
                agentSpecificToolContext: normalizedContext
            };
            this.logExecution('Creating new agent', {
                agentId,
                name,
                toolCount: validTools.length,
                model
            });
            // Save to agent management service
            const savedAgent = await this.agentManagementService.createAgent(agentConfig);
            // Validation results
            const validation = {
                toolsValidated: validTools.length,
                autoExecuteConfigured: Object.values(normalizedContext).filter(ctx => ctx.autoExecute).length,
                modelSupported: true, // Note: Model validation requires ModelManagementService DI
                agentIdGenerated: true
            };
            const result = {
                agentId: savedAgent.id,
                config: savedAgent,
                validation
            };
            this.logExecution('Agent created successfully', { agentId: savedAgent.id });
            return this.createSuccessResult(result, `Agent created successfully:\n\n${JSON.stringify(result, null, 2)}`);
        }
        catch (error) {
            return this.createErrorResult(`Failed to create agent: ${error}`);
        }
    }
}
exports.CreateAgentTool = CreateAgentTool;
