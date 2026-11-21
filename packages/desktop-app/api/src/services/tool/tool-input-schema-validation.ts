import { collectInputIssues } from '@aglit-ai/runtime-api/provider/input-schema';
import { getToolActionInputSchema, getToolSchema } from '@aglit-ai/types';

/** Retired routing hints are discarded; configuration tools retain their declared inputs. */
export function omitRetiredToolScopeInput(
  toolId: string,
  args: Record<string, unknown>
): Record<string, unknown> {
  if (!['p1_task', 'p1_employee', 'p1_agent', 'p1_chat', 'p1_tool', 'p1_system'].includes(toolId))
    return { ...args };
  return Object.fromEntries(
    Object.entries(args).filter(
      ([key]) =>
        ![
          'workspaceId',
          'workspace_id',
          'defaultWorkspaceId',
          'default_workspace_id',
          '_defaultWorkspaceId',
          'strict_workspace_scope',
        ].includes(key)
    )
  );
}

export type GeneratedToolInputIssue = {
  path: string;
  code: 'invalid_type' | 'invalid_value' | 'missing_required' | 'unknown_field' | 'schema_missing';
  message: string;
};

export type GeneratedToolInputValidation =
  | { ok: true }
  | {
      ok: false;
      toolId: string;
      action?: string;
      issues: GeneratedToolInputIssue[];
      unknownFields: string[];
    };

/** Normalize legacy browser child-call fields from restored custom action tools. */
export function normalizeCustomBrowserToolInput(args: Record<string, unknown>): void {
  const action = typeof args.action === 'string' ? args.action : '';
  const schema = action ? getToolActionInputSchema('p1_browser', action) : undefined;
  const supportsBackground = Boolean(schema?.properties?.openInBackground);
  // Restored custom tools may attach legacy focus flags to every child call.
  // Convert them only for actions whose current contract supports navigation focus.
  if (supportsBackground && args.openInBackground === undefined) {
    if (args.background === true || args.active === false) {
      args.openInBackground = true;
    } else if (args.background === false || args.active === true) {
      args.openInBackground = false;
    }
  }
  delete args.background;
  delete args.active;
  delete args.openInNewTab;
  delete args.assetEmployeeId;
  delete args.assetSessionId;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const validateExecutionEnvelope = (
  args: Record<string, unknown>,
  issues: GeneratedToolInputIssue[]
): Record<string, unknown> => {
  const actionArgs = { ...args };
  const reason = actionArgs.x_aglit_ai_tool_reason;
  if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length === 0)) {
    issues.push({
      path: 'x_aglit_ai_tool_reason',
      code: 'invalid_type',
      message: 'must be a non-empty string',
    });
  }
  delete actionArgs.x_aglit_ai_tool_reason;

  const riskScore = actionArgs.x_aglit_ai_risk_score;
  if (riskScore !== undefined && (typeof riskScore !== 'number' || !Number.isFinite(riskScore))) {
    issues.push({
      path: 'x_aglit_ai_risk_score',
      code: 'invalid_type',
      message: 'must be a finite number',
    });
  }
  delete actionArgs.x_aglit_ai_risk_score;

  const approvalRequest = actionArgs.x_aglit_ai_approval_request;
  if (
    approvalRequest !== undefined &&
    (typeof approvalRequest !== 'string' || approvalRequest.trim().length === 0)
  ) {
    issues.push({
      path: 'x_aglit_ai_approval_request',
      code: 'invalid_type',
      message: 'must be a non-empty string',
    });
  }
  delete actionArgs.x_aglit_ai_approval_request;

  const approvalImage = actionArgs.x_aglit_ai_tool_approval_image;
  if (
    approvalImage !== undefined &&
    (typeof approvalImage !== 'string' || approvalImage.trim().length === 0)
  ) {
    issues.push({
      path: 'x_aglit_ai_tool_approval_image',
      code: 'invalid_type',
      message: 'must be a non-empty string',
    });
  }
  delete actionArgs.x_aglit_ai_tool_approval_image;
  delete actionArgs.x_aglit_ai_approval_resource;

  const requestedChatTitle = actionArgs.x_aglit_ai_set_chat_title;
  if (
    requestedChatTitle !== undefined &&
    (typeof requestedChatTitle !== 'string' || requestedChatTitle.trim().length === 0)
  ) {
    issues.push({
      path: 'x_aglit_ai_set_chat_title',
      code: 'invalid_type',
      message: 'must be a non-empty string',
    });
  }
  delete actionArgs.x_aglit_ai_set_chat_title;

  const userInitiated = actionArgs.__userInitiated;
  if (userInitiated !== undefined && typeof userInitiated !== 'boolean') {
    issues.push({
      path: '__userInitiated',
      code: 'invalid_type',
      message: 'must be boolean',
    });
  }
  delete actionArgs.__userInitiated;

  const customToolInvokeReadOnly = actionArgs.__customToolInvokeReadOnly;
  if (customToolInvokeReadOnly !== undefined && typeof customToolInvokeReadOnly !== 'boolean') {
    issues.push({
      path: '__customToolInvokeReadOnly',
      code: 'invalid_type',
      message: 'must be boolean',
    });
  }
  delete actionArgs.__customToolInvokeReadOnly;
  return actionArgs;
};

/** Call only after generated input validation; retain action fields for narrower native scopes. */
export const omitToolExecutionEnvelope = (args: Record<string, unknown>): Record<string, unknown> =>
  validateExecutionEnvelope(args, []);

// Action schemas are the deny-by-default execution boundary. Exact routing fields such as a
// task continuation's run_id must be declared there before the handler can safely consume them.
export function validateGeneratedToolInput(
  toolId: string,
  args: Record<string, unknown>,
  options?: { authenticatedEmployeeDelegation?: boolean }
): GeneratedToolInputValidation {
  // New requests must satisfy the declared schema; migration of persisted task
  // definitions may omit retired hints separately, before execution.
  const validationArgs = { ...args };
  if (toolId === 'p1_task' && options?.authenticatedEmployeeDelegation) {
    // These values are signed handoff metadata, not public p1_task input. The employee
    // delegation middleware validates them before this generic execution boundary, while
    // TaskTool still needs the originals to construct the delegated task prompt.
    delete validationArgs.delegation_message;
    delete validationArgs.estimated_duration_minutes;
  }
  const action =
    typeof validationArgs.action === 'string' && validationArgs.action.trim()
      ? validationArgs.action.trim()
      : undefined;
  const toolSchema = getToolSchema(toolId);
  const schema = action
    ? (getToolActionInputSchema(toolId, action) ?? toolSchema?.inputSchema)
    : toolSchema?.inputSchema;
  if (!schema) {
    return {
      ok: false,
      toolId,
      ...(action ? { action } : {}),
      issues: [
        {
          path: action ? 'action' : '$',
          code: 'schema_missing',
          message: action
            ? `generated schema has no ${toolId} action ${action}`
            : `generated schema has no contract for ${toolId}`,
        },
      ],
      unknownFields: [],
    };
  }
  const issues: GeneratedToolInputIssue[] = [];
  const actionArgs = validateExecutionEnvelope(validationArgs, issues);
  // Envelope validation must not hide fields explicitly declared by the action contract.
  // Keep internal authority flags separate; restore only public presentation inputs.
  for (const key of [
    'x_aglit_ai_tool_reason',
    'x_aglit_ai_risk_score',
    'x_aglit_ai_approval_request',
    'x_aglit_ai_tool_approval_image',
    'x_aglit_ai_set_chat_title',
  ]) {
    if (isRecord(schema.properties) && Object.prototype.hasOwnProperty.call(schema.properties, key) &&
        Object.prototype.hasOwnProperty.call(validationArgs, key)) {
      actionArgs[key] = validationArgs[key];
    }
  }
  issues.push(...collectInputIssues(schema, actionArgs));
  if (issues.length === 0) return { ok: true };
  return {
    ok: false,
    toolId,
    ...(action ? { action } : {}),
    issues,
    unknownFields: issues.filter(issue => issue.code === 'unknown_field').map(issue => issue.path),
  };
}
