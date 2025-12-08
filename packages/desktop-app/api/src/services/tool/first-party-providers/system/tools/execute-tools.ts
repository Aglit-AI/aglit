import * as http from 'http';
import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

interface ToolCall {
  toolName: string;
  parameters: Record<string, any>;
  x_aglit_ai_tool_reason?: string;
}

/**
 * Tool for executing multiple tools in parallel via the internal tools/execute endpoint.
 * Each tool goes through the full execution pipeline (middleware, events, etc.)
 * so the UI shows the actual tools being executed, not this wrapper.
 */
export class ExecuteToolsTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_execute_tools';
  }

  get name(): string {
    return 'p1_system_execute_tools';
  }

  get displayName(): string {
    return 'Execute Tools (Parallel)';
  }

  get description(): string {
    return `Execute multiple tools in parallel for faster task completion. Each tool goes through the full execution pipeline.

Usage:
1. Use p1_system_list_tools to discover available tools (returns full schemas)
2. Pass an array of {toolName, parameters} objects to execute concurrently

Example - Open browser and terminal simultaneously:
{
  "tools": [
    {"toolName": "p1_browser_navigate", "parameters": {"url": "https://example.com"}},
    {"toolName": "p1_terminal_open_terminal", "parameters": {}}
  ]
}

IMPORTANT: Each tool object needs toolName and parameters. The tools array goes at the TOP level.`;
  }

  get shortDescription(): string {
    return 'Execute multiple tools in parallel';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return true; // Nested tools will trigger their own approval workflows
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tools: {
          type: 'array',
          description: 'Array of tool calls to execute in parallel',
          items: {
            type: 'object',
            properties: {
              toolName: {
                type: 'string',
                description: 'Name of the tool to execute',
              },
              parameters: {
                type: 'object',
                description: 'Parameters to pass to the tool',
              },
              x_aglit_ai_tool_reason: {
                type: 'string',
                description: 'Brief explanation of why this tool is being executed',
              },
            },
            required: ['toolName', 'parameters'],
          },
        },
      },
      required: ['tools'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      description: 'Results from all executed tools',
      properties: {
        results: {
          type: 'array',
          description: 'Array of results from each tool execution',
          items: {
            type: 'object',
            properties: {
              toolName: { type: 'string' },
              success: { type: 'boolean' },
              result: { type: 'object' },
              error: { type: 'string' },
            },
          },
        },
        successCount: { type: 'number' },
        errorCount: { type: 'number' },
      },
    };
  }

  /**
   * Make an HTTP request to the internal tools/execute endpoint.
   */
  private executeViaEndpoint(
    agentId: string,
    toolName: string,
    toolArgs: Record<string, any>,
    sessionId: string,
    toolReason?: string
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';
      const requestBody = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        params: {
          name: toolName,
          arguments: {
            ...toolArgs,
            ...(toolReason ? { x_aglit_ai_tool_reason: toolReason } : {}),
          },
        },
        context: {
          sessionId,
          agentId,
        },
        _meta: {
          sessionId,
          conversationSessionId: sessionId,
        },
      });

      const options: http.RequestOptions = {
        hostname: 'localhost',
        port: parseInt(serverPort, 10),
        path: `/agents/${agentId}/tools/execute`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(requestBody),
        },
      };

      const req = http.request(options, res => {
        let data = '';
        res.on('data', chunk => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (parsed.error) {
              reject(new Error(parsed.error.message || 'Tool execution failed'));
            } else {
              resolve(parsed.result || parsed);
            }
          } catch {
            reject(new Error(`Failed to parse response: ${data}`));
          }
        });
      });

      req.on('error', error => {
        reject(error);
      });

      req.write(requestBody);
      req.end();
    });
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { tools } = args;

      if (!Array.isArray(tools) || tools.length === 0) {
        return this.createErrorResult('tools array is required and must not be empty', { windowId: 'system' });
      }

      const sessionId = context?.sessionId || `execute-tools-${Date.now()}`;
      const agentId = context?.agentId || 'root-agent';

      this.logExecution('Executing tools in parallel', {
        toolCount: tools.length,
        toolNames: tools.map((t: ToolCall) => t.toolName),
        agentId,
        sessionId,
      });

      // Execute all tools in parallel
      const promises = tools.map(async (toolCall: ToolCall) => {
        const { parameters = {}, x_aglit_ai_tool_reason } = toolCall;

        // Support toolName at top level OR inside parameters
        // Some models incorrectly nest all args inside parameters
        const effectiveToolName = toolCall.toolName || parameters.toolName;

        if (!effectiveToolName || typeof effectiveToolName !== 'string') {
          return {
            toolName: effectiveToolName || 'unknown',
            success: false,
            error: 'toolName is required',
            result: null,
          };
        }

        // Support x_aglit_ai_tool_reason at top level OR inside parameters
        // Some models incorrectly put the reason inside parameters
        const effectiveReason =
          x_aglit_ai_tool_reason ||
          parameters.x_aglit_ai_tool_reason ||
          parameters.reason;

        // Clean up meta fields from parameters before passing to the inner tool
        const cleanedParameters = { ...parameters };
        delete cleanedParameters.x_aglit_ai_tool_reason;
        delete cleanedParameters.reason;
        delete cleanedParameters.toolName;

        try {
          const result = await this.executeViaEndpoint(
            agentId,
            effectiveToolName,
            cleanedParameters,
            sessionId,
            effectiveReason
          );
          return {
            toolName: effectiveToolName,
            success: !result?.isError,
            result,
            error: null,
          };
        } catch (error: any) {
          return {
            toolName: effectiveToolName,
            success: false,
            result: null,
            error: error.message || String(error),
          };
        }
      });

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.success).length;
      const errorCount = results.filter(r => !r.success).length;

      this.logExecution('Parallel tool execution completed', {
        total: results.length,
        successCount,
        errorCount,
      });

      return this.createSuccessResult(
        { results, successCount, errorCount },
        'system',
        `Executed ${results.length} tools: ${successCount} succeeded, ${errorCount} failed`
      );
    } catch (error: any) {
      return this.createErrorResult(`Failed to execute tools: ${error.message || error}`, { windowId: 'system' });
    }
  }
}
