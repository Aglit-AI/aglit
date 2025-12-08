import { CallToolResult } from '@aglit-ai/types';
import * as http from 'http';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for executing any available tool via the internal tools/execute endpoint.
 * This routes the nested tool through the full execution pipeline (middleware, events, etc.)
 * so the UI shows the actual tool being executed, not this wrapper.
 */
export class ExecuteToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_execute_tool';
  }

  get name(): string {
    return 'p1_system_execute_tool';
  }

  get description(): string {
    return `Execute any available tool by name. This is the primary way to invoke tools like browser, terminal, desktop, file, and all other first-party tools.

Usage:
1. Use p1_system_list_tools to discover available tools (returns full schemas)
2. Call this tool with toolName and parameters matching the tool's inputSchema

Example - Navigate browser:
{
  "toolName": "p1_browser_navigate",
  "parameters": {
    "url": "https://example.com"
  }
}

Example - Open terminal and run command:
{
  "toolName": "p1_terminal_open_terminal",
  "parameters": {
    "x_aglit_ai_tool_reason": "Open terminal to run script."
  }
}
Then:
{
  "toolName": "p1_terminal_type",
  "parameters": {
    "text": "ls -la\\r"
    "x_aglit_ai_tool_reason": "Listing files"
  }
}

IMPORTANT: The toolName goes at the TOP level, NOT inside parameters.`;
  }

  get shortDescription(): string {
    return 'Execute any available tool by name';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return true; // Nested tool will trigger its own approval workflow
  }

  get inputSchema() {
    return {
      type: 'object' as const,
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
          description:
            'Brief explanation of why this tool is being executed (propagated to the nested tool)',
        },
        testContext: {
          type: 'object',
          description: 'Optional test context and metadata',
          properties: {
            description: {
              type: 'string',
              description: 'Description of what this test is validating',
            },
            expectedOutcome: { type: 'string', description: 'Expected outcome of the test' },
          },
        },
      },
      required: ['toolName', 'parameters'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      description: 'Verbatim response from the executed tool',
      properties: {
        content: {
          type: 'array',
          description: 'Tool response content blocks',
        },
        isError: {
          type: 'boolean',
          description: 'Whether the tool execution resulted in an error',
        },
      },
    };
  }

  /**
   * Make an HTTP request to the internal tools/execute endpoint.
   * This ensures the nested tool goes through the full execution pipeline.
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
      const { parameters = {}, x_aglit_ai_tool_reason } = args;

      // Support toolName at top level OR inside parameters
      // Some models incorrectly nest all args inside parameters
      const effectiveToolName = args.toolName || parameters.toolName;

      if (!effectiveToolName || typeof effectiveToolName !== 'string') {
        return this.createErrorResult('toolName is required', { windowId: 'system' });
      }

      // Support x_aglit_ai_tool_reason at top level OR inside parameters
      // Some models incorrectly put the reason inside parameters
      const effectiveReason =
        x_aglit_ai_tool_reason || parameters.x_aglit_ai_tool_reason || parameters.reason;

      // Clean up meta fields from parameters before passing to the inner tool
      const cleanedParameters = { ...parameters };
      delete cleanedParameters.x_aglit_ai_tool_reason;
      delete cleanedParameters.reason;
      delete cleanedParameters.toolName;

      const sessionId = context?.sessionId || `execute-tool-${Date.now()}`;
      const agentId = context?.agentId || 'root-agent';

      this.logExecution('Proxying tool execution', {
        toolName: effectiveToolName,
        agentId,
        sessionId,
      });

      // Execute via the internal HTTP endpoint so it goes through the full pipeline
      // This means the nested tool will emit its own tool_start/tool_complete events
      // We just proxy the verbatim response back
      const result = await this.executeViaEndpoint(
        agentId,
        effectiveToolName,
        cleanedParameters,
        sessionId,
        effectiveReason
      );

      // Return the verbatim response from the nested tool
      return result as CallToolResult;
    } catch (error: any) {
      return this.createErrorResult(`Failed to execute tool: ${error.message || error}`, { windowId: 'system' });
    }
  }
}
