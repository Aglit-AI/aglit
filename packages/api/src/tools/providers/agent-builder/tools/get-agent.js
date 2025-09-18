"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GetAgentTool = void 0;
const base_agent_builder_tool_1 = require("../base-agent-builder-tool");
/**
 * Tool for getting detailed information about a specific agent by ID
 * Use this to understand agent capabilities and configuration
 */
class GetAgentTool extends base_agent_builder_tool_1.BaseAgentBuilderTool {
    get id() {
        return 'get_agent';
    }
    get name() {
        return 'Get Agent';
    }
    get description() {
        return 'Get detailed information about a specific agent by ID. Use this to understand agent capabilities and configuration.';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                agentId: {
                    type: 'string',
                    description: 'ID of the agent to retrieve'
                }
            },
            required: ['agentId']
        };
    }
    get outputSchema() {
        return {
            type: 'object',
            properties: {
                agent: {
                    type: 'object',
                    description: 'Detailed agent configuration',
                    properties: {
                        id: { type: 'string', description: 'Agent ID' },
                        name: { type: 'string', description: 'Agent name' },
                        description: { type: 'string', description: 'Agent description' },
                        model: { type: 'string', description: 'Model used by agent' },
                        toolIds: { type: 'array', items: { type: 'string' }, description: 'Tool IDs available to agent' },
                        agentSpecificToolContext: {
                            type: 'object',
                            description: 'Tool configuration overrides for this agent including descriptions, auto execute, and security settings'
                        }
                    }
                },
                found: { type: 'boolean', description: 'Whether the agent was found' }
            },
            required: ['agent', 'found']
        };
    }
    async execute(args, context) {
        try {
            const { agentId } = args;
            if (!agentId) {
                return this.createErrorResult('agentId is required');
            }
            this.logExecution('Getting agent', { agentId });
            const agent = await this.agentManagementService.getAgent(agentId);
            const result = {
                agent: agent,
                found: !!agent
            };
            if (!agent) {
                return this.createErrorResult(`Agent not found: ${agentId}`, { toolName: 'get_agent', result });
            }
            return this.createSuccessResult(result, `Agent details:\n\n${JSON.stringify(result, null, 2)}`);
        }
        catch (error) {
            return this.createErrorResult(`Failed to get agent: ${error}`);
        }
    }
}
exports.GetAgentTool = GetAgentTool;
