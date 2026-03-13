import { CallToolResult } from '@aglit-ai/types';
import { randomUUID } from 'crypto';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';
import { BaseRouter } from '../../../../../utils/base-router';

interface ToolCall {
  toolName: string;
  parameters: Record<string, any>;
  x_aglit_ai_tool_reason?: string;
  x_aglit_ai_approval_request?: string;
  toolExecutionId?: string;
  tool_execution_id?: string;
}

const getResultText = (result: any): string => {
  const content = result?.content;
  if (Array.isArray(content)) {
    return content
      .map((entry: any) => (typeof entry?.text === 'string' ? entry.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  if (typeof content === 'string') {
    return content;
  }
  if (typeof result?.text === 'string') {
    return result.text;
  }
  return '';
};

const detectAgentToolFailure = (result: any): string | null => {
  if (!result || typeof result !== 'object') {
    return null;
  }

  const meta = result?._meta && typeof result._meta === 'object' ? result._meta : {};
  if ((meta as Record<string, unknown>).agentToolError === true) {
    return 'agent_tool_error';
  }

  const exitCode = (meta as Record<string, unknown>).exitCode;
  const recovered = (meta as Record<string, unknown>).recoveredFromNonZeroExit;
  if (typeof exitCode === 'number' && exitCode !== 0 && recovered !== true) {
    return `non_zero_exit_${exitCode}`;
  }

  const text = getResultText(result);
  if (
    /\bCommand failed:/i.test(text) ||
    /\battachment_upload_failed\b/i.test(text) ||
    /\bChild tool failure:/i.test(text)
  ) {
    return 'tool_output_reported_failure';
  }

  return null;
};

/**
 * Tool for executing multiple tools in parallel via the internal tools/execute endpoint.
 * Each tool goes through the full execution pipeline (middleware, events, etc.)
 * so the UI shows the actual tools being executed, not this wrapper.
 */
export class ExecuteToolsTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'system_execute_tools_internal';
  }

  get name(): string {
    return 'system_execute_tools_internal';
  }

  get displayName(): string {
    return 'Execute Tools (Parallel)';
  }

  get description(): string {
    return `Execute multiple tools in parallel. Pass array of {toolName, parameters} objects. For the wrapper call itself, always set x_aglit_ai_tool_reason and x_aglit_ai_approval_request to a concise aggregate summary of the whole batch, describing what all child tools are doing together rather than repeating a single child tool.`;
  }

  get shortDescription(): string {
    return 'Execute multiple tools in parallel with one aggregate batch summary';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  /**
   * Make an HTTP request to the internal tools/execute endpoint.
   */
  private executeViaEndpoint(
    agentId: string,
    toolName: string,
    toolArgs: Record<string, any>,
    sessionId: string,
    toolReason?: string,
    requestedToolExecutionId?: string
  ): Promise<any> {
    const requestBody = {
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
        // Ensure child tools participate in desktop approval flows when required.
        useDesktopApprovals: true,
        ...(requestedToolExecutionId ? { requestedToolExecutionId } : {}),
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

  private buildApprovalRequest(
    toolName: string,
    toolReason?: string,
    explicitApprovalRequest?: string
  ): string {
    const explicit = explicitApprovalRequest?.trim();
    if (explicit) {
      return explicit;
    }

    const reason = toolReason?.trim();
    if (reason) {
      return `Can I ${reason.replace(/[?.!]+$/g, '').trim()}?`;
    }

    const normalizedTool = toolName
      .replace(/^p\d+_/, '')
      .replace(/^custom_web_/, '')
      .replace(/_/g, ' ')
      .trim();
    return normalizedTool ? `Can I use ${normalizedTool}?` : 'Can I run this tool?';
  }

  private dispatchViaEndpoint(
    agentId: string,
    toolName: string,
    toolArgs: Record<string, any>,
    sessionId: string,
    toolReason?: string,
    requestedToolExecutionId?: string
  ): void {
    void this.executeViaEndpoint(
      agentId,
      toolName,
      toolArgs,
      sessionId,
      toolReason,
      requestedToolExecutionId
    ).catch((error: any) => {
      this.logExecution('Fire-and-forget tool dispatch failed', {
        agentId,
        sessionId,
        toolName,
        requestedToolExecutionId,
        error: error?.message || String(error),
      });
    });
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { tools } = args;
      const waitForResults = args.waitForResults === true || args.wait_for_results === true;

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
        mode: waitForResults ? 'await_results' : 'fire_and_forget',
      });

      // Execute all tools in parallel (await mode).
      if (waitForResults) {
        const promises = tools.map(async (toolCall: ToolCall) => {
          const { parameters = {}, x_aglit_ai_tool_reason, x_aglit_ai_approval_request } = toolCall;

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
          const effectiveReason = x_aglit_ai_tool_reason || parameters.x_aglit_ai_tool_reason;
          const effectiveApprovalRequest =
            x_aglit_ai_approval_request ||
            parameters.x_aglit_ai_approval_request ||
            parameters.x_aglit_approval_request;
          const requestedToolExecutionIdRaw =
            toolCall.toolExecutionId || toolCall.tool_execution_id || parameters.toolExecutionId;
          const requestedToolExecutionId =
            typeof requestedToolExecutionIdRaw === 'string' && requestedToolExecutionIdRaw.trim()
              ? requestedToolExecutionIdRaw.trim()
              : undefined;

          // Clean up meta fields from parameters before passing to the inner tool
          const cleanedParameters = { ...parameters };
          delete cleanedParameters.x_aglit_ai_tool_reason;
          delete cleanedParameters.toolName;
          delete cleanedParameters.toolExecutionId;
          delete cleanedParameters.tool_execution_id;
          if (
            typeof cleanedParameters.x_aglit_ai_approval_request !== 'string' ||
            cleanedParameters.x_aglit_ai_approval_request.trim().length === 0
          ) {
            cleanedParameters.x_aglit_ai_approval_request = this.buildApprovalRequest(
              effectiveToolName,
              effectiveReason,
              effectiveApprovalRequest
            );
          }

          try {
            const result = await this.executeViaEndpoint(
              agentId,
              effectiveToolName,
              cleanedParameters,
              sessionId,
              effectiveReason,
              requestedToolExecutionId
            );
            const detectedFailure = detectAgentToolFailure(result);
            return {
              toolName: effectiveToolName,
              success: !result?.isError && !detectedFailure,
              result,
              error: detectedFailure,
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
          mode: 'await_results',
        });

        return this.createSuccessResult(
          { mode: 'await_results', results, successCount, errorCount },
          'system',
          `Executed ${results.length} tools: ${successCount} succeeded, ${errorCount} failed`
        );
      }

      // Fire-and-forget mode: dispatch all tools and return execution IDs immediately.
      const dispatchResults = tools.map((toolCall: ToolCall) => {
        const { parameters = {}, x_aglit_ai_tool_reason, x_aglit_ai_approval_request } = toolCall;

        // Support toolName at top level OR inside parameters
        // Some models incorrectly nest all args inside parameters
        const effectiveToolName = toolCall.toolName || parameters.toolName;

        if (!effectiveToolName || typeof effectiveToolName !== 'string') {
          return {
            toolName: effectiveToolName || 'unknown',
            dispatched: false,
            error: 'toolName is required',
            toolExecutionId: null,
          };
        }

        // Support x_aglit_ai_tool_reason at top level OR inside parameters
        // Some models incorrectly put the reason inside parameters
        const effectiveReason = x_aglit_ai_tool_reason || parameters.x_aglit_ai_tool_reason;
        const effectiveApprovalRequest =
          x_aglit_ai_approval_request ||
          parameters.x_aglit_ai_approval_request ||
          parameters.x_aglit_approval_request;
        const requestedToolExecutionIdRaw =
          toolCall.toolExecutionId || toolCall.tool_execution_id || parameters.toolExecutionId;
        const requestedToolExecutionId =
          typeof requestedToolExecutionIdRaw === 'string' && requestedToolExecutionIdRaw.trim()
            ? requestedToolExecutionIdRaw.trim()
            : randomUUID();

        // Clean up meta fields from parameters before passing to the inner tool
        const cleanedParameters = { ...parameters };
        delete cleanedParameters.x_aglit_ai_tool_reason;
        delete cleanedParameters.toolName;
        delete cleanedParameters.toolExecutionId;
        delete cleanedParameters.tool_execution_id;
        if (
          typeof cleanedParameters.x_aglit_ai_approval_request !== 'string' ||
          cleanedParameters.x_aglit_ai_approval_request.trim().length === 0
        ) {
          cleanedParameters.x_aglit_ai_approval_request = this.buildApprovalRequest(
            effectiveToolName,
            effectiveReason,
            effectiveApprovalRequest
          );
        }

        this.dispatchViaEndpoint(
          agentId,
          effectiveToolName,
          cleanedParameters,
          sessionId,
          effectiveReason,
          requestedToolExecutionId
        );

        return {
          toolName: effectiveToolName,
          dispatched: true,
          toolExecutionId: requestedToolExecutionId,
          sessionId,
          agentId,
          error: null,
        };
      });

      const dispatchedCount = dispatchResults.filter(r => r.dispatched).length;
      const errorCount = dispatchResults.filter(r => !r.dispatched).length;

      this.logExecution('Parallel tool execution completed', {
        total: dispatchResults.length,
        dispatchedCount,
        errorCount,
        mode: 'fire_and_forget',
      });

      return this.createSuccessResult(
        {
          mode: 'fire_and_forget',
          results: dispatchResults,
          dispatchedCount,
          errorCount,
          nextStep:
            'Use p1_system action="wait" with tool_execution_id, then p1_system action="view_tool_result" with toolExecutionId to read final output.',
        },
        'system',
        `Dispatched ${dispatchResults.length} tools: ${dispatchedCount} queued, ${errorCount} invalid`
      );
    } catch (error: any) {
      return this.createErrorResult(`Failed to execute tools: ${error.message || error}`, {
        windowId: 'system',
      });
    }
  }
}
