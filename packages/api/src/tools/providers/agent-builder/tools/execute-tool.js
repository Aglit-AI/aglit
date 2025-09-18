"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ExecuteToolTool = void 0;
const base_agent_builder_tool_1 = require("../base-agent-builder-tool");
/**
 * Tool for testing any available tool for validation purposes
 * Use this to actively test integrations before recommending them
 */
class ExecuteToolTool extends base_agent_builder_tool_1.BaseAgentBuilderTool {
    get id() {
        return 'execute_tool';
    }
    get name() {
        return 'Execute Tool';
    }
    get description() {
        return 'Test any available tool for validation purposes. Use this to actively test integrations before recommending them.';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                toolName: {
                    type: 'string',
                    description: 'Name of the tool to execute'
                },
                parameters: {
                    type: 'object',
                    description: 'Parameters to pass to the tool'
                },
                testContext: {
                    type: 'object',
                    description: 'Optional test context and metadata',
                    properties: {
                        description: { type: 'string', description: 'Description of what this test is validating' },
                        expectedOutcome: { type: 'string', description: 'Expected outcome of the test' }
                    }
                }
            },
            required: ['toolName', 'parameters']
        };
    }
    get outputSchema() {
        return {
            type: 'object',
            properties: {
                success: { type: 'boolean', description: 'Whether the tool executed successfully' },
                result: { type: 'object', description: 'The tool execution result' },
                executionTime: { type: 'number', description: 'Execution time in milliseconds' },
                analysis: { type: 'string', description: 'Analysis of the execution result' },
                errors: { type: 'array', description: 'Any errors that occurred' }
            },
            required: ['success', 'result', 'executionTime', 'analysis', 'errors']
        };
    }
    async execute(args, context) {
        try {
            const { toolName, parameters = {}, testContext } = args;
            this.ensureToolRegistry();
            const tool = this.toolRegistry.getTool(toolName);
            if (!tool) {
                return this.createErrorResult(`Tool not found: ${toolName}`);
            }
            this.logExecution('Executing tool for testing', {
                toolName,
                testDescription: testContext?.description,
                expectedOutcome: testContext?.expectedOutcome
            });
            const startTime = Date.now();
            let executionResult;
            let success = false;
            let errors = [];
            try {
                // Execute the tool with provided parameters
                executionResult = await this.toolRegistry.executeToolTyped({
                    name: toolName,
                    arguments: parameters,
                    context: {
                        ...context,
                        userId: context?.userId || 'agent-builder-test',
                        chatId: context?.chatId || 'test-execution',
                        agentId: 'agent-builder'
                    }
                });
                success = !executionResult?.isError;
            }
            catch (toolError) {
                errors.push(toolError.message || 'Tool execution failed');
                executionResult = {
                    content: [{ type: 'text', text: `Tool execution error: ${toolError.message}` }],
                    isError: true
                };
            }
            const executionTime = Date.now() - startTime;
            // Analyze the execution result
            let analysis = '';
            if (success) {
                const contentSize = JSON.stringify(executionResult).length;
                analysis = `✅ Tool executed successfully in ${executionTime}ms. Result size: ${Math.round(contentSize / 1024)}KB.`;
                if (testContext?.expectedOutcome) {
                    analysis += ` Expected: ${testContext.expectedOutcome}`;
                }
            }
            else {
                analysis = `❌ Tool execution failed after ${executionTime}ms. Errors: ${errors.join(', ')}`;
            }
            const result = {
                success,
                result: executionResult,
                executionTime,
                analysis,
                errors,
                testContext: testContext || null,
                toolInfo: {
                    name: tool.id,
                    category: tool.category,
                    providerId: tool.providerId
                }
            };
            this.logExecution('Tool execution test completed', {
                success,
                executionTime,
                errors: errors.length
            });
            return this.createSuccessResult(result, `Tool execution test results:\n\n${JSON.stringify(result, null, 2)}`);
        }
        catch (error) {
            return this.createErrorResult(`Failed to execute tool test: ${error}`);
        }
    }
}
exports.ExecuteToolTool = ExecuteToolTool;
