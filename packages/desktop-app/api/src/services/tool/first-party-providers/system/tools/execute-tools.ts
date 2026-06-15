import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { randomUUID } from 'crypto';
import { ProviderTool, ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';
import { BaseRouter } from '../../../../../utils/base-router';

interface ToolCall {
  name: string;
  arguments?: Record<string, any>;
  callId?: string;
}

interface ExecuteToolsBatchDispatchOptions {
  parentExecutionId?: string;
  executeToolsChildCall?: boolean;
  source?: string;
}

type ChildExecutionResult = {
  index: number;
  toolName: string;
  requestedToolName: string;
  toolExecutionId: string;
  isError: boolean;
  status: 'completed' | 'failed' | 'deferred';
  result?: unknown;
  error?: string;
};

type SchemaIssue = {
  path: string;
  message: string;
};

type PreflightedToolCall = {
  index: number;
  toolName: string;
  requestedToolName: string;
  parameters: Record<string, any>;
  requestedToolExecutionId: string;
};

type ApprovalRequiredChild = {
  index: number;
  toolName: string;
  requestedToolName: string;
  reason: string;
};

type PreflightFailure = {
  index: number;
  toolName: string;
  requestedToolName?: string;
  error: string;
  hint?: string;
};

type ExecuteToolsPreflightResult =
  | {
      ok: true;
      calls: PreflightedToolCall[];
      approvalRequiredChildren: ApprovalRequiredChild[];
    }
  | {
      ok: false;
      failures: PreflightFailure[];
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

const DEFAULT_CHILD_WAIT_TIMEOUT_MS = 30_000;
const MIN_CHILD_WAIT_TIMEOUT_MS = 1_000;
const MAX_CHILD_WAIT_TIMEOUT_MS = 120_000;

const normalizeTimeoutMillis = (value: unknown, fallback: number): number => {
  const numericValue =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return fallback;
  }
  return Math.max(
    MIN_CHILD_WAIT_TIMEOUT_MS,
    Math.min(MAX_CHILD_WAIT_TIMEOUT_MS, Math.round(numericValue))
  );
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
  depth = 0,
  options?: { allowUnknownProperties?: boolean }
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
      validateSchemaValue(
        isRecord(branch) ? branch : null,
        value,
        path,
        branchIssues,
        depth + 1,
        options
      );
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
          depth + 1,
          options
        );
        continue;
      }
      if (schema.additionalProperties === false && options?.allowUnknownProperties !== true) {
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
        validateSchemaValue(itemSchema, entry, `${path}[${index}]`, issues, depth + 1, options);
      });
    }
  }
};

export const validateToolInputArgs = (
  toolName: string,
  args: Record<string, any>
): { ok: true } | { ok: false; error: string } => {
  const schema = getToolSchema(toolName)?.inputSchema;
  const inputSchema = isRecord(schema) ? schema : null;
  if (!inputSchema) {
    return { ok: true };
  }

  const issues: SchemaIssue[] = [];
  validateSchemaValue(inputSchema, args, '$', issues, 0, { allowUnknownProperties: true });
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

/**
 * Tool for executing multiple tools in parallel via the internal tools/execute endpoint.
 * Child tools execute as batch-approved after wrapper preflight/approval.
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
    return 'Execute multiple tools in parallel with one wrapper approval, then return ordered child results (plus child toolExecutionIds). In calls[].name, use canonical tool ids from list_tools (for example p1_photos or custom_web_chatgpt) and omit provider-prefixed ids like mcp__aglit...';
  }

  get shortDescription(): string {
    return 'Run multiple tools in parallel and return ordered results';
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
    requestedToolExecutionId: string,
    options?: ExecuteToolsBatchDispatchOptions
  ): Promise<any> {
    const requestBody = {
      jsonrpc: '2.0',
      id: 1,
      params: {
        name: toolName,
        arguments: { ...toolArgs },
      },
      context: {
        sessionId,
        agentId,
      },
      _meta: {
        sessionId,
        conversationSessionId: sessionId,
        useDesktopApprovals: true,
        executeToolsChildCall: options?.executeToolsChildCall === true,
        requestedToolExecutionId,
        ...(options?.source ? { source: options.source } : {}),
        ...(options?.parentExecutionId
          ? { executeToolsParentExecutionId: options.parentExecutionId }
          : {}),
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
    requestedToolExecutionId: string,
    options?: ExecuteToolsBatchDispatchOptions
  ): void {
    void this.executeViaEndpoint(
      agentId,
      toolName,
      toolArgs,
      sessionId,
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

  private toChildExecutionError(error: unknown): string {
    if (error instanceof Error && error.message.trim().length > 0) {
      return error.message;
    }
    if (typeof error === 'string' && error.trim().length > 0) {
      return error;
    }
    return 'Tool execution failed';
  }

  private async executeChildAndCaptureResult(
    call: PreflightedToolCall,
    params: {
      agentId: string;
      sessionId: string;
      parentExecutionId?: string;
      executeToolsChildCall?: boolean;
      source?: string;
      childWaitTimeoutMs: number;
    }
  ): Promise<ChildExecutionResult> {
    try {
      let timeoutHandle: NodeJS.Timeout | null = null;
      const executionPromise = this.executeViaEndpoint(
        params.agentId,
        call.toolName,
        call.parameters,
        params.sessionId,
        call.requestedToolExecutionId,
        {
          parentExecutionId: params.parentExecutionId,
          executeToolsChildCall: params.executeToolsChildCall === true,
          source: params.source,
        }
      );
      const timeoutPromise = new Promise<'child_timeout'>(resolve => {
        timeoutHandle = setTimeout(() => resolve('child_timeout'), params.childWaitTimeoutMs);
      });
      const outcome = await Promise.race([
        executionPromise.then(
          result => ({ kind: 'result' as const, result }),
          error => ({ kind: 'error' as const, error })
        ),
        timeoutPromise,
      ]);
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }

      if (outcome === 'child_timeout') {
        void executionPromise.catch((error: any) => {
          this.logExecution('Deferred execute_tools child failed after wrapper returned', {
            sessionId: params.sessionId,
            toolName: call.toolName,
            requestedToolExecutionId: call.requestedToolExecutionId,
            error: error?.message || String(error),
          });
        });
        const timeoutSeconds = Math.max(1, Math.round(params.childWaitTimeoutMs / 1000));
        return {
          index: call.index,
          toolName: call.toolName,
          requestedToolName: call.requestedToolName,
          toolExecutionId: call.requestedToolExecutionId,
          isError: false,
          status: 'deferred',
          result: {
            content: [
              {
                type: 'text',
                text:
                  `Tool ${call.toolName} did not finish within ${timeoutSeconds}s. ` +
                  `It is still running as child execution ${call.requestedToolExecutionId}.`,
              },
            ],
            isError: false,
            _meta: {
              executionId: call.requestedToolExecutionId,
              deferred: true,
              timedOut: true,
              timeoutMs: params.childWaitTimeoutMs,
              isExecuting: true,
            },
          },
        };
      }

      if (outcome.kind === 'error') {
        throw outcome.error;
      }

      const result = outcome.result;
      const resultMeta = isRecord(result?._meta) ? result._meta : null;
      const isError = result?.isError === true || resultMeta?.agentToolError === true;
      return {
        index: call.index,
        toolName: call.toolName,
        requestedToolName: call.requestedToolName,
        toolExecutionId: call.requestedToolExecutionId,
        isError,
        status: isError ? 'failed' : 'completed',
        result,
      };
    } catch (error) {
      return {
        index: call.index,
        toolName: call.toolName,
        requestedToolName: call.requestedToolName,
        toolExecutionId: call.requestedToolExecutionId,
        isError: true,
        status: 'failed',
        error: this.toChildExecutionError(error),
      };
    }
  }

  private normalizeToolCall(
    rawToolCall: ToolCall,
    index: number,
    defaults?: { toolReason?: string; approvalRequest?: string }
  ):
    | {
        ok: true;
        value: {
          toolName: string;
          parameters: Record<string, any>;
          requestedToolExecutionId: string;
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
          hint: 'Each child must look like { name, arguments, optional callId }.',
        },
      };
    }

    const rawToolRecord = rawToolCall as unknown as Record<string, unknown>;
    const parametersValue = rawToolCall.arguments;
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
          toolName: normalizeOptionalString(rawToolRecord.name) ?? 'unknown',
          error: 'arguments must be an object.',
          hint: 'Use the child shape { name: "p1_memory", arguments: { action: "search", query: "..." } }, where arguments is the same object you would send to p1_memory directly.',
        },
      };
    }

    const toolName = normalizeOptionalString(rawToolRecord.name);
    if (!toolName) {
      return {
        ok: false,
        failure: {
          index,
          toolName: 'unknown',
          error: 'name is required.',
          hint: 'Put the target tool id on each child, for example { name: "p1_memory", arguments: { action: "search", query: "..." } }.',
        },
      };
    }

    const requestedToolExecutionId = normalizeOptionalString(rawToolRecord.callId) ?? randomUUID();

    const resolvedChildToolReason =
      normalizeOptionalString(parameters.x_aglit_ai_tool_reason) ??
      normalizeOptionalString(rawToolRecord.x_aglit_ai_tool_reason) ??
      defaults?.toolReason;
    const resolvedChildApprovalRequest =
      normalizeOptionalString(parameters.x_aglit_ai_approval_request) ??
      normalizeOptionalString(parameters.x_aglit_approval_request) ??
      normalizeOptionalString(rawToolRecord.x_aglit_ai_approval_request) ??
      normalizeOptionalString(rawToolRecord.x_aglit_approval_request) ??
      defaults?.approvalRequest;

    // Strip wrapper-only or child-wrapper metadata from dispatched payload.
    delete parameters.x_aglit_ai_tool_reason;
    delete parameters.x_aglit_ai_approval_request;
    delete parameters.x_aglit_approval_request;
    delete parameters.name;
    delete parameters.toolName;
    delete parameters.arguments;
    delete parameters.parameters;
    if (resolvedChildToolReason) {
      parameters.x_aglit_ai_tool_reason = resolvedChildToolReason;
    }
    if (resolvedChildApprovalRequest) {
      parameters.x_aglit_ai_approval_request = resolvedChildApprovalRequest;
    }

    return {
      ok: true,
      value: {
        toolName,
        parameters,
        requestedToolExecutionId,
      },
    };
  }

  private async resolveToolIdentifier(
    requestedToolName: string,
    parameters?: Record<string, any>
  ): Promise<{ resolvedToolName: string } | null> {
    const attemptResolve = async (candidate: string): Promise<ProviderTool | undefined> => {
      try {
        return await this.findTool(candidate);
      } catch {
        return undefined;
      }
    };

    const direct = await attemptResolve(requestedToolName);
    if (direct) {
      const resolvedToolName =
        normalizeOptionalString(direct.name) ??
        normalizeOptionalString(direct.id) ??
        requestedToolName;
      return { resolvedToolName };
    }

    if (requestedToolName.includes('__')) {
      const suffix = requestedToolName
        .split('__')
        .map(segment => segment.trim())
        .filter(Boolean)
        .pop();
      if (suffix && suffix !== requestedToolName) {
        const suffixTool = await attemptResolve(suffix);
        if (suffixTool) {
          const resolvedToolName =
            normalizeOptionalString(suffixTool.name) ??
            normalizeOptionalString(suffixTool.id) ??
            suffix;
          return { resolvedToolName };
        }
      }
    }

    const providerPrefixTool = await this.resolveMcpProviderPrefixTool(
      requestedToolName,
      parameters
    );
    if (providerPrefixTool) {
      const resolvedToolName =
        normalizeOptionalString(providerPrefixTool.name) ??
        normalizeOptionalString(providerPrefixTool.id) ??
        requestedToolName;
      return { resolvedToolName };
    }

    return null;
  }

  private inputSchemaSupportsAction(inputSchema: unknown, action: string): boolean {
    const normalizedAction = normalizeOptionalString(action)?.toLowerCase();
    if (!normalizedAction) {
      return true;
    }

    const supportsFromSchema = (schema: Record<string, any>): boolean => {
      const properties = isRecord(schema.properties) ? schema.properties : null;
      const actionSchema =
        properties && isRecord(properties.action)
          ? (properties.action as Record<string, any>)
          : null;
      if (!actionSchema) {
        return true;
      }
      const actionConst =
        typeof actionSchema.const === 'string' ? actionSchema.const.trim().toLowerCase() : '';
      if (actionConst) {
        return actionConst === normalizedAction;
      }
      if (Array.isArray(actionSchema.enum) && actionSchema.enum.length > 0) {
        return actionSchema.enum.some(
          (entry: unknown) =>
            typeof entry === 'string' && entry.trim().toLowerCase() === normalizedAction
        );
      }
      return true;
    };

    if (!isRecord(inputSchema)) {
      return true;
    }

    if (Array.isArray(inputSchema.oneOf) && inputSchema.oneOf.length > 0) {
      return inputSchema.oneOf.some(
        variant => isRecord(variant) && supportsFromSchema(variant as Record<string, any>)
      );
    }

    return supportsFromSchema(inputSchema as Record<string, any>);
  }

  private async resolveMcpProviderPrefixTool(
    requestedToolName: string,
    parameters?: Record<string, any>
  ): Promise<ProviderTool | undefined> {
    const toolsProvider = this.toolsProviderService;
    if (!toolsProvider) {
      return undefined;
    }

    const normalizedRequested = normalizeOptionalString(requestedToolName)?.toLowerCase();
    if (!normalizedRequested || !normalizedRequested.startsWith('mcp__')) {
      return undefined;
    }

    const segments = normalizedRequested.split('__').filter(Boolean);
    if (segments.length !== 2) {
      return undefined;
    }

    let allTools: ProviderTool[] = [];
    try {
      allTools = await toolsProvider.getAllProviderTools();
    } catch {
      return undefined;
    }

    const prefix = `${normalizedRequested}__`;
    let candidates = allTools.filter(tool => {
      const toolName = normalizeOptionalString(tool.name)?.toLowerCase();
      const toolId = normalizeOptionalString(tool.id)?.toLowerCase();
      return Boolean(
        (toolName && toolName.startsWith(prefix)) || (toolId && toolId.startsWith(prefix))
      );
    });

    if (candidates.length === 0) {
      return undefined;
    }

    const requestedAction = normalizeOptionalString(parameters?.action)?.toLowerCase();
    if (requestedAction) {
      const actionCandidates = candidates.filter(candidate =>
        this.inputSchemaSupportsAction(candidate.inputSchema, requestedAction)
      );
      if (actionCandidates.length === 1) {
        return actionCandidates[0];
      }
      if (actionCandidates.length > 0) {
        candidates = actionCandidates;
      }
    }

    if (candidates.length === 1) {
      return candidates[0];
    }

    return undefined;
  }

  private createPreflightFailureResult(failures: PreflightFailure[]): CallToolResult {
    const details = failures.map(failure => ({
      index: failure.index,
      toolName: failure.toolName,
      ...(failure.requestedToolName ? { requestedToolName: failure.requestedToolName } : {}),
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
            '\nChild contract is strict: calls[] with { name, arguments, optional callId }. Use canonical tool ids in child.name (omit provider prefixes like mcp__aglit...). Use p1_system action="view_action_input_schema" if you need the exact child schema.',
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

  private createPendingApprovalResult(children: ApprovalRequiredChild[]): CallToolResult {
    const details = children.map(child => ({
      index: child.index,
      toolName: child.toolName,
      requestedToolName: child.requestedToolName,
      reason: child.reason,
    }));
    const summary = children
      .map(
        child =>
          `child ${child.index + 1} (${child.requestedToolName}) requires approval${child.reason ? `: ${child.reason}` : '.'}`
      )
      .join('\n');

    return {
      content: [
        {
          type: 'text',
          text:
            `EXECUTE_TOOLS_PENDING_APPROVAL: This batch includes approval-gated child calls.\n${summary}` +
            '\nApprove the execute_tools wrapper and retry the same batch.',
        },
      ],
      isError: false,
      _meta: {
        toolName: this.name,
        approvalRequired: true,
        result: {
          status: 'pending_approval',
          pendingApprovalCount: children.length,
          results: details,
        },
      },
    };
  }

  private async resolveChildRequiresApproval(params: {
    agentId: string;
    sessionId: string;
    toolName: string;
    parameters: Record<string, any>;
  }): Promise<{ requiresApproval: boolean; reason: string | null }> {
    const agentService = this.agentManagementService as
      | {
          executeToolsChildRequiresApproval?: (params: {
            agentId: string;
            sessionId: string;
            toolName: string;
            args: Record<string, any>;
          }) => Promise<boolean> | boolean;
        }
      | undefined;
    if (!agentService || typeof agentService.executeToolsChildRequiresApproval !== 'function') {
      return { requiresApproval: false, reason: null };
    }

    try {
      const requiresApproval = await agentService.executeToolsChildRequiresApproval({
        agentId: params.agentId,
        sessionId: params.sessionId,
        toolName: params.toolName,
        args: params.parameters,
      });
      return {
        requiresApproval: Boolean(requiresApproval),
        reason: requiresApproval ? 'approval policy marks this child action as gated' : null,
      };
    } catch (error) {
      this.logExecution('execute_tools approval preflight fallback', {
        agentId: params.agentId,
        sessionId: params.sessionId,
        toolName: params.toolName,
        error: error instanceof Error ? error.message : String(error),
      });
      return { requiresApproval: false, reason: null };
    }
  }

  private async preflightToolCalls(params: {
    agentId: string;
    sessionId: string;
    wrapperApproved: boolean;
    parentToolReason?: string;
    parentApprovalRequest?: string;
    calls: ToolCall[];
  }): Promise<ExecuteToolsPreflightResult> {
    const { agentId, sessionId, wrapperApproved } = params;
    const normalizedCalls: PreflightedToolCall[] = [];
    const approvalRequiredChildren: ApprovalRequiredChild[] = [];
    const failures: PreflightFailure[] = [];

    for (const [index, rawToolCall] of params.calls.entries()) {
      const normalized = this.normalizeToolCall(rawToolCall, index, {
        toolReason: params.parentToolReason,
        approvalRequest: params.parentApprovalRequest,
      });
      if (!normalized.ok) {
        failures.push(normalized.failure);
        continue;
      }

      const {
        toolName: requestedToolName,
        parameters,
        requestedToolExecutionId,
      } = normalized.value;
      const resolvedTool = await this.resolveToolIdentifier(requestedToolName, parameters);
      if (!resolvedTool && this.toolsProviderService) {
        failures.push({
          index,
          toolName: requestedToolName,
          requestedToolName,
          error: `Tool not found: ${requestedToolName}.`,
          hint: 'Call p1_system action="list_tools" and use one canonical registered tool id exactly (for example p1_photos or custom_web_chatgpt). Do not pass provider-prefixed names like mcp__aglit...',
        });
        continue;
      }
      const resolvedToolName = resolvedTool?.resolvedToolName ?? requestedToolName;

      const validation = validateToolInputArgs(resolvedToolName, parameters);
      if (!validation.ok) {
        failures.push({
          index,
          toolName: resolvedToolName,
          requestedToolName,
          error: validation.error,
          hint: 'Check the child action name and required fields. If needed, call p1_system action="view_action_input_schema" for that tool/action before retrying.',
        });
        continue;
      }

      normalizedCalls.push({
        index,
        toolName: resolvedToolName,
        requestedToolName,
        parameters,
        requestedToolExecutionId,
      });

      if (!wrapperApproved) {
        const approvalResult = await this.resolveChildRequiresApproval({
          agentId,
          sessionId,
          toolName: resolvedToolName,
          parameters,
        });
        if (approvalResult.requiresApproval) {
          approvalRequiredChildren.push({
            index,
            toolName: resolvedToolName,
            requestedToolName,
            reason: approvalResult.reason ?? 'approval required',
          });
        }
      }
    }

    if (failures.length > 0) {
      return { ok: false, failures };
    }

    return { ok: true, calls: normalizedCalls, approvalRequiredChildren };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const calls = Array.isArray(args?.calls) ? (args.calls as ToolCall[]) : null;

      if (!calls || calls.length === 0) {
        if (Array.isArray(args?.tools)) {
          return this.createErrorResult(
            'Legacy execute_tools child array `tools` is no longer supported. Use `calls` with items shaped as { name, arguments, optional callId }.',
            {
              windowId: 'system',
            }
          );
        }
        return this.createErrorResult('calls array is required and must not be empty', {
          windowId: 'system',
        });
      }

      const sessionId = context?.sessionId || `execute-tools-${Date.now()}`;
      const agentId = context?.agentId || 'root-agent';
      const parentExecutionId =
        typeof context?.id === 'string' && context.id.trim().length > 0
          ? context.id.trim()
          : undefined;
      const source =
        typeof context?.source === 'string' && context.source.trim().length > 0
          ? context.source.trim()
          : undefined;
      const wrapperApproved = Boolean(
        context?.toolContext &&
        typeof context.toolContext === 'object' &&
        (context.toolContext as Record<string, unknown>).executeToolsWrapperApproved === true
      );
      const waitForResults = args.waitForResults !== false && args.wait_for_results !== false;
      const childWaitTimeoutMs = normalizeTimeoutMillis(
        args.childWaitTimeoutMs ?? args.child_timeout_ms,
        DEFAULT_CHILD_WAIT_TIMEOUT_MS
      );
      const parentToolReason = normalizeOptionalString(args?.x_aglit_ai_tool_reason);
      const parentApprovalRequest =
        normalizeOptionalString(args?.x_aglit_ai_approval_request) ??
        normalizeOptionalString(args?.x_aglit_approval_request);

      this.logExecution('Dispatching tools in parallel', {
        toolCount: calls.length,
        toolNames: calls.map(
          (t: ToolCall) => normalizeOptionalString((t as any)?.name) ?? 'unknown'
        ),
        agentId,
        sessionId,
        parentExecutionId,
        wrapperApproved,
        waitForResults,
        childWaitTimeoutMs,
      });

      const preflight = await this.preflightToolCalls({
        agentId,
        sessionId,
        wrapperApproved,
        parentToolReason,
        parentApprovalRequest,
        calls,
      });
      if (!preflight.ok) {
        return this.createPreflightFailureResult(preflight.failures);
      }
      if (!wrapperApproved && preflight.approvalRequiredChildren.length > 0) {
        return this.createPendingApprovalResult(preflight.approvalRequiredChildren);
      }

      const toolExecutionIds = preflight.calls.map(toolCall => toolCall.requestedToolExecutionId);

      if (!waitForResults) {
        for (const toolCall of preflight.calls) {
          this.dispatchViaEndpoint(
            agentId,
            toolCall.toolName,
            toolCall.parameters,
            sessionId,
            toolCall.requestedToolExecutionId,
            { parentExecutionId, executeToolsChildCall: true, source }
          );
        }

        this.logExecution('Parallel tool dispatch completed', {
          dispatchedCount: toolExecutionIds.length,
          mode: 'fire_and_forget',
        });

        return this.createSuccessResult(
          {
            mode: 'fire_and_forget',
            toolExecutionIds,
            dispatchedCount: toolExecutionIds.length,
            errorCount: 0,
            nextStep:
              'Call p1_system action="wait" and p1_system action="view_tool_result" for each child toolExecutionId.',
          },
          'system',
          `Dispatched ${toolExecutionIds.length} tools in parallel`
        );
      }

      const results = await Promise.all(
        preflight.calls.map(toolCall =>
          this.executeChildAndCaptureResult(toolCall, {
            agentId,
            sessionId,
            parentExecutionId,
            executeToolsChildCall: true,
            source,
            childWaitTimeoutMs,
          })
        )
      );
      const failureCount = results.filter(result => result.isError).length;
      const deferredCount = results.filter(result => result.status === 'deferred').length;
      const deferredResults = results.filter(result => result.status === 'deferred');
      const successCount = results.filter(
        result => !result.isError && result.status === 'completed'
      ).length;

      this.logExecution('Parallel tool execution completed', {
        dispatchedCount: toolExecutionIds.length,
        successCount,
        failureCount,
        deferredCount,
        mode: 'await_results',
      });

      return this.createSuccessResult(
        {
          mode: 'await_results',
          toolExecutionIds,
          dispatchedCount: toolExecutionIds.length,
          successCount,
          failureCount,
          deferredCount,
          errorCount: failureCount,
          results,
          deferredResults,
          nextStep:
            deferredCount > 0
              ? 'Completed child results are inline. Only call p1_system wait/view_tool_result for deferredResults toolExecutionIds.'
              : 'All child results are complete and inline. Do not call p1_system wait or view_tool_result for this batch.',
        },
        'system',
        deferredCount > 0
          ? `Executed ${toolExecutionIds.length} tools in parallel (${successCount} succeeded, ${failureCount} failed, ${deferredCount} deferred; completed results are inline)`
          : `Executed ${toolExecutionIds.length} tools in parallel (${successCount} succeeded, ${failureCount} failed; results are inline)`
      );
    } catch (error: any) {
      return this.createErrorResult(`Failed to execute tools: ${error.message || error}`, {
        windowId: 'system',
      });
    }
  }
}
