import { executeToolCall } from '@aglit-ai/runtime-api/provider/tools';
import { manualTodoActor } from '../chat/todo-manual-completion';
import { explicitTaskCancel, explicitTaskCompletion, explicitTaskReassignment } from '../tool/first-party-providers/system/tools/task-action-authorization';
import { explicitDashboardRefresh } from '../provider/project-dashboard';
import { userPresenceVerifiedApproval } from '../tool/first-party-providers/system/tools/biometric-approval';
import { readTodoEditFollowUp } from '../chat/todo-edit-follow-up';
import { resolveAuthenticatedMessageAuthor } from '../chat/authenticated-message-author';
import { isEmployeeDelegationId } from '@aglit-ai/types/employee-task-delegation';
import {
  PRIVATE_TASK_CONTINUATION_EMPLOYEE_META,
  withTaskContinuationAuthor,
  type TaskContinuationAuthor,
} from '../chat/task-continuation-author';
import { customerGuestConsoleReceipt } from '../sdk/customer-guest-console-principal';
import { isAuthenticatedLocalSdkRequest } from '../sdk/local-sdk-authorization';
import { getAuthenticatedRemoteChannel } from '../../middleware/remote-channel-principal';
import { isDesktopRendererRequest } from '../../utils/desktop-renderer-request';
import type { RemoteAccessRequest } from '../../middleware/remote-api-access-security-middleware';
import * as crypto from 'crypto';
import { Request, Response } from 'express';
import { container } from 'tsyringe';
import type { AglitToolRequestMeta } from '@aglit-ai/types';
import { AgentConfig, AgentToolContext, CallToolResult, JSONRPCResponse } from '@aglit-ai/types';
import { updateSessionTitle } from '../chat/chat-history-service';
import { emitEventToSession, hasProviderInvocationOwnerForSession, setSessionTitle } from '../chat/chat-orchestrator-service';
import { ProviderTool } from '../tool/tool-provider-types';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { withoutSecretFields } from '../tool/sensitive-tool-result';
import { TaskService } from '../task/task-service';
import { parseTaskCreationAudience } from '../task/task-creation-audience';
import type { ReassignmentProject } from '../devices/task-reassignment-project';
import type { TeammateApprovalAuthority } from '../task/teammate-approval-authority';
import { verboseLog, normalizeOptionalString, resolveWebsiteFaviconUrl } from './employee-tool-support';
import type { EmployeeToolExecution } from './employee-tool-execution';
import {
  toolPerformanceLabel,
  appendToolPerformanceLog,
  ToolExecutionCancelledError,
  appendAglitProxyDebugLog,
  enrolledEmployeeTaskSourceDeviceId,
  resolveSessionPath,
} from './employee-tool-execution-support';

export interface NonStreamingToolExecutionState {
  toolExecutionIdForNonStreaming: string | null;
  toolStartTimeMs: number;
  emitToolEventFn: | ((
          eventType: 'tool_start' | 'tool_complete' | 'tool_error',
          data: Record<string, unknown>
        ) => void)
      | null;
  baseMetadataForNonStreaming: Record<string, unknown> | null;
  persistToolExecutionForNonStreaming: boolean;
}

export type ToolExecutionDispatchContext = {
  addAutopilotToResult: EmployeeToolExecution['addAutopilotToResult'];
  addToolExecutionIdToResult: EmployeeToolExecution['addToolExecutionIdToResult'];
  ensureToolReasonInResult: EmployeeToolExecution['ensureToolReasonInResult'];
  ports: EmployeeToolExecution['ports'];
  registerActiveToolExecution: EmployeeToolExecution['registerActiveToolExecution'];
  resolveToolTimeoutMillis: EmployeeToolExecution['resolveToolTimeoutMillis'];
  throwIfSessionStopped: EmployeeToolExecution['throwIfSessionStopped'];
  unregisterActiveToolExecution: EmployeeToolExecution['unregisterActiveToolExecution'];
};

export type ToolExecutionErrorContext = {
  ports: EmployeeToolExecution['ports'];
};

export async function dispatchEmployeeTool(
  this: ToolExecutionDispatchContext,
  {
    req,
    res,
    employeeId,
    toolName,
    args,
    requestSessionId,
    callerSessionId,
    sessionPath,
    _meta,
    tool,
    agentConfig,
    requestToolContext,
    normalizedToolReason,
    normalizedToolRiskScore,
    effectiveRequestedToolExecutionId,
    requiresApproval,
    cachedSessionConfig,
    sessionAutoApprove,
    userInitiated,
    persistToolExecutionRequested,
    operation,
    pendingToolExecutionIdFromApproval,
    executeStart,
    toolsProviderService,
    approvedParentCustomToolId,
    requiresRuntimeApproval,
    approvalStatusForMetadata,
    approvalBypassReason,
    pendingToolStartEmitted,
    isStoppedSessionResumeControl,
    delegatedCreate,
    delegatedProject,
    delegatedApproval,
    requestedChatTitle,
    state,
  }: {
    req: Request;
    res: Response;
    employeeId: string;
    toolName: string;
    args: Record<string, any>;
    requestSessionId: string | undefined;
    callerSessionId: string | undefined;
    sessionPath: string | undefined;
    _meta: AglitToolRequestMeta;
    tool: ProviderTool;
    agentConfig: AgentConfig;
    requestToolContext: AgentToolContext;
    normalizedToolReason: string | null;
    normalizedToolRiskScore: number | null;
    effectiveRequestedToolExecutionId: string | null;
    requiresApproval: boolean;
    cachedSessionConfig: any;
    sessionAutoApprove: boolean;
    userInitiated: boolean;
    persistToolExecutionRequested: boolean;
    operation: string | undefined;
    pendingToolExecutionIdFromApproval: string | null;
    executeStart: number;
    toolsProviderService: ToolsProviderService;
    approvedParentCustomToolId: string;
    requiresRuntimeApproval: boolean;
    approvalStatusForMetadata: 'pending' | 'approved' | 'not_required';
    approvalBypassReason: 'user_initiated' | 'team_autopilot' | 'session_auto_approve' | 'desktop_disabled' | 'internal_tool_metadata' | 'execute_tools_child_call' | null;
    pendingToolStartEmitted: boolean;
    isStoppedSessionResumeControl: boolean;
    delegatedCreate: boolean;
    delegatedProject: ReassignmentProject | undefined;
    delegatedApproval?: TeammateApprovalAuthority;
    requestedChatTitle: string | null;
    state: NonStreamingToolExecutionState;
  },
) {

  // Non-streaming execution using typed method with agent-configured timeout
  // Board UI reads have no persisted execution for wait/view_tool_result to resolve.
  // Return their final value within a bounded request instead of a pending receipt.
  // Read-only status comes from the resolved tool metadata, never caller claims.
  const awaitUiReadResult =
    userInitiated &&
    _meta.source === 'user' &&
    !persistToolExecutionRequested &&
    (toolName === 'p1_employee' || toolName === 'p1_task') &&
    operation === 'list' &&
    this.ports.resolveAutoExecuteSetting(tool?.isReadOnly, operation) === true;
  const configuredToolTimeoutMs = this.resolveToolTimeoutMillis(agentConfig, toolName, args);
  const toolTimeoutMs = awaitUiReadResult
    ? Math.min(configuredToolTimeoutMs ?? 25_000, 25_000)
    : configuredToolTimeoutMs;
  const toolTimeoutSeconds =
    toolTimeoutMs === null ? null : Math.max(1, Math.round(toolTimeoutMs / 1000));
  const timeoutLabel = toolTimeoutSeconds === null ? '∞' : `${toolTimeoutSeconds}s`;
  verboseLog(
    `🔧 [EmployeeManagementService] Starting tool execution: ${toolName} (timeout: ${timeoutLabel})`
  );

  state.toolExecutionIdForNonStreaming =
    pendingToolExecutionIdFromApproval ??
    effectiveRequestedToolExecutionId ??
    crypto.randomUUID();
  state.toolStartTimeMs = Date.now();
  const preExecMs = state.toolStartTimeMs - executeStart;
  const taskCaller = toolName === 'p1_task'
    ? `, routingSessionId=${JSON.stringify(requestSessionId ?? null)}, callerSessionId=${JSON.stringify(callerSessionId ?? null)}, targetEmployeeId=${JSON.stringify(employeeId)}, channel=${getAuthenticatedRemoteChannel(req)?.kind ?? (isAuthenticatedLocalSdkRequest(req) ? 'local-sdk' : 'unclassified')}`
    : '';
  // Log ALL tool timings to file for debugging (async to not block)
  const perfLog = `[${new Date().toISOString()}] ${toolPerformanceLabel(toolName, args)}: preExec=${preExecMs}ms${taskCaller}\n`;
  appendToolPerformanceLog(perfLog);
  const toolExecutionId = state.toolExecutionIdForNonStreaming;
  const toolStartIso = new Date(state.toolStartTimeMs).toISOString();
  const hideToolExecutionFromConversation = this.ports.shouldHideToolExecutionFromConversation(
    _meta,
    toolName,
    args,
    sessionPath
  );
  const persistToolExecution = persistToolExecutionRequested;
  state.persistToolExecutionForNonStreaming = persistToolExecution;
  const toolSource = _meta?.source === 'user' && !isAuthenticatedLocalSdkRequest(req) &&
    (getAuthenticatedRemoteChannel(req)?.kind === 'viewer' || Boolean(customerGuestConsoleReceipt(req)))
    ? 'user' : 'automation';
  const userHidden = toolSource === 'user' && req.body?.context?.userHidden === true;
  // A relayed viewer or Console guest can be identified by either request field.
  // Without an author, a user's own action (for example a cancel) shows as "User".
  const userAuthorEmail = toolSource === 'user' && !userHidden
    ? [(req as RemoteAccessRequest).remoteUser?.email, (req as any).userEmail]
      .find((value): value is string => typeof value === 'string' && /^[^\s@]+@[^\s@]+$/u.test(value.trim()))
      ?.trim()
    : undefined;
  const userAuthor = userAuthorEmail && userAuthorEmail.length <= 254 &&
    !(await import('../../middleware/remote-api-access-security-middleware')).isWorkerApiKeyIdentityEmail(userAuthorEmail)
    ? await resolveAuthenticatedMessageAuthor(this.ports.storageManager, userAuthorEmail)
    : null;
  let toolDisplayName = tool.displayName || toolName;
  let resolvedToolIdForMetadata = tool.id;
  let toolWebsite = normalizeOptionalString(tool.website);
  let toolAppIcon =
    normalizeOptionalString(tool.appIcon) ?? resolveWebsiteFaviconUrl(toolWebsite);
  const executeToolsParentExecutionId =
    typeof _meta.executeToolsParentExecutionId === 'string' &&
    _meta.executeToolsParentExecutionId.trim().length > 0
      ? _meta.executeToolsParentExecutionId.trim()
      : null;
  let toolActionLabel: string | null = null;
  let toolAppId: string | null = null;
  let toolDesktopAppleBundleId: string | null = null;
  const customToolIdForMetadata =
    toolName === 'p1_custom' && typeof args.x_aglit_tool_name === 'string'
      ? args.x_aglit_tool_name.trim()
      : '';
  if (customToolIdForMetadata) {
    resolvedToolIdForMetadata = customToolIdForMetadata;
    try {
      const customTool = await toolsProviderService.findTool(customToolIdForMetadata);
      const customDisplayName =
        normalizeOptionalString(customTool?.displayName) ??
        normalizeOptionalString(customTool?.name);
      if (customDisplayName) {
        toolDisplayName = customDisplayName;
      }
      toolWebsite = normalizeOptionalString(customTool?.website) ?? toolWebsite;
      toolAppIcon =
        normalizeOptionalString(customTool?.appIcon) ??
        toolAppIcon ??
        resolveWebsiteFaviconUrl(toolWebsite);
    } catch {
      // Fall back to gateway metadata if custom tool lookup fails.
    }
  }
  if (approvedParentCustomToolId) {
    resolvedToolIdForMetadata = approvedParentCustomToolId;
    try {
      const parentCustomTool = await toolsProviderService.findTool(approvedParentCustomToolId);
      const parentDisplayName =
        normalizeOptionalString(parentCustomTool?.displayName) ??
        normalizeOptionalString(parentCustomTool?.name);
      if (parentDisplayName) {
        toolDisplayName = parentDisplayName;
      }
      toolWebsite = normalizeOptionalString(parentCustomTool?.website) ?? toolWebsite;
      toolAppIcon =
        normalizeOptionalString(parentCustomTool?.appIcon) ??
        toolAppIcon ??
        resolveWebsiteFaviconUrl(toolWebsite);
    } catch {
      // Fall back to the child tool metadata if parent custom tool lookup fails.
    }
  }
  const toolPresentation = await this.ports.applySchemaActionPresentation({
    toolName,
    args,
    displayName: toolDisplayName,
    resolvedToolId: resolvedToolIdForMetadata,
    appIcon: toolAppIcon,
  });
  toolDisplayName = toolPresentation.displayName;
  resolvedToolIdForMetadata = toolPresentation.resolvedToolId;
  toolAppIcon = toolPresentation.appIcon;
  toolActionLabel = toolPresentation.actionLabel;
  toolAppId = toolPresentation.appId;
  toolDesktopAppleBundleId = toolPresentation.desktopAppleBundleId;
  const baseMetadata: Record<string, unknown> = {
    provider: 'mcp',
    employeeId,
    sessionId: requestSessionId ?? null,
    isExecuting: true,
    source: toolSource,
    ...(userAuthor ? { author: userAuthor } : {}),
    ...(userHidden ? { userHidden } : {}),
    displayName: toolDisplayName,
    resolvedToolId: resolvedToolIdForMetadata,
    ...(toolActionLabel ? { actionLabel: toolActionLabel } : {}),
    ...(toolAppId ? { appId: toolAppId } : {}),
    ...(toolDesktopAppleBundleId ? { desktopAppleBundleId: toolDesktopAppleBundleId } : {}),
    ...(toolAppIcon ? { appIcon: toolAppIcon } : {}),
    ...(toolWebsite ? { website: toolWebsite } : {}),
    ...(typeof normalizedToolRiskScore === 'number'
      ? { riskScore: normalizedToolRiskScore }
      : {}),
    ...(executeToolsParentExecutionId
      ? {
          executeToolsParentExecutionId,
          parentExecutionId: executeToolsParentExecutionId,
        }
      : {}),
    requiresApprovalConfigured: requiresApproval,
    requiresApproval: requiresRuntimeApproval,
    approvalStatus: approvalStatusForMetadata,
    ...(approvalBypassReason ? { approvalBypassReason } : {}),
  };
  const toolMetadataForLogs: Record<string, unknown> = {
    ...(toolSource === 'user' ? { source: toolSource } : {}),
    ...(userAuthor ? { author: userAuthor } : {}),
    ...(userHidden ? { userHidden } : {}),
    resolvedToolId: resolvedToolIdForMetadata,
    ...(toolActionLabel ? { actionLabel: toolActionLabel } : {}),
    ...(toolAppId ? { appId: toolAppId } : {}),
    ...(toolDesktopAppleBundleId ? { desktopAppleBundleId: toolDesktopAppleBundleId } : {}),
    ...(toolAppIcon ? { appIcon: toolAppIcon } : {}),
    ...(toolWebsite ? { website: toolWebsite } : {}),
    ...(typeof normalizedToolRiskScore === 'number'
      ? { riskScore: normalizedToolRiskScore }
      : {}),
    ...(executeToolsParentExecutionId
      ? {
          executeToolsParentExecutionId,
          parentExecutionId: executeToolsParentExecutionId,
        }
      : {}),
    // The stored record must show that the team setting, not a person, let this call run.
    ...(approvalBypassReason === 'team_autopilot'
      ? { approvalStatus: approvalStatusForMetadata, approvalBypassReason }
      : {}),
  };
  state.baseMetadataForNonStreaming = baseMetadata;

  // Get LLM provider and model from cached session config for analytics
  const llmProvider = cachedSessionConfig?.provider;
  const llmModel = cachedSessionConfig?.model;

  if (requestToolContext && typeof requestToolContext === 'object') {
    (requestToolContext as any).id = toolExecutionId;
  }

  const emitToolEvent = (
    eventType: 'tool_start' | 'tool_complete' | 'tool_error',
    data: Record<string, unknown>
  ) => {
    if (!persistToolExecution) {
      return;
    }
    // Skip SSE events for hidden tool executions (e.g., MCP internal calls)
    if (hideToolExecutionFromConversation) {
      return;
    }
    if (!requestSessionId) {
      return;
    }
    const emitted = emitEventToSession(requestSessionId, {
      type: eventType,
      provider: llmProvider,
      model: llmModel,
      data,
    }, employeeId);
    // Don't warn for 'hidden' sessions - this is expected behavior
    if (!emitted && requestSessionId !== 'hidden') {
      console.warn(
        `⚠️ [EmployeeManagementService] Failed to emit ${eventType} event to session:`,
        requestSessionId
      );
    }
  };
  state.emitToolEventFn = emitToolEvent;

  if (!pendingToolStartEmitted) {
    emitToolEvent('tool_start', {
      id: toolExecutionId,
      toolName,
      displayName: toolDisplayName,
      arguments: args,
      timestamp: toolStartIso,
      metadata: { ...baseMetadata },
    });
  }
  if (persistToolExecution) {
    await this.ports.annotateLiveStreamToolStart({
      employeeId,
      sessionId: requestSessionId,
      toolName,
      resolvedToolId: resolvedToolIdForMetadata,
      args,
      toolExecutionId,
      toolDisplayName,
      baseMetadata,
    });
  }

  // Publish one timeline transition for history and reconnect.
  if (sessionPath && persistToolExecution) {
    await this.ports.logToolExecutionStart(employeeId, toolName, args, sessionPath, {
      toolExecutionId,
      timestamp: toolStartIso,
      displayName: toolDisplayName,
      metadata: toolMetadataForLogs,
    });
  }

  // A person can close a task after pressing Stop. Keep the chat stopped and
  // use exactly the same authenticated decision as the task handler.
  const operatorCancel = toolName === 'p1_task' && args.action === 'cancel' &&
    args.__userInitiated === true && _meta.source === 'user' &&
    (isDesktopRendererRequest(req) || (!isAuthenticatedLocalSdkRequest(req) &&
      (Boolean(customerGuestConsoleReceipt(req)) ||
        (getAuthenticatedRemoteChannel(req)?.kind === 'viewer' && Boolean(userAuthor)))));
  const allowWhileStopped = isStoppedSessionResumeControl ||
    (operatorCancel && Boolean(requestSessionId) && args.complete_session_id === requestSessionId);
  // Reject before allocating a timer: a stopped request never enters the
  // execution cleanup below.
  if (!allowWhileStopped) {
    this.throwIfSessionStopped(
      requestSessionId,
      'Tool execution cancelled due to session stop'
    );
  }
  // A task audit can read hundreds of records in one chat. Keep every tool
  // event on its timeline without announcing each lookup as newly started work.
  const inventoryLookup = (toolName === 'p1_employee' || toolName === 'p1_task') &&
    operation === 'get' && args.action === 'get';
  if (!inventoryLookup && persistToolExecution && !hideToolExecutionFromConversation && requestSessionId &&
      requestSessionId !== 'hidden') {
    void this.ports.publishSessionStartedAttention({
      employeeId, sessionId: requestSessionId,
      eventId: `tool-start:${toolExecutionId}`, createdAt: toolStartIso,
    }).catch(error => {
      console.warn('[EmployeeToolExecution] Failed to publish tool activity attention:', error);
    });
  }
  const cancellationController = this.registerActiveToolExecution(
    requestSessionId,
    toolExecutionId
  ) ?? new AbortController();
  const onExecutionDisconnect = () => cancellationController.abort(
    new ToolExecutionCancelledError('The original tool request disconnected')
  );
  let authenticatedTodoEdit = false;
  req.once?.('aborted', onExecutionDisconnect);
  res.once?.('close', onExecutionDisconnect);
  if (req.aborted || res.destroyed) onExecutionDisconnect();
  const executeToolPromise = executeToolCall(cancellationController.signal, async abortSignal => {
    if (!allowWhileStopped) {
      this.throwIfSessionStopped(
        requestSessionId,
        'Tool execution cancelled due to session stop'
      );
    }

    // Use cached session config (already read at start of this request)
    const sessionConfig = cachedSessionConfig;
    const resolvedProviderSettings =
      sessionConfig?.providerSettings && typeof sessionConfig.providerSettings === 'object'
        ? (sessionConfig.providerSettings as any)
        : undefined;
    const resolvedChatProvider =
      (typeof resolvedProviderSettings?.chatProvider === 'string' &&
        resolvedProviderSettings.chatProvider) ||
      (typeof _meta?.chatProvider === 'string' ? (_meta.chatProvider as string) : undefined);
    const resolvedChatModel =
      (typeof resolvedProviderSettings?.chatModel === 'string' &&
        resolvedProviderSettings.chatModel) ||
      (typeof _meta?.chatModel === 'string' ? (_meta.chatModel as string) : undefined);
    const remoteUserAccessToken =
      typeof (req as any).remoteUserAccessToken === 'string'
        ? ((req as any).remoteUserAccessToken as string)
        : undefined;
    const requestScopedUserToken =
      typeof req.headers['x-aglit-user-token'] === 'string' &&
      req.headers['x-aglit-user-token'].trim().length > 0
        ? req.headers['x-aglit-user-token'].trim()
        : typeof remoteUserAccessToken === 'string' && remoteUserAccessToken.trim().length > 0
          ? remoteUserAccessToken.trim()
          : undefined;
    const authenticatedSenderEmail =
      typeof (req as any).remoteUser?.email === 'string'
        ? (req as any).remoteUser.email.trim()
        : typeof (req as any).userEmail === 'string'
          ? (req as any).userEmail.trim()
          : '';
    const authenticatedTodoActor = toolName === 'p1_todo' && args.__userInitiated === true &&
        _meta.source === 'user' && !isAuthenticatedLocalSdkRequest(req) &&
        (getAuthenticatedRemoteChannel(req)?.kind === 'viewer' || Boolean(customerGuestConsoleReceipt(req))) &&
        /^[^\s@]+@[^\s@]+$/u.test(authenticatedSenderEmail) && authenticatedSenderEmail.length <= 254 &&
        !(await import('../../middleware/remote-api-access-security-middleware')).isWorkerApiKeyIdentityEmail(authenticatedSenderEmail);
    authenticatedTodoEdit = authenticatedTodoActor &&
      (args.action === 'add' ||
        (args.action === 'mark_done' && typeof args.cancelledType === 'string'));
    const executionContext = {
      [explicitDashboardRefresh]: toolName === 'p1_system' && args.action === 'refresh_project_dashboard' &&
        args.__userInitiated === true && _meta.source === 'user' &&
        (isDesktopRendererRequest(req) || (!isAuthenticatedLocalSdkRequest(req) &&
          (getAuthenticatedRemoteChannel(req)?.kind === 'viewer' || Boolean(customerGuestConsoleReceipt(req))))),
      [explicitTaskCompletion]: toolName === 'p1_task' && args.action === 'update' &&
        args.__userInitiated === true && _meta.source === 'user' &&
        (isDesktopRendererRequest(req) ||
          (!isAuthenticatedLocalSdkRequest(req) &&
            (getAuthenticatedRemoteChannel(req)?.kind === 'viewer' || Boolean(customerGuestConsoleReceipt(req))))),
      [explicitTaskCancel]: operatorCancel,
      // Approve-all skips Touch ID only for the app window's renderer, whose UI already
      // asked the person. Agents, the local SDK and remote callers always get the prompt.
      [userPresenceVerifiedApproval]: toolName === 'p1_approvals' && args.action === 'approve_all' &&
        args.skipTouchId === true && args.__userInitiated === true && _meta.source === 'user' &&
        isDesktopRendererRequest(req) && !isAuthenticatedLocalSdkRequest(req),
      [explicitTaskReassignment]: toolName === 'p1_employee' && args.action === 'reassign_task' &&
        args.__userInitiated === true && _meta.source === 'user' &&
        (isDesktopRendererRequest(req) || (!isAuthenticatedLocalSdkRequest(req) &&
          (Boolean(customerGuestConsoleReceipt(req)) ||
            (getAuthenticatedRemoteChannel(req)?.kind === 'viewer' && Boolean(userAuthor))))),
      [manualTodoActor]: authenticatedTodoActor && args.action === 'mark_done' &&
        args.manualCompletion === true ? authenticatedSenderEmail : undefined,
      // Only the native approval resolution above may authorize credential consumption.
      approvedExecution: approvalStatusForMetadata === 'approved',
      employeeTaskDelegation: undefined,
      id: toolExecutionId ?? crypto.randomUUID(),
      persistExecution: persistToolExecutionRequested,
      employeeId,
      toolContext: requestToolContext,
      sessionId: requestSessionId,
      taskId: cachedSessionConfig?.taskId,
      userId:
        typeof (req as any).remoteUser?.id === 'string'
          ? (req as any).remoteUser.id
          : undefined,
      isRemoteSession: Boolean((req as any).remoteSession),
      publicApiAccessToken: requestScopedUserToken,
      provider: resolvedChatProvider,
      model: resolvedChatModel,
      timeoutMs: toolTimeoutMs ?? undefined,
      abortSignal,
      displayName: toolDisplayName,
      ...(toolAppIcon ? { appIcon: toolAppIcon } : {}),
      toolId: resolvedToolIdForMetadata,
      metadata: {
        ..._meta,
        // Sender attribution is trusted request-boundary data. Always overwrite any
        // client-supplied metadata so callers cannot impersonate another participant.
        nativeConsoleAuthority: customerGuestConsoleReceipt(req),
        enrolledEmployeeTaskCreate: delegatedCreate,
        enrolledEmployeeTaskAudience: delegatedCreate
          ? parseTaskCreationAudience(_meta.privateEmployeeTaskAudience) : undefined,
        enrolledEmployeeTaskProject: delegatedProject,
        // Set only after the receiver verified the signed teammate computer; always
        // overwrites any caller-supplied metadata of the same name.
        enrolledEmployeeTaskApproval: delegatedApproval,
        localSdkOperator: isAuthenticatedLocalSdkRequest(req),
        remoteAuth: authenticatedSenderEmail
          ? { userEmail: authenticatedSenderEmail }
          : undefined,
        // Presentation only: a verified browser caller may name a lifecycle event.
        // Keep the stronger native userInitiated approval/admission policy unchanged.
        taskLifecycleUserEmail:
          args.__userInitiated === true && _meta.source === 'user' &&
          Boolean((req as any).remoteSession) && !isAuthenticatedLocalSdkRequest(req)
            ? authenticatedSenderEmail || undefined : undefined,
        userInitiated,
      },
      source: typeof _meta?.source === 'string' ? _meta.source : undefined,
    };
    if (toolName === 'p1_chat' || toolName === 'p1_task') {
      appendAglitProxyDebugLog('agent_management_execute_tool', {
        toolName,
        employeeId,
        requestSessionId,
        resolvedChatProvider,
        hasUserToken: Boolean(requestScopedUserToken),
        hasPublicApiAccessToken:
          typeof executionContext.publicApiAccessToken === 'string' &&
          executionContext.publicApiAccessToken.length > 0,
      });
    }
    // Strip internal flags from args before passing to the tool
    const cleanedArgs = { ...args };
    delete cleanedArgs.__userInitiated;
    delete cleanedArgs.__customToolInvokeReadOnly;
    delete cleanedArgs.x_aglit_ai_set_chat_title;
    delete cleanedArgs.x_aglit_ai_tool_approval_image;
    let continuationAuthor: TaskContinuationAuthor | undefined;
    if (toolName === 'p1_task' && args.action === 'continue' && !requestSessionId) {
      const storage = this.ports.storageManager;
      const sourceDeviceId = await enrolledEmployeeTaskSourceDeviceId(req as RemoteAccessRequest, storage)
        .catch(() => null);
      if (sourceDeviceId) {
        const sourceEmployeeId = _meta[PRIVATE_TASK_CONTINUATION_EMPLOYEE_META];
        let sourceName: string | undefined;
        if (isEmployeeDelegationId(sourceEmployeeId) && args.send_follow_up !== false) {
          const deadline = AbortSignal.timeout(2_500);
          const signal = abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
          const { privateEmployeeRoster } = await import('../devices/private-employee-tools');
          const roster = await privateEmployeeRoster(
            storage, { ...executionContext, abortSignal: signal }, undefined, sourceDeviceId,
          ).catch(() => undefined);
          const matches = roster?.employees.filter(employee =>
            employee.deviceId === sourceDeviceId && employee.employeeId === sourceEmployeeId
          );
          if (matches?.length === 1) sourceName = matches[0].name.trim() || undefined;
        }
        continuationAuthor = {
          kind: 'agent',
          id: sourceName && typeof sourceEmployeeId === 'string' ? sourceEmployeeId : `device:${sourceDeviceId}`,
          displayName: sourceName ?? 'A teammate',
        };
      }
    }
    if (abortSignal?.aborted) throw abortSignal.reason ?? new ToolExecutionCancelledError('Tool execution cancelled');
    const executionPromise = toolsProviderService.executeTool(
      toolName, // Use toolName which is the full tool ID
      cleanedArgs,
      withTaskContinuationAuthor(executionContext, continuationAuthor)
    );
    const executionResult = await executionPromise;
    const execMs = Date.now() - state.toolStartTimeMs;
    // Log tool execution time to file (async to not block)
    appendToolPerformanceLog(
      `[${new Date().toISOString()}] ${toolPerformanceLabel(toolName, args)}: exec=${execMs}ms, total=${Date.now() - executeStart}ms${taskCaller}\n`
    );
    return executionResult;
  }, {
    timeoutMs: toolTimeoutMs,
    timeoutError: new ToolExecutionCancelledError(`Tool execution timed out after ${timeoutLabel}`),
  }).finally(() => {
    req.removeListener?.('aborted', onExecutionDisconnect);
    res.removeListener?.('close', onExecutionDisconnect);
    this.unregisterActiveToolExecution(requestSessionId, toolExecutionId);
  });

  const result = await executeToolPromise;
  verboseLog(`✅ [EmployeeManagementService] Tool execution completed: ${toolName}`);

  // Apply chat title if requested via x_aglit_ai_set_chat_title
  if (requestedChatTitle && sessionPath && requestSessionId) {
    void updateSessionTitle(sessionPath, requestedChatTitle).then(appliedTitle => {
      if (appliedTitle) {
        setSessionTitle(requestSessionId!, appliedTitle);
        void container
          .resolve(TaskService)
          .syncChatSessionTaskMetadata(requestSessionId!, { title: appliedTitle })
          .catch(error => {
            console.warn('[EmployeeManagementService] Failed to sync chat task title:', error);
          });
        emitEventToSession(requestSessionId!, {
          type: 'session_title_updated',
          title: appliedTitle,
          timestamp: new Date().toISOString(),
        }, employeeId);
      }
    });
  }

  // The direct caller receives the result as returned. The chat timeline and
  // viewer events get a copy without secret fields, so a saved secret cannot be
  // read back from history or seen by anyone watching the chat.
  const recordedResult = withoutSecretFields(result);
  // Extract displayName from result._meta if available (e.g., p1_custom returns the actual tool name)
  const resultMeta = result && typeof result === 'object' && (result as any)._meta;
  const resolvedDisplayName =
    resultMeta && typeof resultMeta.displayName === 'string' && resultMeta.displayName.trim()
      ? resultMeta.displayName.trim()
      : toolDisplayName;

  const toolDurationMs = Date.now() - state.toolStartTimeMs;
  emitToolEvent('tool_complete', {
    id: toolExecutionId,
    toolName,
    displayName: resolvedDisplayName,
    arguments: args,
    result: recordedResult,
    isError: result?.isError === true,
    timestamp: new Date().toISOString(),
    metadata: {
      ...baseMetadata,
      displayName: resolvedDisplayName,
      isExecuting: false,
      durationMs: toolDurationMs,
    },
  });

  if (persistToolExecution) {
    verboseLog(`🔄 [EmployeeManagementService] Syncing remote snapshots for: ${toolName}`);
    const snapshotSyncStart = Date.now();
    void this.ports.syncRemoteSnapshotsAfterTool(employeeId, requestSessionId, toolName, recordedResult)
      .then(() => {
        const syncMs = Date.now() - snapshotSyncStart;
        if (syncMs > 250) {
          console.log(
            `[ToolLatency] remote_snapshot_sync session=${requestSessionId ?? 'unknown'} tool=${toolName} durationMs=${syncMs}`
          );
        }
        verboseLog(`✅ [EmployeeManagementService] Remote snapshots synced for: ${toolName}`);
      })
      .catch(() => {
        // syncRemoteSnapshotsAfterTool already logs failures
      });
  }

  // Result should already be in MCP format
  const mcpResult: CallToolResult = result;

  verboseLog(`🔍 [EmployeeManagementService] Tool execution logging:`, {
    toolName,
    hasMeta: !!_meta,
    requestSessionId,
    sessionPath,
    willLog: !!sessionPath && persistToolExecution,
  });
  if (sessionPath && persistToolExecution) {
    const logStart = Date.now();
    const toolLogPromise = this.ports.logToolExecution(
      employeeId,
      toolName,
      args,
      recordedResult as CallToolResult,
      sessionPath,
      {
        toolExecutionId,
        displayName: toolDisplayName,
        metadata: toolMetadataForLogs,
      }
    )
      .then(() => {
        const logMs = Date.now() - logStart;
        if (logMs > 250) {
          console.log(
            `[ToolLatency] tool_log session=${requestSessionId ?? 'unknown'} tool=${toolName} durationMs=${logMs}`
          );
        }
      })
      .catch(error => {
        console.warn('⚠️ [EmployeeManagementService] Failed to log tool execution:', error);
      });
    if (pendingToolExecutionIdFromApproval) {
      // Recovery must reconstruct the completed call, never its old approval record.
      await toolLogPromise;
    }
  } else if (persistToolExecution) {
    console.warn(
      '⚠️ [EmployeeManagementService] Missing session path for tool logging (non-streaming).',
      {
        employeeId,
        toolName,
        sessionId: requestSessionId,
      }
    );
  }

  // updatedContext handling removed - no longer needed in _meta response

  const resultWithExecutionId = this.addToolExecutionIdToResult(
    mcpResult,
    toolExecutionId,
    toolDisplayName
  );
  const resultWithReason = this.ensureToolReasonInResult(
    resultWithExecutionId,
    normalizedToolReason
  );
  const resultWithAutopilot = this.addAutopilotToResult(resultWithReason, sessionAutoApprove);
  const response: JSONRPCResponse = {
    jsonrpc: '2.0',
    id: req.body.id || null,
    result: resultWithAutopilot,
  };

  if (authenticatedTodoEdit && requestSessionId && !result?.isError && resultMeta) {
    const followUp = readTodoEditFollowUp(args.action, resultMeta.result);
    if (followUp) {
      const sessionId = requestSessionId;
      await import('../chat/follow-up-dispatch-runtime')
        .then(({ queueTodoEditFollowUp }) => queueTodoEditFollowUp({
          employeeId,
          sessionId,
          sessionPath: resolveSessionPath(this.ports.storageManager, { employeeId, sessionId }),
          message: followUp.message,
          messageId: `todo-edit:${toolExecutionId ?? followUp.key}`,
        }))
        .catch(error => console.warn('[TodoEditFollowUp] Failed to queue todo edit hint', error));
    }
  }
  // An approval can outlast the turn that requested it: the agent may end its turn while the
  // person decides, and the result then reaches an exec cell nobody reads. When no provider
  // turn owns the chat, deliver the result as a follow-up so the agent resumes with it.
  if (pendingToolExecutionIdFromApproval && requestSessionId &&
      !hasProviderInvocationOwnerForSession(requestSessionId)) {
    const sessionId = requestSessionId;
    const resultText = (Array.isArray(result?.content) ? result.content : [])
      .map((item: { type?: string; text?: unknown }) => item?.type === 'text' && typeof item.text === 'string' ? item.text : '')
      .filter(Boolean).join('\n').trim();
    const shown = resultText.length > 4000 ? `${resultText.slice(0, 4000)}\n[truncated]` : resultText;
    const label = normalizedToolReason ? `${toolDisplayName} call "${normalizedToolReason}"` : `${toolDisplayName} call`;
    const message = `Hint: Your approved ${label} finished after your turn ended` +
      `${result?.isError === true ? ' with an error' : ''}. Its result:\n${shown || '(no text output)'}\n` +
      'Do not repeat the call. Continue with the next open todo.';
    await import('../chat/follow-up-dispatch-runtime')
      .then(({ queueTodoEditFollowUp }) => queueTodoEditFollowUp({
        employeeId,
        sessionId,
        sessionPath: resolveSessionPath(this.ports.storageManager, { employeeId, sessionId }),
        message,
        messageId: `approved-tool-result:${toolExecutionId}`,
        sourceDetail: 'approved_tool_result',
      }))
      .catch(error => console.warn('[ApprovedToolResultFollowUp] Failed to queue the approved result', error));
  }
  res.json(response);
}

export async function respondToEmployeeToolExecutionError(
  this: ToolExecutionErrorContext,
  {
    req,
    res,
    employeeId,
    toolName,
    args,
    requestSessionId,
    sessionPath,
    error,
    tool,
    state,
  }: {
    req: Request;
    res: Response;
    employeeId: string;
    toolName: string;
    args: Record<string, any>;
    requestSessionId: string | undefined;
    sessionPath: string | undefined;
    error: unknown;
    tool: ProviderTool | null | undefined;
    state: NonStreamingToolExecutionState;
  },
) {
  console.error('Execute tool error:', error);

  // Check if this is a SCOPE_REQUIRED error and preserve the OAuth details
  if (
    error instanceof Error &&
    error.message === 'SCOPE_REQUIRED' &&
    (error as any).scopeError
  ) {
    const scopeError = (error as any).scopeError;
    const errorResponse = {
      jsonrpc: '2.0',
      id: req.body.id || null,
      error: {
        code: -32004,
        message: 'Authentication required',
        data: {
          requiredScope: scopeError.requiredScope,
          providerId: scopeError.providerId,
          authUrl: scopeError.authUrl,
        },
      },
    };
    res.status(200).json(errorResponse);
    return;
  }

  const errorMessage = error instanceof Error ? error.message : 'Failed to execute tool';
  const toolDisplayNameForError =
    normalizeOptionalString(
      state.baseMetadataForNonStreaming
        ? (state.baseMetadataForNonStreaming.displayName as string | null | undefined)
        : null
    ) ??
    normalizeOptionalString(tool?.displayName) ??
    toolName;
  const toolMetadataForErrorLog =
    state.baseMetadataForNonStreaming && typeof state.baseMetadataForNonStreaming === 'object'
      ? ({ ...state.baseMetadataForNonStreaming } as Record<string, unknown>)
      : undefined;

  const toolExecutionId = state.toolExecutionIdForNonStreaming;
  if (
    state.persistToolExecutionForNonStreaming &&
    requestSessionId &&
    toolExecutionId &&
    state.emitToolEventFn
  ) {
    const errorMetadata: Record<string, unknown> = {
      provider: 'mcp',
      employeeId,
      sessionId: requestSessionId,
      toolExecutionId,
      isExecuting: false,
    };
    const resolvedErrorDisplayName =
      normalizeOptionalString(
        state.baseMetadataForNonStreaming
          ? (state.baseMetadataForNonStreaming.displayName as string | null | undefined)
          : null
      ) ??
      tool?.displayName ??
      toolName;

    const errorPayload = {
      id: toolExecutionId,
      toolName,
      displayName: resolvedErrorDisplayName,
      arguments: args,
      result: null,
      isError: true,
      timestamp: new Date().toISOString(),
      metadata: {
        ...errorMetadata,
        durationMs: state.toolStartTimeMs > 0 ? Date.now() - state.toolStartTimeMs : undefined,
        ...(state.baseMetadataForNonStreaming ?? {}),
        isExecuting: false,
      },
    };

    state.emitToolEventFn('tool_complete', errorPayload);
    state.emitToolEventFn('tool_error', {
      ...errorPayload,
      error: errorMessage,
    });
  }

  if (state.persistToolExecutionForNonStreaming && sessionPath && state.toolExecutionIdForNonStreaming) {
    const errorResult = {
      isError: true,
      content: [
        {
          type: 'text',
          text: errorMessage,
        },
      ],
    };
    await this.ports.logToolExecution(employeeId, toolName, args, errorResult, sessionPath, {
      toolExecutionId: state.toolExecutionIdForNonStreaming,
      message: errorMessage,
      displayName:
        normalizeOptionalString(
          state.baseMetadataForNonStreaming
            ? (state.baseMetadataForNonStreaming.displayName as string | null | undefined)
            : null
        ) ?? toolDisplayNameForError,
      ...(toolMetadataForErrorLog ? { metadata: toolMetadataForErrorLog } : {}),
    })
      .catch(logError => {
        console.warn(
          '⚠️ [EmployeeManagementService] Failed to log errored tool execution:',
          logError
        );
      });
  }

  const errorResponse = {
    jsonrpc: '2.0',
    id: req.body.id || null,
    error: {
      code: -32000,
      message: errorMessage,
    },
  };
  res.status(500).json(errorResponse);
}
