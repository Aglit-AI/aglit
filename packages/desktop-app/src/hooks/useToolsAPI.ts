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
import type { TypedToolId, ToolInput, ToolOutput, InferToolOutput } from '@aglit-ai/types';

import { getRuntimeAPI } from '../api/runtime-api';
import { typedApi } from '../api/desktop-api';
import { isRemotePublicChatPagePath, isRemoteWorkspacePagePath } from '../config/api';
import { maybeRecoverMacOSPermissionFromToolError } from '../utils/desktopPermissionRecovery';
import { shouldUseRootAgentForRemoteUiBootstrap } from './useToolsApiRemoteBootstrap';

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
  isError?: boolean;
  deferred?: boolean;
  raw?: unknown;
}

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
  reason === 'UI: Run task now' &&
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
  /** Agent ID to execute the tool as (defaults to 'root-agent') */
  agentId?: string;
  /** Whether to hide this tool execution from the chat UI (defaults to true) */
  userHidden?: boolean;
  /** Optional session ID for log grouping */
  sessionId?: string;
  /** Whether this was initiated by user action (defaults to true for UI calls) */
  userInitiated?: boolean;
  /** Source of the tool execution (e.g., 'user', 'agent') */
  source?: string;
  /** Terminal session ID for terminal-related tools */
  terminalSessionId?: string;
  /** Whether to hide user actions from agent */
  hiddenFromConversation?: boolean;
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
}

/**
 * JSON-RPC request format for tool execution
 */
interface ToolExecutionRequest {
  jsonrpc: '2.0';
  id: string;
  params: {
    name: string;
    arguments: Record<string, unknown>;
  };
  context: {
    sessionId?: string;
    agentId: string;
    userHidden?: boolean;
  };
  _meta: {
    sessionId?: string;
    conversationSessionId?: string;
    stream: boolean;
    source?: string;
    terminalSessionId?: string;
    hiddenFromConversation?: boolean;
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
 *   x_aglit_ai_tool_reason: 'UI: List browser profiles',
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
  const {
    toolName,
    args,
    agentId: _providedAgentId, // Intentionally ignored in remote mode for security
    userHidden = true,
    sessionId,
    x_aglit_ai_tool_reason,
    userInitiated = true, // Default to true for UI-initiated calls
    source = 'user', // Default to 'user' for UI-initiated calls
    terminalSessionId,
    hiddenFromConversation = true, // Default to true to hide UI tools from recents
    profiles,
  } = options;

  // In remote chat modes (public/user/workspace), we MUST use the server-resolved agent ID from window.__AGENT_ID__
  // This is set by the server based on subdomain resolution and CANNOT be overridden by client code
  // to prevent agent injection attacks
  const isRemoteChatMode =
    typeof window !== 'undefined' &&
    (() => {
      const chatMode = (window as any).__CHAT_MODE__;
      const remoteScope = (window as any).__REMOTE_CHAT_SCOPE__;
      const pathname =
        typeof window.location?.pathname === 'string' ? window.location.pathname : '';
      const hasRemoteModeHint =
        chatMode === 'public' ||
        chatMode === 'workspace' ||
        chatMode === 'user' ||
        remoteScope === 'public' ||
        remoteScope === 'workspace' ||
        remoteScope === 'user';
      const hasRemoteRoute =
        pathname.startsWith('/remote-access/') ||
        isRemotePublicChatPagePath(pathname) ||
        isRemoteWorkspacePagePath(pathname);
      const hasRemoteBaseHint =
        typeof (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ === 'string' ||
        typeof (window as any).__REMOTE_CHAT_BASE_PATH__ === 'string';
      return hasRemoteModeHint && (hasRemoteRoute || hasRemoteBaseHint);
    })();
  const resolvedAgentId =
    typeof window !== 'undefined'
      ? (() => {
          const explicitAgentId =
            typeof (window as any).__AGENT_ID__ === 'string'
              ? ((window as any).__AGENT_ID__ as string).trim()
              : '';
          if (explicitAgentId) {
            return explicitAgentId;
          }
          const workspacePrimaryAssistantAgentId =
            typeof (window as any).__AGLIT_ACCESS__?.primaryAssistantAgentId === 'string'
              ? ((window as any).__AGLIT_ACCESS__.primaryAssistantAgentId as string).trim()
              : '';
          return workspacePrimaryAssistantAgentId || null;
        })()
      : null;

  // For remote chat: ALWAYS use server-resolved agent ID (prevents injection attacks)
  // For desktop: default to root-agent (custom agents don't have system tools)
  // Note: providedAgentId is intentionally ignored in remote mode for security
  const agentId =
    isRemoteChatMode && shouldUseRootAgentForRemoteUiBootstrap(toolName)
      ? 'root-agent'
      : isRemoteChatMode && resolvedAgentId
        ? resolvedAgentId
        : _providedAgentId?.trim() || 'root-agent';

  const requestId = `tool:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const normalizedSessionId =
    typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId.trim() : null;
  // Keep hidden session defaults for local desktop UI tooling, but in remote chat
  // contexts do not force "hidden" so server-side auth/session routing can apply.
  const effectiveSessionId = normalizedSessionId ?? (isRemoteChatMode ? undefined : 'hidden');

  const request: ToolExecutionRequest = {
    jsonrpc: '2.0',
    id: requestId,
    params: {
      name: toolName,
      arguments: {
        ...((args as Record<string, unknown>) || {}),
        x_aglit_ai_tool_reason,
        __userInitiated: userInitiated,
      },
    },
    context: {
      sessionId: effectiveSessionId,
      agentId,
      userHidden,
    },
    _meta: {
      sessionId: effectiveSessionId,
      conversationSessionId: effectiveSessionId,
      stream: false,
      source, // Always include source (defaults to 'user')
      hiddenFromConversation, // Always include (defaults to true for UI tools)
      ...(terminalSessionId && { terminalSessionId }),
    },
    ...(profiles ? { profiles } : {}),
  };

  try {
    // Use RuntimeAPI for remote contexts (handles encryption, signing, correct paths)
    // Use IPC for desktop context (REST endpoints are disabled)
    let response: ToolExecutionResponse<ToolOutput<TToolId>>;

    if (isRemoteChatMode) {
      response = (await getRuntimeAPI().executeTool(request, agentId)) as ToolExecutionResponse<
        ToolOutput<TToolId>
      >;
    } else if (typeof window !== 'undefined' && window.electronAPI?.invoke) {
      const ipcResponse = await window.electronAPI.invoke('api', {
        method: 'POST',
        path: `/agents/${agentId}/tools/execute`,
        body: request,
      });
      response = ipcResponse as ToolExecutionResponse<ToolOutput<TToolId>>;
    } else {
      // Fallback to REST for non-desktop contexts (should not happen in normal usage)
      response = (await typedApi.post('/agents/{agentId}/tools/execute', request as any, {
        params: { agentId },
      })) as unknown as ToolExecutionResponse<ToolOutput<TToolId>>;
    }

    if (response.error) {
      console.error(`❌ [executeTool] JSON-RPC error for ${toolName}:`, response.error);
      return {
        success: false,
        error: response.error.message,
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
      const errorText = toolResult?.content?.[0]?.text || 'Tool execution failed';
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
        reason === 'UI: Auto-start remote workspace desktop stream' &&
        /no connected displays were detected/i.test(errorText);
      if (deferred) {
        console.info(`⏳ [executeTool] Deferred result for ${toolName}:`, errorText);
      } else if (isDesktopAutostartNoDisplayError) {
        console.info(
          `ℹ️ [executeTool] Auto-start desktop stream unavailable for ${toolName}:`,
          errorText
        );
      } else if (isRecoverableUiTaskCollision(toolName, reason, errorText)) {
        // The UI recovers by reopening the already-running task session, so
        // this expected collision should not create console noise.
      } else {
        console.error(`❌ [executeTool] Tool error for ${toolName}:`, errorText);
      }
      void maybeRecoverMacOSPermissionFromToolError(toolName, errorText);
      return {
        success: false,
        error: errorText,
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
    const message = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      error: message,
      isError: true,
    };
  }
}

// Re-export types for convenience
export type { TypedToolId, ToolInput, ToolOutput };

export default executeTool;
