"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GetToolDetailsTool = void 0;
const base_agent_builder_tool_1 = require("../base-agent-builder-tool");
/**
 * Tool for getting detailed information about specific tools
 * Use this to understand tool capabilities for agent configuration
 */
class GetToolDetailsTool extends base_agent_builder_tool_1.BaseAgentBuilderTool {
    get id() {
        return 'get_tool_details';
    }
    get name() {
        return 'Get Tool Details';
    }
    get description() {
        return 'Get detailed information about specific tools including schemas and descriptions. Use this to understand tool capabilities for agent configuration.';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                toolNames: {
                    type: 'array',
                    description: 'Array of tool names to get details for',
                    items: { type: 'string' }
                }
            },
            required: ['toolNames']
        };
    }
    get outputSchema() {
        return {
            type: 'object',
            properties: {
                tools: {
                    type: 'array',
                    description: 'Detailed tool information',
                    items: {
                        type: 'object',
                        properties: {
                            name: { type: 'string', description: 'Tool name' },
                            description: { type: 'string', description: 'Tool description' },
                            category: { type: 'string', description: 'Tool category' },
                            inputSchema: { type: 'object', description: 'Input parameter schema' },
                            outputSchema: { type: 'object', description: 'Output schema' },
                            requiresAuth: { type: 'boolean', description: 'Whether tool requires authentication' }
                        }
                    }
                },
                requested: { type: 'number', description: 'Number of tools requested' },
                found: { type: 'number', description: 'Number of tools found' }
            },
            required: ['tools', 'requested', 'found']
        };
    }
    async execute(args, context) {
        try {
            const { toolNames } = args;
            this.ensureToolRegistry();
            if (!Array.isArray(toolNames)) {
                return this.createErrorResult('toolNames must be an array');
            }
            const toolDetails = [];
            const notFound = [];
            for (const toolName of toolNames) {
                const tool = this.toolRegistry.getTool(toolName);
                if (tool) {
                    // Create detailed tool information (excluding execute function)
                    const toolDetail = {
                        name: tool.id,
                        description: tool.description,
                        category: tool.category,
                        inputSchema: tool.inputSchema,
                        outputSchema: tool.outputSchema,
                        requiresAuth: tool.requiresAuth || false,
                        providerId: tool.providerId
                    };
                    toolDetails.push(toolDetail);
                }
                else {
                    notFound.push(toolName);
                }
            }
            this.logExecution('Retrieved tool details', {
                requested: toolNames.length,
                found: toolDetails.length,
                notFound: notFound.length
            });
            const result = {
                tools: toolDetails,
                requested: toolNames.length,
                found: toolDetails.length,
                notFound
            };
            let message = `Retrieved details for ${toolDetails.length} out of ${toolNames.length} tools:\n\n${JSON.stringify(result, null, 2)}`;
            if (notFound.length > 0) {
                message += `\n\nTools not found: ${notFound.join(', ')}`;
            }
            return this.createSuccessResult(result, message);
        }
        catch (error) {
            return this.createErrorResult(`Failed to get tool details: ${error}`);
        }
    }
}
exports.GetToolDetailsTool = GetToolDetailsTool;
