"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ListToolNamesTool = void 0;
const base_agent_builder_tool_1 = require("../base-agent-builder-tool");
/**
 * Tool for listing all available tool names, optionally filtered by category
 * Essential for discovering what tools are available for agent configuration
 */
class ListToolNamesTool extends base_agent_builder_tool_1.BaseAgentBuilderTool {
    get id() {
        return 'list_tool_names';
    }
    get name() {
        return 'List Tool Names';
    }
    get description() {
        return 'Get a list of all available tool names, optionally filtered by category. Essential for discovering what tools are available for agent configuration.';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                category: {
                    type: 'string',
                    description: 'Optional category filter (e.g., "google", "browser", "system")'
                }
            },
            required: []
        };
    }
    get outputSchema() {
        return {
            type: 'object',
            properties: {
                tools: {
                    type: 'array',
                    description: 'List of tool names',
                    items: {
                        type: 'object',
                        properties: {
                            name: { type: 'string', description: 'Tool name' },
                            category: { type: 'string', description: 'Tool category' }
                        }
                    }
                },
                total: { type: 'number', description: 'Total number of tools' },
                category: { type: 'string', description: 'Filter category used' }
            },
            required: ['tools', 'total', 'category']
        };
    }
    async execute(args, context) {
        try {
            const { category } = args;
            this.ensureToolRegistry();
            // Get all tools from the registry
            const allTools = this.toolRegistry.getAllTools();
            // Filter by category if specified
            const filteredTools = category
                ? allTools.filter(tool => tool.category === category)
                : allTools;
            // Create lightweight tool name list
            const toolNames = filteredTools.map(tool => ({
                name: tool.id,
                category: tool.category
            }));
            this.logExecution('Listed tool names', {
                total: allTools.length,
                filtered: filteredTools.length,
                category: category || 'all'
            });
            const result = {
                tools: toolNames,
                total: filteredTools.length,
                category: category || 'all'
            };
            return this.createSuccessResult(result, `Found ${filteredTools.length} tools${category ? ` in category "${category}"` : ''}:\n\n${JSON.stringify(result, null, 2)}`);
        }
        catch (error) {
            return this.createErrorResult(`Failed to list tool names: ${error}`);
        }
    }
}
exports.ListToolNamesTool = ListToolNamesTool;
