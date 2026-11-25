import * as crypto from 'crypto';
import { isHighRiskScore } from '@aglit-ai/runtime-api/provider/approval-policy';
import { Request, Response } from 'express';
import { AgentConfig, AgentToolContext, CallToolResult } from '@aglit-ai/types';
import { wasSessionUserCancelled } from '../chat/chat-orchestrator-service';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { normalizeToolIdentifier } from './employee-tool-support';
import { executeEmployeeTool, type ToolExecutionRequestContext } from './employee-tool-execution-request';
import { MIN_TOOL_TIMEOUT_SECONDS, GLOBAL_TOOL_TIMEOUT_SECONDS, DuplicateToolExecutionIdError, ToolExecutionCancelledError } from './employee-tool-execution-support';
import type { EmployeeToolExecutionPorts } from './employee-tool-execution-support';

/** Runs canonical runtime tool calls and owns cancellation and execution IDs. */
export class EmployeeToolExecution {

  constructor(private readonly ports: EmployeeToolExecutionPorts) {}

  activeToolExecutions: Map<string, Map<string, AbortController>> = new Map();


  normalizeTimeoutSeconds(value: unknown): number | null | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (value === null) {
      return null;
    }
    if (typeof value !== 'number' || Number.isNaN(value)) {
      return undefined;
    }
    if (!Number.isFinite(value) || value <= 0) {
      return null;
    }
    const rounded = Math.round(value);
    if (rounded <= 0) {
      return null;
    }
    return Math.max(MIN_TOOL_TIMEOUT_SECONDS, rounded);
  }


  resolveToolTimeoutMillis(
    agentConfig: AgentConfig | null | undefined,
    toolId?: string,
    toolArgs?: Record<string, any> | null
  ): number | null {
    if (this.shouldBypassToolResponseSoftTimeout(toolId, toolArgs)) {
      return null;
    }
    if (toolId && agentConfig?.toolIdToAgentSpecificToolContext) {
      const toolContext = agentConfig.toolIdToAgentSpecificToolContext[toolId] as
        | (AgentToolContext & { timeoutSeconds?: number | null })
        | undefined;
      const perToolSeconds = this.normalizeTimeoutSeconds(toolContext?.timeoutSeconds);
      if (perToolSeconds !== undefined) {
        return perToolSeconds === null ? null : perToolSeconds * 1000;
      }
    }

    const agentSeconds = this.normalizeTimeoutSeconds(agentConfig?.toolTimeoutSeconds);
    if (agentSeconds !== undefined) {
      return agentSeconds === null ? null : agentSeconds * 1000;
    }

    if (GLOBAL_TOOL_TIMEOUT_SECONDS === null) {
      return null;
    }

    return GLOBAL_TOOL_TIMEOUT_SECONDS * 1000;
  }


  isApprovalGatedToolCall(toolArgs?: Record<string, any> | null): boolean {
    const approvalRequest =
      (typeof toolArgs?.x_aglit_ai_approval_request === 'string'
        ? toolArgs.x_aglit_ai_approval_request.trim()
        : '') ||
      (typeof toolArgs?.x_aglit_approval_request === 'string'
        ? toolArgs.x_aglit_approval_request.trim()
        : '');
    if (approvalRequest.length > 0) {
      return true;
    }
    const riskScore = this.ports.extractToolRiskScore(toolArgs);
    return isHighRiskScore(riskScore);
  }


  shouldBypassToolResponseSoftTimeout(
    toolId?: string,
    toolArgs?: Record<string, any> | null
  ): boolean {
    if (this.isApprovalGatedToolCall(toolArgs)) {
      return true;
    }
    if (toolId !== 'p1_system') {
      return false;
    }

    const action = typeof toolArgs?.action === 'string' ? toolArgs.action : null;
    return (
      action === 'wait' ||
      action === 'request_clarification' ||
      action === 'respond_to_user' ||
      action === 'request_user_input'
    );
  }


  extractToolContext(meta: any): AgentToolContext | undefined {
    if (!meta || typeof meta !== 'object') {
      return undefined;
    }

    if (meta.toolContext && typeof meta.toolContext === 'object') {
      const context = meta.toolContext as AgentToolContext;
      if (
        !context.securitySettings &&
        meta.securitySettings &&
        typeof meta.securitySettings === 'object'
      ) {
        context.securitySettings = meta.securitySettings;
      }
      return context;
    }

    if (meta.securitySettings && typeof meta.securitySettings === 'object') {
      return { securitySettings: meta.securitySettings };
    }

    return undefined;
  }



  async executeAgentTool(req: Request, res: Response) {
    return executeEmployeeTool.call(this as unknown as ToolExecutionRequestContext, req, res);
  }


  registerActiveToolExecution(
    sessionId: string | undefined,
    toolExecutionId: string | null
  ): AbortController | null {
    if (!sessionId || !toolExecutionId) {
      return null;
    }
    let sessionMap = this.activeToolExecutions.get(sessionId);
    if (!sessionMap) {
      sessionMap = new Map();
      this.activeToolExecutions.set(sessionId, sessionMap);
    }
    if (sessionMap.has(toolExecutionId)) {
      return sessionMap.get(toolExecutionId) ?? null;
    }
    const controller = new AbortController();
    sessionMap.set(toolExecutionId, controller);
    return controller;
  }


  unregisterActiveToolExecution(
    sessionId: string | undefined,
    toolExecutionId: string | null
  ): void {
    if (!sessionId || !toolExecutionId) {
      return;
    }
    const sessionMap = this.activeToolExecutions.get(sessionId);
    if (!sessionMap) {
      return;
    }
    sessionMap.delete(toolExecutionId);
    if (sessionMap.size === 0) {
      this.activeToolExecutions.delete(sessionId);
    }
  }


  /**
   * Check if a tool execution is already active (across all sessions).
   * Used to prevent duplicate tool executions when approve is clicked multiple times.
   */
  isToolExecutionActive(toolExecutionId: string): boolean {
    for (const sessionMap of this.activeToolExecutions.values()) {
      if (sessionMap.has(toolExecutionId)) {
        return true;
      }
    }
    return false;
  }


  async resolveRequestedToolExecutionId(params: {
    requestedToolExecutionId: string | null;
    sessionPath?: string;
    requestSessionId?: string;
    toolName: string;
    resolvedToolId?: string | null;
    args: Record<string, any>;
  }): Promise<string | null> {
    const requestedId =
      typeof params.requestedToolExecutionId === 'string' &&
      params.requestedToolExecutionId.trim().length > 0
        ? params.requestedToolExecutionId.trim()
        : null;
    if (!requestedId) {
      return null;
    }
    const inActiveExecutionMap = this.isToolExecutionActive(requestedId);
    const inPendingApprovals = Boolean(this.ports.toolApprovalService.getPendingApproval(requestedId));
    // Claim before yielding to approval/execution so concurrent requests cannot reuse an ID.
    // Older transcript-only IDs are not backfilled by a history scan.
    const inExecutionIndex = params.sessionPath
      ? !await this.ports.storageManager.taskRuntime<boolean>('tool-execution.claim', {
          sessionPath: params.sessionPath, toolExecutionId: requestedId,
        })
      : false;
    if (!inActiveExecutionMap && !inPendingApprovals && !inExecutionIndex) {
      return requestedId;
    }

    const isExecuteToolsWrapper = this.ports.isExecuteToolsWrapperAction({
      toolName: params.toolName,
      resolvedToolId: params.resolvedToolId ?? params.toolName,
      args: params.args,
    });
    if (!isExecuteToolsWrapper) {
      throw new DuplicateToolExecutionIdError(requestedId);
    }

    const remappedId = crypto.randomUUID();
    console.warn('⚠️ [EmployeeManagementService] Remapping duplicate execute_tools execution id', {
      requestedId,
      remappedId,
      toolName: params.toolName,
      sessionId: params.requestSessionId ?? null,
      reason: {
        inActiveExecutionMap,
        inPendingApprovals,
        inExecutionIndex,
      },
    });
    return remappedId;
  }


  public isToolExecutionActiveForSession(
    sessionId: string | undefined,
    toolExecutionId: string | null
  ): boolean {
    if (!sessionId || !toolExecutionId) {
      return false;
    }
    return this.activeToolExecutions.get(sessionId)?.has(toolExecutionId) === true;
  }


  public cancelActiveToolExecutions(
    sessionId: string,
    reason = 'Tool execution cancelled',
    excludeToolExecutionId?: string
  ): number {
    const sessionMap = this.activeToolExecutions.get(sessionId);
    if (!sessionMap) {
      return 0;
    }
    let cancelled = 0;
    for (const [toolExecutionId, controller] of sessionMap.entries()) {
      if (excludeToolExecutionId && toolExecutionId === excludeToolExecutionId) {
        continue;
      }
      try {
        controller.abort(new ToolExecutionCancelledError(reason));
        sessionMap.delete(toolExecutionId);
        cancelled += 1;
      } catch (error) {
        console.warn('⚠️ [EmployeeManagementService] Failed to abort tool execution:', error);
      }
    }
    if (sessionMap.size === 0) {
      this.activeToolExecutions.delete(sessionId);
    }
    return cancelled;
  }


  throwIfSessionStopped(
    sessionId: string | undefined,
    reason = 'Tool execution cancelled due to session stop'
  ): void {
    if (!sessionId) {
      return;
    }
    if (!wasSessionUserCancelled(sessionId)) {
      return;
    }
    throw new ToolExecutionCancelledError(reason);
  }


  /**
   * Add toolExecutionId to the result's _meta and content so the model can reference it
   * when marking todos as done with proof.
   */
  addToolExecutionIdToResult(
    result: CallToolResult,
    toolExecutionId: string,
    displayName?: string
  ): CallToolResult {
    const metaRecord =
      result._meta && typeof result._meta === 'object'
        ? ({ ...(result._meta as Record<string, unknown>) } as Record<string, unknown>)
        : ({} as Record<string, unknown>);
    metaRecord['executionId'] = toolExecutionId;
    if (displayName) {
      metaRecord['displayName'] = displayName;
    }

    // Also append execution ID to content text so the model can see it
    const content = Array.isArray(result.content) ? [...result.content] : [];
    const executionIdNote = `\n\n[Tool Execution ID: ${toolExecutionId}]`;

    // Find and update the first text content block, or add a new one
    const textBlockIndex = content.findIndex(
      (block): block is { type: 'text'; text: string } =>
        typeof block === 'object' && block !== null && block.type === 'text'
    );

    if (textBlockIndex >= 0) {
      const textBlock = content[textBlockIndex] as { type: 'text'; text: string };
      content[textBlockIndex] = {
        ...textBlock,
        text: textBlock.text + executionIdNote,
      };
    } else {
      content.push({ type: 'text', text: executionIdNote.trim() });
    }

    return { ...result, content, _meta: metaRecord };
  }


  ensureToolReasonInResult(result: CallToolResult, reason: string | null): CallToolResult {
    if (!reason) {
      return result;
    }
    const normalizedReason = reason.trim();
    if (!normalizedReason) {
      return result;
    }
    const metaRecord =
      result._meta && typeof result._meta === 'object'
        ? ({ ...(result._meta as Record<string, unknown>) } as Record<string, unknown>)
        : ({} as Record<string, unknown>);
    const existingToolReason =
      typeof metaRecord['toolReason'] === 'string' && metaRecord['toolReason'].trim().length > 0;
    if (existingToolReason) {
      return { ...result, _meta: metaRecord };
    }
    metaRecord['toolReason'] = normalizedReason;
    return { ...result, _meta: metaRecord };
  }


  /**
   * Add x_aglit_ai_autopilot flag to tool result metadata.
   * This informs the LLM that autopilot mode is active, so it can skip approval messages.
   */
  addAutopilotToResult(result: CallToolResult, isAutopilot: boolean): CallToolResult {
    const metaRecord =
      result._meta && typeof result._meta === 'object'
        ? ({ ...(result._meta as Record<string, unknown>) } as Record<string, unknown>)
        : ({} as Record<string, unknown>);
    metaRecord['x_aglit_ai_autopilot'] = isAutopilot;
    return { ...result, _meta: metaRecord };
  }


  buildToolValidationErrorResult(params: {
    code: 'SCHEMA_VALIDATION_FAILED' | 'INVALID_TOOL_REFERENCE';
    error: string;
    missingParameters?: string[];
    requiredParameters?: string[];
    providedParameters: string[];
    toolId: string;
    invalidParameter?: string;
    fallbackToolId?: string;
    fallbackReason?: 'custom_tool_unavailable';
    nextStepHint?: string;
  }): CallToolResult {
    const payload: Record<string, unknown> = {
      success: false,
      error: params.error,
      code: params.code,
      providedParameters: params.providedParameters,
      toolId: params.toolId,
    };
    if (params.missingParameters && params.missingParameters.length > 0) {
      payload.missingParameters = params.missingParameters;
    }
    if (params.requiredParameters && params.requiredParameters.length > 0) {
      payload.requiredParameters = params.requiredParameters;
    }
    if (params.invalidParameter) {
      payload.invalidParameter = params.invalidParameter;
    }
    if (params.fallbackToolId) {
      payload.fallbackToolId = params.fallbackToolId;
    }
    if (params.fallbackReason) {
      payload.fallbackReason = params.fallbackReason;
    }
    if (params.nextStepHint) {
      payload.nextStepHint = params.nextStepHint;
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(payload, null, 2),
        },
      ],
      isError: true,
      _meta: {
        errorCode: params.code,
        missingParameters: params.missingParameters ?? [],
        requiredParameters: params.requiredParameters ?? [],
        invalidParameter: params.invalidParameter,
        fallbackToolId: params.fallbackToolId,
        fallbackReason: params.fallbackReason,
        nextStepHint: params.nextStepHint,
      },
    };
  }


  validateSheetsImageRequestBeforeApproval(
    toolName: string,
    args: Record<string, unknown>
  ): CallToolResult | null {
    if (normalizeToolIdentifier(toolName).toLowerCase() !== 'custom_web_google_sheets') {
      return null;
    }
    const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : '';
    if (action !== 'insert_image' && action !== 'insert_image_in_cell') {
      return null;
    }
    const body = args.body;
    if (
      body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      (body as Record<string, unknown>).allowAnyoneWithLink === true
    ) {
      return null;
    }
    return this.buildToolValidationErrorResult({
      code: 'SCHEMA_VALIDATION_FAILED',
      error:
        'This action makes the image anyone-readable. For private proof, embed images in an .xlsx and call import_workbook. Set allowAnyoneWithLink=true only if public access is authorized.',
      invalidParameter: 'body.allowAnyoneWithLink',
      providedParameters: Object.keys(args),
      toolId: 'custom_web_google_sheets',
    });
  }


  async validateCustomToolInvocationBeforeApproval(
    _args: Record<string, any>,
    _toolsProviderService: ToolsProviderService
  ): Promise<CallToolResult | null> {
    return this.buildToolValidationErrorResult({
      code: 'INVALID_TOOL_REFERENCE',
      error: 'Custom tools have been retired. Use the harness or built-in tools.',
      providedParameters: [],
      toolId: 'p1_custom',
    });
  }


  /**
   * Check if desktop approval flow should be used.
   * Defaults to false (approvals bypassed) - SDK/API calls execute immediately.
   * Returns true when provider explicitly opts in via _meta.useDesktopApprovals.
   */
  useDesktopApprovals(meta: Record<string, any> | undefined): boolean {
    if (!meta) {
      return false;
    }

    // Explicit opt-in to desktop approval flow
    return meta.useDesktopApprovals === true;
  }


  mergeToolContexts(
    base: AgentToolContext | undefined,
    defaultOverride: AgentToolContext | undefined,
    override: AgentToolContext | undefined
  ): AgentToolContext | undefined {
    if (!base && !defaultOverride && !override) {
      return undefined;
    }

    const merged = { ...(base || {}) } as AgentToolContext & Record<string, unknown>;
    const applyContext = (context: AgentToolContext | undefined) => {
      if (!context || typeof context !== 'object') {
        return;
      }
      for (const [key, value] of Object.entries(context as Record<string, unknown>)) {
        if (value === undefined) {
          continue;
        }
        if (key === 'fixedInputs' && value && typeof value === 'object' && !Array.isArray(value)) {
          const existing = (merged as Record<string, unknown>).fixedInputs;
          const existingRecord =
            existing && typeof existing === 'object' && !Array.isArray(existing)
              ? (existing as Record<string, unknown>)
              : {};
          (merged as Record<string, unknown>).fixedInputs = {
            ...existingRecord,
            ...(value as Record<string, unknown>),
          };
          continue;
        }
        if (
          key === 'securitySettings' &&
          value &&
          typeof value === 'object' &&
          !Array.isArray(value)
        ) {
          const existing = (merged as Record<string, unknown>).securitySettings;
          const existingRecord =
            existing && typeof existing === 'object' && !Array.isArray(existing)
              ? (existing as Record<string, unknown>)
              : {};
          (merged as Record<string, unknown>).securitySettings = {
            ...existingRecord,
            ...(value as Record<string, unknown>),
          };
          continue;
        }
        (merged as Record<string, unknown>)[key] = value;
      }
    };

    applyContext(defaultOverride);
    applyContext(override);
    return merged;
  }
}

export { isConciseApprovalQuestion, isExplicitHighRiskApprovalRequest } from './employee-tool-execution-support';
