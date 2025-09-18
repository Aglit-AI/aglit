"use strict";
/**
 * Background Monitoring Tools
 *
 * Provides universal monitoring and control capabilities for background tool executions,
 * extending the existing Bash monitoring pattern (BashOutput, KillShell) to all tool types.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.BackgroundMonitoringProvider = void 0;
class BackgroundMonitoringProvider {
    constructor(backgroundManager) {
        this.backgroundManager = backgroundManager;
        this.name = 'background-monitoring';
        this.requiresAuth = false;
    }
    getTools() {
        return [
            {
                id: 'tool_output',
                name: 'tool_output',
                description: 'Monitor output from a background tool execution (similar to BashOutput). Returns new output since last check.',
                category: 'System',
                inputSchema: {
                    type: 'object',
                    properties: {
                        tool_execution_id: {
                            type: 'string',
                            description: 'The ID of the background tool execution to monitor'
                        },
                        filter: {
                            type: 'string',
                            description: 'Optional regex filter to show only lines matching the pattern'
                        }
                    },
                    required: ['tool_execution_id']
                }
            },
            {
                id: 'kill_tool_execution',
                name: 'kill_tool_execution',
                description: 'Cancel a running background tool execution (similar to KillShell). Stops the execution and cleans up resources.',
                category: 'System',
                inputSchema: {
                    type: 'object',
                    properties: {
                        tool_execution_id: {
                            type: 'string',
                            description: 'The ID of the background tool execution to cancel'
                        }
                    },
                    required: ['tool_execution_id']
                }
            },
            {
                id: 'list_active_tools',
                name: 'list_active_tools',
                description: 'List all active background tool executions (similar to /bashes command). Shows running, completed, and failed executions.',
                category: 'System',
                inputSchema: {
                    type: 'object',
                    properties: {
                        user_id: {
                            type: 'string',
                            description: 'User ID to filter executions (optional, defaults to current user)'
                        },
                        status_filter: {
                            type: 'string',
                            enum: ['all', 'running', 'completed', 'failed', 'cancelled', 'timeout'],
                            description: 'Filter executions by status (defaults to all)'
                        }
                    },
                    required: []
                }
            }
        ];
    }
    async executeTool(toolName, args, userConnection, context) {
        try {
            switch (toolName) {
                case 'tool_output':
                    return await this.getToolOutput(args, context);
                case 'kill_tool_execution':
                    return await this.killToolExecution(args, context);
                case 'list_active_tools':
                    return await this.listActiveTools(args, context);
                default:
                    throw new Error(`Unknown background monitoring tool: ${toolName}`);
            }
        }
        catch (error) {
            return {
                content: [{
                        type: 'text',
                        text: `Error in ${toolName}: ${error instanceof Error ? error.message : String(error)}`
                    }],
                isError: true
            };
        }
    }
    async getToolOutput(args, context) {
        const { tool_execution_id, filter } = args;
        const execution = this.backgroundManager.getExecution(tool_execution_id);
        if (!execution) {
            return {
                content: [{
                        type: 'text',
                        text: `❌ Background execution not found: ${tool_execution_id}`
                    }],
                isError: true
            };
        }
        // Check if user has access to this execution
        if (context?.userId && execution.userId !== context.userId) {
            return {
                content: [{
                        type: 'text',
                        text: `❌ Access denied: execution ${tool_execution_id} belongs to another user`
                    }],
                isError: true
            };
        }
        const output = this.backgroundManager.getExecutionOutput(tool_execution_id, filter);
        if (output.length === 0) {
            return {
                content: [{
                        type: 'text',
                        text: `📭 No output available for execution: ${tool_execution_id}\n\nExecution Status: ${execution.status}\nTool: ${execution.toolName}`
                    }],
                isError: false
            };
        }
        // Format output similar to BashOutput
        const outputText = output.map(entry => {
            const timestamp = entry.timestamp.toISOString().substr(11, 8); // HH:MM:SS
            const typeIcon = {
                progress: '🔄',
                result: '✅',
                error: '❌',
                log: '📝'
            }[entry.type] || '📄';
            return `[${timestamp}] ${typeIcon} ${entry.content}`;
        }).join('\n');
        return {
            content: [{
                    type: 'text',
                    text: `📊 Output from ${execution.toolName} (${tool_execution_id}):\n\nStatus: ${execution.status}\n\n${outputText}`
                }],
            isError: false,
            _meta: {
                executionId: tool_execution_id,
                status: execution.status,
                outputCount: output.length,
                execution
            }
        };
    }
    async killToolExecution(args, context) {
        const { tool_execution_id } = args;
        const execution = this.backgroundManager.getExecution(tool_execution_id);
        if (!execution) {
            return {
                content: [{
                        type: 'text',
                        text: `❌ Background execution not found: ${tool_execution_id}`
                    }],
                isError: true
            };
        }
        // Check if user has access to this execution
        if (context?.userId && execution.userId !== context.userId) {
            return {
                content: [{
                        type: 'text',
                        text: `❌ Access denied: execution ${tool_execution_id} belongs to another user`
                    }],
                isError: true
            };
        }
        const cancelled = this.backgroundManager.cancelExecution(tool_execution_id, 'cancelled');
        if (cancelled) {
            return {
                content: [{
                        type: 'text',
                        text: `🛑 Background execution cancelled: ${tool_execution_id}\n\nTool: ${execution.toolName}\nStatus: ${execution.status}`
                    }],
                isError: false,
                _meta: {
                    executionId: tool_execution_id,
                    cancelled: true,
                    execution
                }
            };
        }
        else {
            return {
                content: [{
                        type: 'text',
                        text: `⚠️ Could not cancel execution: ${tool_execution_id}\n\nReason: Execution is not running (status: ${execution.status})`
                    }],
                isError: false
            };
        }
    }
    async listActiveTools(args, context) {
        const { user_id, status_filter = 'all' } = args;
        const userId = user_id || context?.userId;
        if (!userId) {
            return {
                content: [{
                        type: 'text',
                        text: '❌ User ID is required to list background executions'
                    }],
                isError: true
            };
        }
        let executions = this.backgroundManager.getUserExecutions(userId);
        // Apply status filter
        if (status_filter !== 'all') {
            executions = executions.filter(exec => exec.status === status_filter);
        }
        if (executions.length === 0) {
            const filterText = status_filter === 'all' ? '' : ` with status '${status_filter}'`;
            return {
                content: [{
                        type: 'text',
                        text: `📭 No background tool executions found${filterText}`
                    }],
                isError: false
            };
        }
        // Sort by start time (newest first)
        executions.sort((a, b) => b.startTime.getTime() - a.startTime.getTime());
        // Format execution list
        const executionList = executions.map(exec => {
            const startTime = exec.startTime.toISOString().substr(0, 19).replace('T', ' ');
            const duration = exec.endTime
                ? `${Math.round((exec.endTime.getTime() - exec.startTime.getTime()) / 1000)}s`
                : `${Math.round((Date.now() - exec.startTime.getTime()) / 1000)}s`;
            const statusIcon = {
                running: '🔄',
                completed: '✅',
                failed: '❌',
                cancelled: '🛑',
                timeout: '⏰'
            }[exec.status] || '❓';
            return `${statusIcon} ${exec.id}\n   Tool: ${exec.toolName}\n   Status: ${exec.status}\n   Started: ${startTime}\n   Duration: ${duration}`;
        }).join('\n\n');
        const runningCount = executions.filter(e => e.status === 'running').length;
        const completedCount = executions.filter(e => e.status === 'completed').length;
        const failedCount = executions.filter(e => e.status === 'failed').length;
        return {
            content: [{
                    type: 'text',
                    text: `📊 Background Tool Executions (${executions.length} total)\n\n🔄 Running: ${runningCount} | ✅ Completed: ${completedCount} | ❌ Failed: ${failedCount}\n\n${executionList}`
                }],
            isError: false,
            _meta: {
                executions,
                counts: {
                    total: executions.length,
                    running: runningCount,
                    completed: completedCount,
                    failed: failedCount
                }
            }
        };
    }
}
exports.BackgroundMonitoringProvider = BackgroundMonitoringProvider;
