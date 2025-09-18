"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ListAgentsTool = void 0;
const base_agent_builder_tool_1 = require("../base-agent-builder-tool");
/**
 * Tool for listing all available agents in the system
 * Use this to discover existing agents and their capabilities
 */
class ListAgentsTool extends base_agent_builder_tool_1.BaseAgentBuilderTool {
    get id() {
        return 'list_agents';
    }
    get name() {
        return 'List Agents';
    }
    get description() {
        return 'List all available agents in the system. Use this to discover existing agents and their capabilities.';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                includeUserCreated: {
                    type: 'boolean',
                    description: 'Whether to include user-created agents (default: true)',
                    default: true
                }
            },
            required: []
        };
    }
    get outputSchema() {
        return {
            type: 'object',
            properties: {
                agents: {
                    type: 'array',
                    description: 'Array of agent configurations',
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', description: 'Agent ID' },
                            name: { type: 'string', description: 'Agent name' },
                            description: { type: 'string', description: 'Agent description' },
                            model: { type: 'string', description: 'Model used by agent' },
                            toolIds: { type: 'array', items: { type: 'string' }, description: 'Tool IDs available to agent' },
                            agentSpecificToolContext: {
                                type: 'object',
                                description: 'Tool configuration overrides for each agent'
                            }
                        }
                    }
                },
                total: { type: 'number', description: 'Total number of agents' }
            },
            required: ['agents', 'total']
        };
    }
    async execute(args, context) {
        try {
            const { includeUserCreated = true } = args;
            this.logExecution('Listing agents', { includeUserCreated });
            const agents = await this.agentManagementService.getAllAgents();
            const result = {
                agents: agents,
                total: agents.length
            };
            return this.createSuccessResult(result, `Found ${agents.length} agents:\n\n${JSON.stringify(result, null, 2)}`);
        }
        catch (error) {
            return this.createErrorResult(`Failed to list agents: ${error}`);
        }
    }
}
exports.ListAgentsTool = ListAgentsTool;
