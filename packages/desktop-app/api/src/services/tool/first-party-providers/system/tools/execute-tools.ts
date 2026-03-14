import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { randomUUID } from 'crypto';
import { ProviderTool, ToolExecutionContext } from '../../../tool-provider-types';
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

interface ExecuteToolsBatchDispatchOptions {
  batchApproved?: boolean;
  parentExecutionId?: string;
}

type SchemaIssue = {
  path: string;
  message: string;
};

type PreflightedToolCall = {
  index: number;
  toolName: string;
  parameters: Record<string, any>;
  toolReason?: string;
  approvalRequest?: string;
  requestedToolExecutionId?: string;
  tool: ProviderTool;
  requiresApproval: boolean;
};

type PreflightFailure = {
  index: number;
  toolName: string;
  error: string;
  hint?: string;
};

type ExecuteToolsPreflightResult =
  | {
      ok: true;
      calls: PreflightedToolCall[];
    }
  | {
      ok: false;
      kind: 'invalid';
      failures: PreflightFailure[];
    }
  | {
      ok: false;
      kind: 'pending_approval';
      blockers: Array<{
        index: number;
        toolName: string;
        displayName: string;
      }>;
    };

const isRecord = (value: unknown): value is Record<string, any> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const normalizeOptionalString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const matchesPrimitiveType = (value: unknown, schemaType: string): boolean => {
  switch (schemaType) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isRecord(value);
    case 'null':
      return value === null;
    default:
      return true;
  }
};

const validateSchemaValue = (
  schema: Record<string, any> | null | undefined,
  value: unknown,
  path: string,
  issues: SchemaIssue[],
  depth = 0
): void => {
  if (!schema || depth > 8) {
    return;
  }

  if (schema.const !== undefined && value !== schema.const) {
    issues.push({ path, message: `must equal ${JSON.stringify(schema.const)}` });
    return;
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0 && !schema.enum.includes(value)) {
    issues.push({
      path,
      message: `must be one of ${schema.enum.map((entry: unknown) => JSON.stringify(entry)).join(', ')}`,
    });
    return;
  }

  if (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf)) {
    const discriminator = isRecord(schema.discriminator) ? schema.discriminator : null;
    const discriminatorProperty =
      typeof discriminator?.propertyName === 'string' ? discriminator.propertyName : null;
    const discriminatorMapping = isRecord(discriminator?.mapping) ? discriminator.mapping : null;
    if (discriminatorProperty && isRecord(value)) {
      const discriminatorValue = value[discriminatorProperty];
      if (typeof discriminatorValue !== 'string' || discriminatorValue.trim().length === 0) {
        issues.push({
          path: path === '$' ? discriminatorProperty : `${path}.${discriminatorProperty}`,
          message: 'is required',
        });
        return;
      }
      if (discriminatorMapping && discriminatorMapping[discriminatorValue] === undefined) {
        issues.push({
          path: path === '$' ? discriminatorProperty : `${path}.${discriminatorProperty}`,
          message: `must be one of ${Object.keys(discriminatorMapping).join(', ')}`,
        });
        return;
      }
    }
    const branches = Array.isArray(schema.oneOf) ? schema.oneOf : schema.anyOf;
    const branchMatched = branches.some((branch: unknown) => {
      const branchIssues: SchemaIssue[] = [];
      validateSchemaValue(isRecord(branch) ? branch : null, value, path, branchIssues, depth + 1);
      return branchIssues.length === 0;
    });
    if (!branchMatched) {
      issues.push({ path, message: 'does not match any allowed schema variant' });
    }
    return;
  }

  const schemaType = schema.type;
  if (Array.isArray(schemaType)) {
    const matched = schemaType.some((entry: unknown) =>
      typeof entry === 'string' ? matchesPrimitiveType(value, entry) : false
    );
    if (!matched) {
      issues.push({ path, message: `must match one of: ${schemaType.join(', ')}` });
      return;
    }
  } else if (typeof schemaType === 'string' && !matchesPrimitiveType(value, schemaType)) {
    issues.push({ path, message: `must be ${schemaType}` });
    return;
  }

  if (schemaType === 'object' || (schema.properties && isRecord(value))) {
    if (!isRecord(value)) {
      issues.push({ path, message: 'must be an object' });
      return;
    }
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required)
      ? schema.required.filter((key: unknown): key is string => typeof key === 'string')
      : [];
    for (const requiredKey of required) {
      if (value[requiredKey] === undefined) {
        issues.push({
          path: path === '$' ? requiredKey : `${path}.${requiredKey}`,
          message: 'is required',
        });
      }
    }
    for (const [propertyName, propertyValue] of Object.entries(value)) {
      const propertySchema = isRecord(properties[propertyName]) ? properties[propertyName] : null;
      if (propertySchema) {
        validateSchemaValue(
          propertySchema,
          propertyValue,
          path === '$' ? propertyName : `${path}.${propertyName}`,
          issues,
          depth + 1
        );
        continue;
      }
      if (schema.additionalProperties === false) {
        issues.push({
          path: path === '$' ? propertyName : `${path}.${propertyName}`,
          message: 'is not allowed',
        });
      }
    }
    return;
  }

  if (schemaType === 'array' || (schema.items && Array.isArray(value))) {
    if (!Array.isArray(value)) {
      issues.push({ path, message: 'must be an array' });
      return;
    }
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      issues.push({ path, message: `must contain at least ${schema.minItems} item(s)` });
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      issues.push({ path, message: `must contain at most ${schema.maxItems} item(s)` });
    }
    const itemSchema = isRecord(schema.items) ? schema.items : null;
    if (itemSchema) {
      value.forEach((entry, index) => {
        validateSchemaValue(itemSchema, entry, `${path}[${index}]`, issues, depth + 1);
      });
    }
  }
};

const validateToolInputArgs = (
  toolName: string,
  args: Record<string, any>
): { ok: true } | { ok: false; error: string } => {
  const schema = getToolSchema(toolName)?.inputSchema;
  const inputSchema = isRecord(schema) ? schema : null;
  if (!inputSchema) {
    return { ok: true };
  }

  const issues: SchemaIssue[] = [];
  validateSchemaValue(inputSchema, args, '$', issues);
  if (issues.length === 0) {
    return { ok: true };
  }

  const summary = issues
    .slice(0, 4)
    .map(issue => `${issue.path} ${issue.message}`)
    .join('; ');
  return {
    ok: false,
    error: `Input does not match ${toolName} schema: ${summary}`,
  };
};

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
    return `Execute multiple tools in parallel. Pass array of {toolName, parameters} objects. For the wrapper call itself, always set x_aglit_ai_tool_reason and x_aglit_ai_approval_request to a concise aggregate summary of the whole batch, describing what all child tools are doing together and what is about to launch rather than repeating a single child tool. The wrapper validates each child input against that tool's schema before dispatching anything, and auto-forwards wrapper approval text to children that omit child approval fields.`;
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
    approvalRequest?: string,
    requestedToolExecutionId?: string,
    options?: ExecuteToolsBatchDispatchOptions
  ): Promise<any> {
    const requestBody = {
      jsonrpc: '2.0',
      id: 1,
      params: {
        name: toolName,
        arguments: {
          ...toolArgs,
          ...(toolReason ? { x_aglit_ai_tool_reason: toolReason } : {}),
          ...(approvalRequest ? { x_aglit_ai_approval_request: approvalRequest } : {}),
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
        ...(options?.batchApproved ? { executeToolsBatchApproved: true } : {}),
        ...(options?.parentExecutionId ? { executeToolsParentExecutionId: options.parentExecutionId } : {}),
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

  private dispatchViaEndpoint(
    agentId: string,
    toolName: string,
    toolArgs: Record<string, any>,
    sessionId: string,
    toolReason?: string,
    approvalRequest?: string,
    requestedToolExecutionId?: string,
    options?: ExecuteToolsBatchDispatchOptions
  ): void {
    void this.executeViaEndpoint(
      agentId,
      toolName,
      toolArgs,
      sessionId,
      toolReason,
      approvalRequest,
      requestedToolExecutionId,
      options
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

  private normalizeToolCall(
    rawToolCall: ToolCall,
    index: number,
    defaultToolExecutionId?: string
  ):
    | {
        ok: true;
        value: {
          toolName: string;
          parameters: Record<string, any>;
          toolReason?: string;
          approvalRequest?: string;
          requestedToolExecutionId?: string;
        };
      }
    | {
        ok: false;
        failure: PreflightFailure;
      } {
    if (!isRecord(rawToolCall)) {
      return {
        ok: false,
        failure: {
          index,
          toolName: 'unknown',
          error: 'Child call must be an object.',
          hint: 'Each child must look like { toolName, parameters }.',
        },
      };
    }

    const rawToolRecord = rawToolCall as unknown as Record<string, unknown>;

    const parametersValue = rawToolCall.parameters;
    const parameters =
      parametersValue === undefined
        ? {}
        : isRecord(parametersValue)
          ? { ...parametersValue }
          : null;

    if (parameters === null) {
      return {
        ok: false,
        failure: {
          index,
          toolName: normalizeOptionalString(rawToolRecord.toolName) ?? 'unknown',
          error: 'parameters must be an object.',
          hint:
            'Use the child shape { toolName: "p1_memory", parameters: { action: "search", query: "..." } }.',
        },
      };
    }

    const toolName =
      normalizeOptionalString(rawToolRecord.toolName) ?? normalizeOptionalString(parameters.toolName);
    if (!toolName) {
      return {
        ok: false,
        failure: {
          index,
          toolName: 'unknown',
          error: 'toolName is required.',
          hint:
            'Put the target tool id on each child, for example { toolName: "p1_memory", parameters: { action: "search", query: "..." } }.',
        },
      };
    }

    const toolReason =
      normalizeOptionalString(rawToolRecord.x_aglit_ai_tool_reason) ??
      normalizeOptionalString(parameters.x_aglit_ai_tool_reason);
    const approvalRequest =
      normalizeOptionalString(rawToolRecord.x_aglit_ai_approval_request) ??
      normalizeOptionalString(rawToolRecord.x_aglit_approval_request) ??
      normalizeOptionalString(parameters.x_aglit_ai_approval_request) ??
      normalizeOptionalString(parameters.x_aglit_approval_request);
    const requestedToolExecutionId =
      normalizeOptionalString(rawToolRecord.toolExecutionId) ??
      normalizeOptionalString(rawToolRecord.tool_execution_id) ??
      normalizeOptionalString(parameters.toolExecutionId) ??
      defaultToolExecutionId;

    delete parameters.x_aglit_ai_tool_reason;
    delete parameters.x_aglit_ai_approval_request;
    delete parameters.x_aglit_approval_request;
    delete parameters.toolName;
    delete parameters.toolExecutionId;
    delete parameters.tool_execution_id;

    return {
      ok: true,
      value: {
        toolName,
        parameters,
        ...(toolReason ? { toolReason } : {}),
        ...(approvalRequest ? { approvalRequest } : {}),
        ...(requestedToolExecutionId ? { requestedToolExecutionId } : {}),
      },
    };
  }

  private async resolveChildApprovalRequirement(
    agentId: string,
    tool: ProviderTool,
    requestedToolName: string,
    args: Record<string, any>
  ): Promise<boolean> {
    const agentManagementService = this.agentManagementService as
      | {
          getAgent?: (agentId: string, options?: { skipReload?: boolean }) => Promise<any>;
          toolRequiresApproval?: (
            agentConfig: any,
            tool: ProviderTool,
            requestedToolName: string,
            toolApprovalMode: 'all' | 'read_only' | 'none',
            args?: Record<string, any>
          ) => boolean;
          getToolOperation?: (args?: Record<string, any>) => string | null | undefined;
          isNeverApprovalToolAction?: (
            requestedToolName: string,
            operation?: string | null
          ) => boolean;
          systemSettingsService?: {
            getToolApprovalMode?: () => Promise<'all' | 'read_only' | 'none'>;
          };
        }
      | undefined;

    if (
      !agentManagementService ||
      typeof agentManagementService.getAgent !== 'function' ||
      typeof agentManagementService.toolRequiresApproval !== 'function'
    ) {
      return false;
    }

    const agentConfig =
      (await agentManagementService.getAgent(agentId, { skipReload: true })) ??
      (await agentManagementService.getAgent(agentId));
    if (!agentConfig) {
      return false;
    }

    const toolApprovalMode =
      (await agentManagementService.systemSettingsService?.getToolApprovalMode?.()) ?? 'all';
    const staticRequiresApproval = agentManagementService.toolRequiresApproval(
      agentConfig,
      tool,
      requestedToolName,
      toolApprovalMode,
      args
    );
    const operation = agentManagementService.getToolOperation?.(args)?.toLowerCase();
    const neverRequiresApproval = agentManagementService.isNeverApprovalToolAction?.(
      requestedToolName || tool.id || tool.name || '',
      operation
    );
    const dynamicRequiresApproval = neverRequiresApproval ? false : args.requires_approval === true;

    return staticRequiresApproval || dynamicRequiresApproval;
  }

  private createPreflightFailureResult(failures: PreflightFailure[]): CallToolResult {
    const details = failures.map(failure => ({
      index: failure.index,
      toolName: failure.toolName,
      error: failure.error,
      ...(failure.hint ? { hint: failure.hint } : {}),
    }));
    const summary = failures
      .map(failure => {
        const base = `child ${failure.index + 1} (${failure.toolName}): ${failure.error}`;
        return failure.hint ? `${base} Hint: ${failure.hint}` : base;
      })
      .join('\n');

    return {
      content: [
        {
          type: 'text',
          text:
            `EXECUTE_TOOLS_PREFLIGHT_FAILED: Fix the invalid child tool calls before retrying.\n${summary}` +
            '\nUse p1_system action="view_action_input_schema" if you need the exact child schema.',
        },
      ],
      isError: false,
      _meta: {
        toolName: this.name,
        result: {
          status: 'preflight_failed',
          errorCount: failures.length,
          results: details,
        },
      },
    };
  }

  private createPendingApprovalResult(
    blockers: Array<{
      index: number;
      toolName: string;
      displayName: string;
    }>
  ): CallToolResult {
    const summary = blockers
      .map(blocker => `child ${blocker.index + 1}: ${blocker.displayName}`)
      .join(', ');

    return {
      content: [
        {
          type: 'text',
          text:
            'PENDING_APPROVAL: This execute_tools batch includes approval-gated child tools and must be approved at the wrapper level before any child runs.' +
            (summary ? ` Blocking children: ${summary}.` : ''),
        },
      ],
      isError: false,
      _meta: {
        approvalRequired: true,
        approvalStatus: 'pending',
        toolName: this.name,
        result: {
          status: 'pending_approval',
          approvalRequired: true,
          pendingApprovalCount: blockers.length,
          blockingTools: blockers,
        },
      },
    };
  }

  private async preflightToolCalls(params: {
    tools: ToolCall[];
    agentId: string;
    batchApproved: boolean;
    waitForResults: boolean;
    wrapperApprovalRequest?: string;
  }): Promise<ExecuteToolsPreflightResult> {
    const { tools, agentId, batchApproved, waitForResults, wrapperApprovalRequest } = params;
    const calls: PreflightedToolCall[] = [];
    const failures: PreflightFailure[] = [];
    const blockers: Array<{
      index: number;
      toolName: string;
      displayName: string;
    }> = [];

    for (const [index, rawToolCall] of tools.entries()) {
      const normalized = this.normalizeToolCall(
        rawToolCall,
        index,
        waitForResults ? undefined : randomUUID()
      );
      if (!normalized.ok) {
        failures.push(normalized.failure);
        continue;
      }

      const { toolName, parameters, toolReason, approvalRequest, requestedToolExecutionId } =
        normalized.value;
      let tool: ProviderTool | undefined;
      try {
        tool = await this.findTool(toolName);
      } catch {
        tool = undefined;
      }
      if (!tool && this.toolsProviderService) {
        failures.push({
          index,
          toolName,
          error: `Tool not found: ${toolName}.`,
          hint: 'Call p1_system action="list_tools" and use one of the registered tool ids exactly.',
        });
        continue;
      }
      const effectiveTool: ProviderTool =
        tool ??
        ({
          id: toolName,
          name: toolName,
          displayName: toolName,
          providerId: 'unknown',
          providerName: 'Unknown',
          providerType: 'unknown',
        } as ProviderTool);

      const validation = validateToolInputArgs(toolName, parameters);
      if (!validation.ok) {
        failures.push({
          index,
          toolName,
          error: validation.error,
          hint:
            'Check the child action name and required fields. If needed, call p1_system action="view_action_input_schema" for that tool/action before retrying.',
        });
        continue;
      }

      const requiresApproval = await this.resolveChildApprovalRequirement(
        agentId,
        effectiveTool,
        toolName,
        parameters
      );
      if (requiresApproval && !batchApproved) {
        blockers.push({
          index,
          toolName,
          displayName:
            effectiveTool.displayName?.trim() || effectiveTool.name || effectiveTool.id || toolName,
        });
      }

      calls.push({
        index,
        toolName,
        parameters,
        ...(toolReason ? { toolReason } : {}),
        ...(approvalRequest || wrapperApprovalRequest
          ? { approvalRequest: approvalRequest ?? wrapperApprovalRequest }
          : {}),
        ...(requestedToolExecutionId ? { requestedToolExecutionId } : {}),
        tool: effectiveTool,
        requiresApproval,
      });
    }

    if (failures.length > 0) {
      return { ok: false, kind: 'invalid', failures };
    }

    if (blockers.length > 0) {
      return { ok: false, kind: 'pending_approval', blockers };
    }

    return { ok: true, calls };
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
      const parentExecutionId =
        typeof context?.id === 'string' && context.id.trim().length > 0 ? context.id.trim() : undefined;
      const batchApproved = args.__executeToolsBatchApproved === true;
      const wrapperApprovalRequest =
        normalizeOptionalString(args.x_aglit_ai_approval_request) ??
        normalizeOptionalString(args.x_aglit_approval_request);

      this.logExecution('Executing tools in parallel', {
        toolCount: tools.length,
        toolNames: tools.map((t: ToolCall) => t.toolName),
        agentId,
        sessionId,
        mode: waitForResults ? 'await_results' : 'fire_and_forget',
        batchApproved,
        parentExecutionId,
      });

      const preflight = await this.preflightToolCalls({
        tools,
        agentId,
        batchApproved,
        waitForResults,
        wrapperApprovalRequest,
      });
      if (!preflight.ok) {
        return preflight.kind === 'pending_approval'
          ? this.createPendingApprovalResult(preflight.blockers)
          : this.createPreflightFailureResult(preflight.failures);
      }

      // Execute all tools in parallel (await mode).
      if (waitForResults) {
        const promises = preflight.calls.map(async toolCall => {
          try {
            const result = await this.executeViaEndpoint(
              agentId,
              toolCall.toolName,
              toolCall.parameters,
              sessionId,
              toolCall.toolReason,
              toolCall.approvalRequest,
              toolCall.requestedToolExecutionId,
              {
                batchApproved,
                parentExecutionId,
              }
            );
            const detectedFailure = detectAgentToolFailure(result);
            return {
              toolName: toolCall.toolName,
              success: !result?.isError && !detectedFailure,
              result,
              error: detectedFailure,
            };
          } catch (error: any) {
            return {
              toolName: toolCall.toolName,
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
      const dispatchResults = preflight.calls.map(toolCall => {
        this.dispatchViaEndpoint(
          agentId,
          toolCall.toolName,
          toolCall.parameters,
          sessionId,
          toolCall.toolReason,
          toolCall.approvalRequest,
          toolCall.requestedToolExecutionId,
          {
            batchApproved,
            parentExecutionId,
          }
        );

        return {
          toolName: toolCall.toolName,
          dispatched: true,
          toolExecutionId: toolCall.requestedToolExecutionId,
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
