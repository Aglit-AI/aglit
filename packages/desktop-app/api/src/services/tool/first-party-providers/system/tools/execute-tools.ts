import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';
import { BaseRouter } from '../../../../../utils/base-router';

interface ToolCall {
  toolName: string;
  parameters: Record<string, any>;
  x_aglit_tool_reason?: string;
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
    return `Execute multiple tools in parallel. Pass array of {toolName, parameters} objects.`;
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
    const requestBody = {
      jsonrpc: '2.0',
      id: 1,
      params: {
        name: toolName,
        arguments: {
          ...toolArgs,
          ...(toolReason ? { x_aglit_tool_reason: toolReason } : {}),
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
    };

    return BaseRouter.handleApiRequest(
      {
        method: 'POST',
        path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
        body: requestBody,
      },
      { isIpc: true, allowError: true }
    ).then((result: any) => {
      if (result.statusCode >= 400) {
        const errorMessage =
          typeof result.body?.error?.message === 'string'
            ? result.body.error.message
            : typeof result.body?.error === 'string'
              ? result.body.error
              : `Tool execution failed: HTTP ${result.statusCode}`;
        throw new Error(errorMessage);
      }
      if (result.body?.error) {
        throw new Error(result.body.error.message || 'Tool execution failed');
      }
      return result.body?.result || result.body;
    });
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { tools } = args;

      if (!Array.isArray(tools) || tools.length === 0) {
        return this.createErrorResult('tools array is required and must not be empty', {
          windowId: 'system',
        });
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
        const { parameters = {}, x_aglit_tool_reason } = toolCall;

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

        // Support x_aglit_tool_reason at top level OR inside parameters
        // Some models incorrectly put the reason inside parameters
        const effectiveReason = x_aglit_tool_reason || parameters.x_aglit_tool_reason;

        // Clean up meta fields from parameters before passing to the inner tool
        const cleanedParameters = { ...parameters };
        delete cleanedParameters.x_aglit_tool_reason;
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
      return this.createErrorResult(`Failed to execute tools: ${error.message || error}`, {
        windowId: 'system',
      });
    }
  }
}
