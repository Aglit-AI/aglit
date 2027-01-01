import { isMobileNativeRuntimeView, isPrivateNativeRuntimeView, mobileNativeRuntimeDeviceId, privateNativeRuntimeConfiguredAgent } from '../api/private-native-runtime';
import { isCustomerHostGuestView, customerHostConfiguredAgent } from '../api/customer-host-transport';
/**
 * Tool Executor Base - Core tool execution infrastructure
 *
 * This file provides the base executeTool function that the auto-generated
 * tool-client.ts imports from. Do not add manual tool helpers here - those
 * are auto-generated in src/generated/tool-client.ts.
 *
 * @see packages/types/schema/tool-schemas/*.yaml - Source schemas
 * @see scripts/sync/sync-tool-interface.js - Generator script
 * @see src/generated/tool-client.ts - Generated tool client
 */
import type {
  InferToolOutput,
  ToolExecutionRequest as GeneratedToolExecutionRequest,
  ToolInput,
  ToolOutput,
  TypedToolExecutionArguments,
  TypedToolId,
} from '@aglit-ai/types';
import { isBrowserHostedAppHostname } from '@aglit-ai/types';

import { createPublicRemoteRuntimeAPI, getRuntimeAPI } from '../api/runtime-api';
import { getRemoteDeviceId } from '../config/api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { maybeRecoverMacOSPermissionFromToolError } from '../utils/desktopPermissionRecovery';
import { isMissingTaskPresentation } from '../utils/persistedTaskTitle';
import { shouldUseRemoteRuntimeForToolExecution } from './useToolsAPITransport';

/** Window event carrying one tool call's duration; see utils/operationsTiming.ts. */
export const TOOL_TIMING_EVENT = 'aglit-tool-timing';

// =============================================================================
// Tool Execution Types
// =============================================================================

/**
 * Result type for tool execution
 */
export interface ToolExecutionResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  httpStatus?: number;
  /** Transport error code (for example device_pairing_required); never a tool error. */
  code?: string;
  isError?: boolean;
  deferred?: boolean;
  raw?: unknown;
}

// Some device failures wrap the reason in an object, even when the transport
// has already coerced it to "[object Object]" in Error.message.
export function toolErrorMessage(value: unknown, depth = 0): string | undefined {
  if (typeof value === 'string') {
    const text = value.trim();
    return text && !text.includes('[object Object]') ? text : undefined;
  }
  if (!value || typeof value !== 'object' || depth >= 4) return undefined;
  const detail = value as Record<string, unknown>;
  return toolErrorMessage(detail.message, depth + 1) ??
    toolErrorMessage(detail.error, depth + 1) ??
    toolErrorMessage(detail.body, depth + 1);
}

// Device tool results carry "[Tool Execution ID: …]" for the model. It stays in
// logs and raw results; the error people see keeps only the readable reason.
const TOOL_EXECUTION_ID_NOTE = /\s*\[Tool Execution ID:[^\]]*\]/giu;
export const userFacingToolError = (text: string | undefined): string | undefined =>
  text?.replace(TOOL_EXECUTION_ID_NOTE, '').trim() || undefined;

const normalizeExecutionEmployeeId = (value: string | null | undefined): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || trimmed === 'root-agent') {
    return null;
  }
  return trimmed;
};

const DEFERRED_TOOL_TIMEOUT_PATTERN =
  /did not finish within \d+s and is still running in the background/i;
const DEFERRED_TOOL_EXECUTION_ID_PATTERN = /tool execution id:\s*[a-f0-9-]{8,}/i;
const RECOVERABLE_TASK_ALREADY_RUNNING_PATTERN = /task .* is already running/i;

const isRecoverableUiTaskCollision = (
  toolName: TypedToolId,
  reason: string,
  errorText: string
): boolean =>
  toolName === 'p1_task' &&
  reason === 'Run task now from Console' &&
  RECOVERABLE_TASK_ALREADY_RUNNING_PATTERN.test(errorText);

export const isDeferredToolExecutionResult = (result: {
  error?: string;
  raw?: unknown;
}): boolean => {
  const raw = result.raw as
    | {
        _meta?: {
          deferred?: boolean;
          isExecuting?: boolean;
        };
      }
    | undefined;

  if (raw?._meta?.deferred === true || raw?._meta?.isExecuting === true) {
    return true;
  }

  const errorText = typeof result.error === 'string' ? result.error : '';
  return (
    DEFERRED_TOOL_TIMEOUT_PATTERN.test(errorText) &&
    DEFERRED_TOOL_EXECUTION_ID_PATTERN.test(errorText)
  );
};

/**
 * Additional metadata options for tool execution
 */
export interface ToolExecutionMetaOptions {
  /** Employee executing the tool; omitted calls resolve the authenticated installed employee. */
  employeeId?: string;
  /** Whether to hide this tool execution from the chat UI (defaults to true) */
  userHidden?: boolean;
  /** Optional session ID for log grouping */
  sessionId?: string;
  /** Explicit remote device scope for cross-employee hosted surfaces */
  deviceId?: string;
  /** Cancels a runtime HTTP read when its UI scope or deadline changes. */
  signal?: AbortSignal;
  /** Whether this was initiated by user action (defaults to true for UI calls) */
  userInitiated?: boolean;
  /** Source of the tool execution (e.g., 'user', 'agent') */
  source?: string;
  /** Terminal session ID for terminal-related tools */
  terminalSessionId?: string;
  /** Execute a read-only UI query without appending session audit or timeline records. */
  persistExecution?: boolean;
  /** Optional profile overrides for tool execution */
  profiles?: {
    browser?: string;
    terminal?: string;
    desktopApp?: string;
  };
}

/**
 * Options for executing a tool via the agent system
 */
export interface ExecuteToolOptions<
  TToolId extends TypedToolId = TypedToolId,
  TArgs extends ToolInput<TToolId> = ToolInput<TToolId>,
> extends ToolExecutionMetaOptions {
  /** The tool ID to execute */
  toolName: TToolId;
  /** Arguments to pass to the tool (strongly typed based on tool ID) */
  args?: TArgs;
  /** Required reason for the tool execution */
  x_aglit_ai_tool_reason: string;
  /** Risk score for Intelligent Approval and audited tool execution */
  x_aglit_ai_risk_score?: number;
  x_aglit_ai_approval_request?: string;
}

/**
 * JSON-RPC request format for tool execution
 */
interface ToolExecutionRequest<
  TToolId extends TypedToolId,
  TArgs extends ToolInput<TToolId>,
> extends GeneratedToolExecutionRequest {
  params: {
    name: TToolId;
    arguments: TypedToolExecutionArguments<TToolId, TArgs>;
  };
  context: {
    sessionId?: string;
    employeeId?: string;
    userHidden?: boolean;
  };
  _meta: {
    sessionId?: string;
    conversationSessionId?: string;
    stream: boolean;
    source?: string;
    terminalSessionId?: string;
    persistExecution?: boolean;
  };
  profiles?: {
    browser?: string;
    terminal?: string;
    desktopApp?: string;
  };
}

/**
 * JSON-RPC response format from tool execution
 */
interface ToolExecutionResponse<T = unknown> {
  jsonrpc: '2.0';
  id: string;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

// =============================================================================
// Core Execute Tool Function
// =============================================================================

/**
 * Execute a tool via the agent system with full type safety.
 *
 * This allows UI components to call first-party tools through the agent execution
 * pipeline, enabling a unified execution model where both AI agents and UI code
 * use the same tool infrastructure.
 *
 * @example
 * ```typescript
 * // Type-safe tool execution - output type is inferred from tool name
 * const result = await executeTool({
 *   toolName: 'p1_system_list_browser_profiles',
 *   x_aglit_ai_tool_reason: 'List browser profiles from Console',
 * });
 *
 * if (result.success && result.data) {
 *   // result.data is typed as P1SystemListBrowserProfilesOutput
 *   const { profiles, total } = result.data;
 *   console.log(`Found ${total} profiles`);
 * }
 * ```
 */
export async function executeTool<
  TToolId extends TypedToolId,
  const TArgs extends ToolInput<TToolId> = ToolInput<TToolId>,
>(
  options: ExecuteToolOptions<TToolId, TArgs>
): Promise<ToolExecutionResult<InferToolOutput<TToolId, TArgs>>> {
  const action = (options.args as Record<string, unknown> | undefined)?.action;
  // The performance reporter is itself a tool call; timing it would feed back into the telemetry.
  if (action === 'record_operations') return executeToolUntimed(options);
  const started = typeof performance === 'undefined' ? undefined : performance.now();
  // Host builds include this file, so announce the timing instead of importing the GA reporter;
  // the Console's operationsTiming listens for it.
  const finish = (outcome: 'healthy' | 'unhealthy' | 'network_error' | 'timeout') => {
    if (started === undefined || typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent(TOOL_TIMING_EVENT, { detail: {
      toolName: String(options.toolName), action: typeof action === 'string' ? action : undefined,
      durationMs: performance.now() - started, outcome,
    } }));
  };
  try {
    const result = await executeToolUntimed(options);
    finish(result.success ? 'healthy' : 'unhealthy');
    return result;
  } catch (error) {
    const reason = options.signal?.aborted ? options.signal.reason : undefined;
    // A caller that walked away is not a slow feature; its own timeout is.
    if (!reason || (reason instanceof DOMException && reason.name === 'TimeoutError')) {
      finish(reason ? 'timeout' : 'network_error');
    }
    throw error;
  }
}

async function executeToolUntimed<
  TToolId extends TypedToolId,
  const TArgs extends ToolInput<TToolId> = ToolInput<TToolId>,
>(
  options: ExecuteToolOptions<TToolId, TArgs>
): Promise<ToolExecutionResult<InferToolOutput<TToolId, TArgs>>> {
  const {
    toolName,
    args,
    employeeId: providedEmployeeId,
    userHidden = true,
    sessionId,
    deviceId,
    signal,
    x_aglit_ai_tool_reason,
    userInitiated = true, // Default to true for UI-initiated calls
    source = 'user', // Default to 'user' for UI-initiated calls
    terminalSessionId,
    persistExecution = true,
    profiles,
    x_aglit_ai_risk_score,
    x_aglit_ai_approval_request,
  } = options;
  // A person's own click needs no risk score: the runtime runs it without a second approval.
  // Only a caller that deliberately asks for native confirmation passes a score.
  const normalizedRiskScore = typeof x_aglit_ai_risk_score === 'number' && Number.isFinite(x_aglit_ai_risk_score)
    ? Math.max(0, Math.min(100, Math.round(x_aglit_ai_risk_score))) : undefined;

  const isRemoteChatMode =
    typeof window !== 'undefined' &&
    (() => {
      const runtime = getRemoteRuntime();
      return runtime.enabled;
    })();
  const normalizedProvidedEmployeeId = normalizeExecutionEmployeeId(providedEmployeeId);
  const activeRemoteContext = useRemoteScopeStore.getState().activeContext;
  const explicitDeviceId = deviceId?.trim();
  const resolvedRemoteEmployeeId =
    isRemoteChatMode && !explicitDeviceId
      ? normalizeExecutionEmployeeId(activeRemoteContext?.resolvedEmployeeId)
      : null;
  const remoteRuntimeEnabled = typeof window !== 'undefined' ? getRemoteRuntime().enabled : false;
  const shouldUseRemoteRuntimeApi = Boolean(explicitDeviceId) ||
    typeof window !== 'undefined' &&
    shouldUseRemoteRuntimeForToolExecution({
      toolName,
      args: args as Record<string, unknown> | undefined,
      isRemoteChatMode,
      remoteRuntimeEnabled,
      remoteDeviceId: getRemoteDeviceId(),
      hasElectronInvoke: Boolean(window.electronAPI?.invoke),
      isHostedBrowserApp:
        !window.electronAPI?.invoke && isBrowserHostedAppHostname(window.location.hostname),
    });
  const mobileRuntime = isMobileNativeRuntimeView();
  const mobilePipelineRequest = toolName === 'p1_pipeline' ||
    (toolName === 'p1_employee' && !explicitDeviceId && (args as Record<string, unknown> | undefined)?.action === 'list');
  let employeeId: string | undefined = normalizedProvidedEmployeeId ?? resolvedRemoteEmployeeId ?? undefined;
  if (mobileRuntime && (mobilePipelineRequest || !employeeId)) employeeId = await privateNativeRuntimeConfiguredAgent();
  else if (!employeeId && isCustomerHostGuestView()) employeeId = await customerHostConfiguredAgent();
  else if (!employeeId && !shouldUseRemoteRuntimeApi) {
    const metadata = await getRuntimeAPI().listAgents();
    const installedId = normalizeExecutionEmployeeId(metadata.installedEmployeeId);
    if (!metadata.success || !installedId || !metadata.agents?.some(agent => agent.id === installedId))
      throw new Error('Installed employee identity unavailable');
    employeeId = installedId;
  }
  // A device-bound remote request may omit the employee selector during discovery.
  // Consolidated native authorization supplies that device's persisted installed employee.

  // A directory or task list can stall after the device channel connects.
  // Bound only non-persisted remote reads so the Tasks query can retry that device.
  const taskReadTimeout = shouldUseRemoteRuntimeApi && !persistExecution &&
    (toolName === 'p1_task' || toolName === 'p1_employee') &&
    (args as { action?: string } | undefined)?.action === 'list'
    ? AbortSignal.timeout(12_000)
    : undefined;
  const requestSignal = signal && taskReadTimeout
    ? AbortSignal.any([signal, taskReadTimeout])
    : signal ?? taskReadTimeout;
  const requestId = `tool:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const normalizedSessionId =
    typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId.trim() : null;
  // Keep hidden session defaults for local desktop UI tooling, but in remote chat
  // contexts do not force "hidden" so server-side auth/session routing can apply.
  // Schema discovery reads a tool contract, not a chat. Do not invent a hidden
  // session for this non-persisted query; explicit sessions retain their scope.
  const schemaDiscovery = !persistExecution && toolName === 'p1_system' &&
    (args as Record<string, unknown> | undefined)?.action === 'view_action_input_schema';
  const effectiveSessionId = normalizedSessionId ?? (isRemoteChatMode || schemaDiscovery ? undefined : 'hidden');

  const request: ToolExecutionRequest<TToolId, TArgs> = {
    jsonrpc: '2.0',
    id: requestId,
    method: 'tools/call',
    params: {
      name: toolName,
      arguments: {
        ...((args as Record<string, unknown>) || {}),
        x_aglit_ai_tool_reason,
        ...(normalizedRiskScore !== undefined ? { x_aglit_ai_risk_score: normalizedRiskScore } : {}),
        ...(x_aglit_ai_approval_request ? { x_aglit_ai_approval_request } : {}),
        __userInitiated: userInitiated,
      } as unknown as TypedToolExecutionArguments<TToolId, TArgs>,
    },
    context: {
      sessionId: effectiveSessionId,
      employeeId,
      userHidden,
    },
    _meta: {
      sessionId: effectiveSessionId,
      conversationSessionId: effectiveSessionId,
      stream: false,
      source, // Always include source (defaults to 'user')
      persistExecution,
      ...(terminalSessionId && { terminalSessionId }),
    },
    ...(profiles ? { profiles } : {}),
  };

  try {
    requestSignal?.throwIfAborted();
    const requestOptions = requestSignal ? { signal: requestSignal } : undefined;
    if (isPrivateNativeRuntimeView() && !employeeId) throw new Error('Native employee identity unavailable');
    if (isPrivateNativeRuntimeView() && toolName === 'p1_chat' && (args as Record<string, unknown> | undefined)?.action === 'get_config') {
      const input = args as Record<string, unknown>;
      if (Object.keys(input).some(key => !['action', 'employee_id'].includes(key)) || input.employee_id !== employeeId ||
          (isMobileNativeRuntimeView() && deviceId !== undefined && deviceId !== mobileNativeRuntimeDeviceId()) || profiles !== undefined || terminalSessionId !== undefined) {
        throw new Error('Native chat-config selectors or fields are invalid');
      }
      if (!employeeId) throw new Error('Native employee identity unavailable');
      const result = await getRuntimeAPI().getAgentChatConfig(employeeId);
      if (result?.success !== true || result.employeeId !== employeeId || !result.chatConfig || typeof result.chatConfig !== 'object') {
        throw new Error('Native chat configuration unavailable');
      }
      return { success: true, isError: false,
        data: { ...result.chatConfig, action: 'get_config', success: true, employeeId } as InferToolOutput<TToolId, TArgs> };
    }
    // Use RuntimeAPI for remote contexts (handles encryption, signing, correct paths)
    // Use IPC for desktop context (REST endpoints are disabled)
    let response: ToolExecutionResponse<ToolOutput<TToolId>>;

    if (isPrivateNativeRuntimeView()) {
      // Hosted native surfaces keep UI tool reads on their original runtime.
      // The UI hostname must not redirect a phone's todos to the public tool route.
      response = (await getRuntimeAPI().executeTool(
        request, employeeId, deviceId, requestOptions
      )) as ToolExecutionResponse<ToolOutput<TToolId>>;
    } else if (shouldUseRemoteRuntimeApi) {
      const runtimeApi = isRemoteChatMode
        ? getRuntimeAPI()
        : createPublicRemoteRuntimeAPI(normalizedProvidedEmployeeId ?? employeeId);
      response = (await runtimeApi.executeTool(
        request,
        normalizedProvidedEmployeeId ?? undefined,
        deviceId,
        requestOptions
      )) as ToolExecutionResponse<ToolOutput<TToolId>>;
    } else if (typeof window !== 'undefined' && window.electronAPI?.invoke) {
      if (!employeeId) throw new Error('Installed employee identity unavailable');
      const ipcResponse = await window.electronAPI.invoke('api', {
        method: 'POST',
        path: `/agents/${employeeId}/tools/execute`,
        body: request,
      });
      response = ipcResponse as ToolExecutionResponse<ToolOutput<TToolId>>;
    } else {
      response = (await getRuntimeAPI().executeTool(
        request,
        employeeId,
        deviceId,
        requestOptions
      )) as ToolExecutionResponse<ToolOutput<TToolId>>;
    }

    requestSignal?.throwIfAborted();
    if (response.error) {
      console.error(`❌ [executeTool] JSON-RPC error for ${toolName}:`, response.error);
      return {
        success: false,
        error: userFacingToolError(toolErrorMessage(response.error) ?? toolErrorMessage(response.error.data)),
        isError: true,
      };
    }

    // The tool result is wrapped in MCP response format.
    // Most tools place their payload in _meta.result, but some legacy/system
    // tools still return the data directly on _meta. Support both shapes.
    const toolResult = response.result as any;
    const meta = toolResult?._meta;
    const hasAgentToolError = meta?.agentToolError === true;
    const isError = toolResult?.isError === true || hasAgentToolError;
    const actualData =
      meta && typeof meta === 'object' && 'result' in meta ? (meta as any).result : meta;

    const shouldLogChatPayloadDebug =
      toolName === 'p1_chat' &&
      typeof window !== 'undefined' &&
      (window as any).__AGLIT_DEBUG_CHAT_PAYLOAD__ === true;
    if (shouldLogChatPayloadDebug) {
      const debugPayload = {
        hasToolResult: !!toolResult,
        toolResultKeys: toolResult ? Object.keys(toolResult) : [],
        hasMeta: !!meta,
        metaKeys: meta ? Object.keys(meta) : [],
        hasMetaResult: meta && 'result' in meta,
        actualDataKeys: actualData && typeof actualData === 'object' ? Object.keys(actualData) : [],
      };
      console.debug(`🔧 [executeTool] Data extraction for ${toolName}:`, debugPayload);
    }

    if (isError) {
      const errorText = toolErrorMessage(toolResult?.content?.[0]?.text) ??
        toolErrorMessage(actualData?.error) ?? 'Tool execution failed';
      const deferred = isDeferredToolExecutionResult({
        error: errorText,
        raw: toolResult,
      });
      const reason =
        typeof request.params?.arguments?.x_aglit_ai_tool_reason === 'string'
          ? request.params.arguments.x_aglit_ai_tool_reason
          : '';
      const isDesktopAutostartNoDisplayError =
        toolName === 'p1_desktop' &&
        reason === 'Auto-start remote workspace desktop stream from Console' &&
        /no connected displays were detected/i.test(errorText);
      if (deferred) {
        console.info(`⏳ [executeTool] Deferred result for ${toolName}:`, errorText);
      } else if (isDesktopAutostartNoDisplayError) {
        console.info(
          `ℹ️ [executeTool] Auto-start desktop stream unavailable for ${toolName}:`,
          errorText
        );
      } else if (
        toolName === 'p1_task' &&
        reason === 'Resolve task chat title from Console' &&
        isMissingTaskPresentation(errorText)
      ) {
        // Optional presentation for an old/deleted task must not report a failed chat.
        // Keep the failure result for the caller; auth and other errors still surface.
        console.debug('[executeTool] Optional task title unavailable:', errorText);
      } else if (isRecoverableUiTaskCollision(toolName, reason, errorText)) {
        // The UI recovers by reopening the already-running task session, so
        // this expected collision should not create console noise.
      } else {
        console.error(`❌ [executeTool] Tool error for ${toolName}:`, errorText);
      }
      void maybeRecoverMacOSPermissionFromToolError(toolName, errorText);
      return {
        success: false,
        error: userFacingToolError(errorText) ?? 'Tool execution failed',
        isError: true,
        deferred,
        raw: toolResult,
      };
    }

    return {
      success: true,
      data: actualData,
      isError: false,
      raw: toolResult,
    };
  } catch (error) {
    const message = taskReadTimeout?.aborted && requestSignal?.reason === taskReadTimeout.reason
      ? 'The task read timed out while waiting for the device.'
      : toolErrorMessage(error);
    const httpStatus = error instanceof Error && 'status' in error && typeof error.status === 'number'
      ? error.status : undefined;
    const body = error instanceof Error && 'body' in error ? error.body : null;
    const denial = httpStatus === 403 && body && typeof body === 'object' &&
      'error' in body && (body.error === 'team_role_forbidden' || body.error === 'review_access_restricted')
      ? body.error : undefined;
    const code = denial ? denial
      : error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code : undefined;
    return {
      success: false,
      error: userFacingToolError(message),
      ...(httpStatus === undefined ? {} : { httpStatus }),
      ...(code === undefined ? {} : { code }),
      isError: true,
    };
  }
}

// Re-export types for convenience
export type { TypedToolId, ToolInput, ToolOutput };

export default executeTool;
