import { isDesktopAppQuitting } from '../../utils/desktop-app-quitting';
import { createToolApprovalRequestLifetime } from './tool-approval-request-lifetime';
import * as crypto from 'crypto';
import { Request, Response } from 'express';
import { container } from 'tsyringe';
import type { AglitToolRequestMeta, ToolExecutionRecord } from '@aglit-ai/types';
import { isApprovalAssetInScope, readApprovalResource } from '@aglit-ai/types';
import { AgentConfig, AgentToolContext, JSONRPCResponse, createToolPresentation } from '@aglit-ai/types';
import { emitEventToSession, setSessionPendingApproval } from '../chat/chat-orchestrator-service';
import { ProviderTool } from '../tool/tool-provider-types';
import { TaskService } from '../task/task-service';
import { PendingApprovalEntry } from '../../runtime/desktop-approvals';
import { hasCanonicalApprovalPreview, resolveSessionScopedApprovalImage } from './approval-image-policy';
import { captureApprovalNotificationWithDeadline, createApprovalNotificationPreview } from './approval-notification-preview';
import { buildApprovalRejectionFollowUpResult } from './tool-rejection-followup';
import { verboseLog, customToolPreviewDebugLog, normalizeOptionalString, resolveWebsiteFaviconUrl, splitToolPreviewPayloadMeta, normalizeApprovalPrompt, buildApprovalRequest } from './employee-tool-support';
import type { EmployeeToolExecution } from './employee-tool-execution';

export type ToolExecutionApprovalContext = {
  ports: EmployeeToolExecution['ports'];
};

export async function requestToolExecutionApproval(
  this: ToolExecutionApprovalContext,
  {
    req,
    res,
    employeeId,
    toolName,
    args,
    requestSessionId,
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
    requestedApprovalResource,
    credentialConsumption,
    pendingToolStartEmitted: initialPendingToolStartEmitted,
    approvalStatusForMetadata: initialApprovalStatusForMetadata,
    pendingToolExecutionIdFromApproval: initialPendingToolExecutionIdFromApproval,
  }: {
    req: Request;
    res: Response;
    employeeId: string;
    toolName: string;
    args: Record<string, any>;
    requestSessionId: string | undefined;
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
    requestedApprovalResource: ReturnType<typeof readApprovalResource>;
    credentialConsumption: boolean;
    pendingToolStartEmitted: boolean;
    approvalStatusForMetadata: 'pending' | 'approved' | 'rejected' | 'not_required';
    pendingToolExecutionIdFromApproval: string | null;
  },
) {
  let pendingToolStartEmitted: boolean = initialPendingToolStartEmitted;
  let approvalStatusForMetadata: 'pending' | 'approved' | 'rejected' | 'not_required' = initialApprovalStatusForMetadata;
  let pendingToolExecutionIdFromApproval: string | null = initialPendingToolExecutionIdFromApproval;
  const customToolId =
    toolName === 'p1_custom' && typeof args.x_aglit_tool_name === 'string'
      ? args.x_aglit_tool_name.trim()
      : '';
  let resolvedToolId =
    customToolId || (typeof tool.name === 'string' && tool.name ? tool.name : toolName);
  let toolDisplayName = tool.displayName || toolName;
  let pendingToolAppIcon =
    normalizeOptionalString(tool.appIcon) ??
    resolveWebsiteFaviconUrl(normalizeOptionalString(tool.website));
  let pendingToolWebsite = normalizeOptionalString(tool.website);
  if (customToolId) {
    try {
      const toolsProvider = this.ports.requireToolsProviderService();
      const customTool = await toolsProvider.getTool(customToolId);
      const resolvedCustomName =
        customTool?.displayName?.trim() || customTool?.name?.trim() || customToolId;
      toolDisplayName = resolvedCustomName || toolDisplayName;
      pendingToolWebsite =
        normalizeOptionalString(customTool?.website) ?? pendingToolWebsite ?? null;
      pendingToolAppIcon =
        normalizeOptionalString(customTool?.appIcon) ??
        pendingToolAppIcon ??
        resolveWebsiteFaviconUrl(pendingToolWebsite);
    } catch {
      // Fall back to the gateway display name if resolution fails.
    }
  }
  const toolPresentation = await this.ports.applySchemaActionPresentation({
    toolName,
    args,
    displayName: toolDisplayName,
    resolvedToolId,
    appIcon: pendingToolAppIcon,
  });
  toolDisplayName = toolPresentation.displayName;
  resolvedToolId = toolPresentation.resolvedToolId;
  pendingToolAppIcon = toolPresentation.appIcon;
  const pendingToolActionLabel = toolPresentation.actionLabel;
  const pendingToolAppId =
    toolPresentation.appId ?? toolPresentation.desktopAppleBundleId ?? null;
  const providedApprovalRequest =
    typeof args.x_aglit_ai_approval_request === 'string'
      ? args.x_aglit_ai_approval_request.trim() || null
      : null;
  const autoGeneratedApprovalRequest = this.ports.isExecuteToolsWrapperAction({
    toolName,
    resolvedToolId,
    args,
  })
    ? 'Can I run this batch of tools?'
    : 'Can I run this action?';
  const approvalRequest =
    buildApprovalRequest({
      provided: providedApprovalRequest,
      displayName: toolDisplayName,
      toolReason: normalizedToolReason,
    }) || normalizeApprovalPrompt(autoGeneratedApprovalRequest);
  const approvalPromptFromModel = Boolean(providedApprovalRequest);
  const approvalPromptAutoGenerated = !approvalPromptFromModel;
  args.x_aglit_ai_approval_request = approvalRequest;
  const streamIdentityHints = await this.ports.resolvePendingApprovalStreamIdentity({
    employeeId,
    sessionId: requestSessionId,
    toolName,
    resolvedToolId,
    args,
  });
  const hasCanonicalVisualContext = hasCanonicalApprovalPreview({
    resolvedToolId,
    action: args.action,
    streamId: streamIdentityHints.streamId,
    windowId: streamIdentityHints.windowId,
    tabId: streamIdentityHints.tabId,
  });
  const approvalImage =
    args.sensitive_text === true
      ? null
      : await resolveSessionScopedApprovalImage({
          imageAssetUri: args.x_aglit_ai_tool_approval_image,
          employeeId,
          sessionId: requestSessionId,
          sessionPath,
        });
  const providedApprovalImage = normalizeOptionalString(args.x_aglit_ai_tool_approval_image);
  if (
    !approvalImage &&
    args.sensitive_text !== true &&
    (providedApprovalImage || !hasCanonicalVisualContext)
  ) {
    console.warn(
      providedApprovalImage
        ? '⚠️ [EmployeeManagementService] Ignoring invalid optional approval image'
        : '⚠️ [EmployeeManagementService] Approval image recommended but omitted',
      {
        toolName,
        resolvedToolId,
        employeeId,
        sessionId: requestSessionId,
        approvalImageRecommendation: 'optional_user_context',
        hasCanonicalVisualContext,
      }
    );
  }
  if (approvalImage) {
    args.x_aglit_ai_tool_approval_image = approvalImage;
  } else {
    delete args.x_aglit_ai_tool_approval_image;
  }
  verboseLog('🔐 [EmployeeManagementService] Tool approval prompt prepared', {
    toolName,
    resolvedToolId,
    employeeId,
    sessionId: requestSessionId,
    approvalPromptFromModel,
    approvalPromptAutoGenerated,
  });

  // Compute preview metadata (e.g., diff for file updates) before approval
  let argsWithPreview = args;
  let pendingToolPreviewPayload: Record<string, unknown> | null = null;
  const hasExplicitApprovalImage = Boolean(
    normalizeOptionalString(args.x_aglit_ai_tool_approval_image)
  );
  if (!hasExplicitApprovalImage) {
    try {
      const toolsProvider = this.ports.requireToolsProviderService();
      const previewMeta = await toolsProvider.getToolPreview(
        resolvedToolId,
        args,
        requestSessionId
      );
      if (previewMeta) {
        customToolPreviewDebugLog('approval pending preview hit', {
          toolName,
          resolvedToolId,
          previewKeys: Object.keys(previewMeta),
        });
        const { previewPayload, argsPatch } = splitToolPreviewPayloadMeta(previewMeta);
        if (previewPayload) {
          pendingToolPreviewPayload = previewPayload;
        }
        if (argsPatch) {
          argsWithPreview = { ...args, ...argsPatch };
        }
      }
      if (!previewMeta) {
        customToolPreviewDebugLog('approval pending preview miss', {
          toolName,
          resolvedToolId,
        });
      }
    } catch {
      // Preview computation is best-effort, ignore failures
      customToolPreviewDebugLog('approval pending preview error', {
        toolName,
        resolvedToolId,
      });
    }
  }
  argsWithPreview = await this.ports.enrichPendingApprovalPreviewArgs({
    employeeId,
    sessionId: requestSessionId,
    resolvedToolId,
    args,
    previewArgs: argsWithPreview,
  });
  pendingToolPreviewPayload = await this.ports.enrichPendingApprovalPreviewPayload({
    employeeId,
    sessionId: requestSessionId,
    resolvedToolId,
    args,
    previewPayload: pendingToolPreviewPayload,
  });
  const isSensitiveApproval = args.sensitive_text === true;
  const approvalResource = !isSensitiveApproval && requestSessionId && requestedApprovalResource &&
    (!requestedApprovalResource.uri.startsWith('/session-assets/') ||
      isApprovalAssetInScope(requestedApprovalResource.uri, employeeId, requestSessionId))
    ? requestedApprovalResource : undefined;
  const pendingEntry: PendingApprovalEntry = {
    // Persist ownership with the initial pending record, before notification can expose it.
    executionOwnerPid: process.pid,
    id: effectiveRequestedToolExecutionId ?? crypto.randomUUID(),
    employeeId,
    toolName,
    presentation: createToolPresentation({
      toolName,
      resolvedToolId,
      displayName: toolDisplayName,
      actionLabel: pendingToolActionLabel,
      appIcon: pendingToolAppIcon,
      appId: pendingToolAppId,
    }),
    arguments: argsWithPreview,
    sessionId: requestSessionId,
    sessionPath,
    requestedAt: new Date().toISOString(),
    status: 'pending',
    message: normalizedToolReason ?? undefined,
    approvalRequest,
    ...(approvalResource ? { approvalResource } : {}),
    ...(!isSensitiveApproval && normalizeOptionalString(args.x_aglit_ai_tool_approval_image)
      ? { approvalImage: normalizeOptionalString(args.x_aglit_ai_tool_approval_image)! }
      : {}),
    ...(typeof normalizedToolRiskScore === 'number'
      ? { riskScore: normalizedToolRiskScore }
      : {}),
    ...(pendingToolAppId ? { appId: pendingToolAppId } : {}),
    ...(pendingToolPreviewPayload ? { previewPayload: pendingToolPreviewPayload } : {}),
    isRemoteSession: Boolean((req as any).remoteSession),
    ...streamIdentityHints,
  };

  const notificationToolArgs = isSensitiveApproval
    ? 'Sensitive request details redacted'
    : this.ports.formatApprovalNotificationToolArgs(resolvedToolId, argsWithPreview);
  const captureNotificationApprovalImage = async (): Promise<string | null> => {
    if (!requestSessionId || !sessionPath) return null;
    let notificationPreviewSourceImage = isSensitiveApproval
      ? undefined
      : normalizeOptionalString(args.x_aglit_ai_tool_approval_image);
    if (
      !isSensitiveApproval &&
      !notificationPreviewSourceImage &&
      hasCanonicalVisualContext
    ) {
      try {
        // A live frame adds context, but must not consume the time reserved
        // for rendering the actual tool preview image.
        const latestFrame = await captureApprovalNotificationWithDeadline(
          async () =>
            (await this.ports.getLiveStreamController()?.getLatestVisualFrameForIdentity({
              employeeId,
              sessionId: requestSessionId!,
              streamId: streamIdentityHints.streamId,
              appId: streamIdentityHints.appId,
              windowId: streamIdentityHints.windowId,
              tabId: streamIdentityHints.tabId,
              tabName: streamIdentityHints.tabName,
              windowName: streamIdentityHints.windowName,
            })) ?? null,
          750
        );
        notificationPreviewSourceImage = await resolveSessionScopedApprovalImage({
          imageAssetUri: latestFrame?.frame?.path,
          employeeId,
          sessionId: requestSessionId,
          sessionPath,
        });
      } catch (error) {
        verboseLog(
          '⚠️ [EmployeeManagementService] Could not resolve approval notification frame:',
          error
        );
      }
    }
    return createApprovalNotificationPreview({
      employeeId,
      sessionId: requestSessionId,
      sessionPath,
      toolExecutionId: pendingEntry.id,
      approvalRequest,
      execution: {
        id: pendingEntry.id,
        result: null,
        isError: false,
        timestamp: new Date(),
        filePath: '',
        presentation: createToolPresentation({
          toolName: resolvedToolId,
          displayName: toolDisplayName,
          actionLabel: pendingToolActionLabel,
        }),
        toolName: resolvedToolId,
        arguments: argsWithPreview,
        metadata: {
          ...pendingToolPreviewPayload,
          displayName: toolDisplayName,
          actionLabel: pendingToolActionLabel,
          toolReason: normalizedToolReason,
        },
      } as ToolExecutionRecord,
      sourceImageAssetUri: notificationPreviewSourceImage,
      sensitiveText: isSensitiveApproval,
    });
  };

  // A pending card must have its original durable execution before registration.
  // Propagate persistence failures instead of publishing an unresolvable approval.
  if (!sessionPath) {
    throw new Error('Cannot request tool approval without a durable session path.');
  }
  await this.ports.logPendingApproval(
    employeeId,
    toolName,
    argsWithPreview,
    pendingEntry,
    sessionPath
  );

  this.ports.toolApprovalService.registerPendingApproval(pendingEntry);
  // Install the execution-owner waiter before publishing the approval card or awaiting
  // preview/notification work. A fast approval can otherwise consume the entry during
  // those awaits; the original MCP request then observes a missing entry as "aborted"
  // even though the approved tool already executed in the approval handler.
  const approvalRequestLifetime = createToolApprovalRequestLifetime(req, res, () => {
    // Cancel only this original request. A disconnected caller must never
    // leave an executable approval behind after Codex has received an error.
    const pending = this.ports.toolApprovalService.getPendingApproval(pendingEntry.id);
    if (!pending || pending.status !== 'pending' || pending.employeeId !== employeeId ||
        pending.sessionId !== requestSessionId || pending.requestedAt !== pendingEntry.requestedAt) return;
    // Desktop retirement closes this waiter. Keep the original pending card for
    // startup recovery and its existing explicit post-restart decision path.
    if (isDesktopAppQuitting()) return;
    void this.ports.rejectPendingTool(employeeId, pendingEntry.id,
      'The original tool request disconnected before approval.',
      { hideReasonFromConversation: true }
    ).catch(() => {
      console.warn('[EmployeeManagementService] Failed to settle disconnected approval');
    });
  });
  const approvalResolutionPromise = this.ports.toolApprovalService.waitForApprovalResolution(
    pendingEntry.id,
    {
      // No timeout - the original caller waits until the user decides or disconnects.
      abortSignal: approvalRequestLifetime.signal,
    }
  ).finally(() => approvalRequestLifetime.dispose());
  if (approvalRequestLifetime.signal.aborted || req.aborted || res.destroyed) return;
  if (process.argv.includes('--computer-use') && toolName === 'p1_system' &&
      (args.action === 'enable_anywhere_access' || args.action === 'disable_anywhere_access')) {
    const { nativeAccessReviews } = await import('../sdk/native-access-review');
    const review = nativeAccessReviews.get(req);
    nativeAccessReviews.delete(req);
    if (review) void review(pendingEntry, this.ports.toolApprovalService).catch(error =>
      console.warn('[Anywhere Access] Could not deliver local decision', error instanceof Error ? error.name : 'Error'));
  }

  if (requestSessionId) {
    const pendingToolStartTimestamp = new Date().toISOString();
    const pendingStartMetadata: Record<string, unknown> = {
      provider: 'mcp',
      employeeId,
      sessionId: requestSessionId ?? null,
      source: _meta?.source === 'user' ? 'user' : 'automation',
      displayName: toolDisplayName,
      resolvedToolId,
      ...(pendingToolAppIcon ? { appIcon: pendingToolAppIcon } : {}),
      ...(pendingToolActionLabel ? { actionLabel: pendingToolActionLabel } : {}),
      ...(pendingToolAppId ? { appId: pendingToolAppId } : {}),
      ...(pendingToolWebsite ? { website: pendingToolWebsite } : {}),
      ...(pendingToolPreviewPayload ? { previewPayload: pendingToolPreviewPayload } : {}),
      ...(!isSensitiveApproval && normalizeOptionalString(args.x_aglit_ai_tool_approval_image)
        ? { approvalImage: normalizeOptionalString(args.x_aglit_ai_tool_approval_image)! }
        : {}),
      isExecuting: false,
      ...(typeof normalizedToolRiskScore === 'number'
        ? { riskScore: normalizedToolRiskScore }
        : {}),
      requiresApprovalConfigured: requiresApproval,
      requiresApproval: true,
      approvalStatus: 'pending',
    };
    const pendingToolStartEvent = {
      type: 'tool_start' as const,
      provider: cachedSessionConfig?.provider,
      model: cachedSessionConfig?.model,
      data: {
        id: pendingEntry.id,
        toolName,
        displayName: toolDisplayName,
        arguments: argsWithPreview,
        timestamp: pendingToolStartTimestamp,
        metadata: pendingStartMetadata,
      },
    };
    emitEventToSession(requestSessionId, pendingToolStartEvent, employeeId);
    pendingToolStartEmitted = true;
    await this.ports.annotateLiveStreamToolStart({
      employeeId,
      sessionId: requestSessionId,
      toolName,
      resolvedToolId,
      args: argsWithPreview,
      toolExecutionId: pendingEntry.id,
      toolDisplayName,
      baseMetadata: pendingStartMetadata,
    });
    if (approvalRequestLifetime.signal.aborted || req.aborted || res.destroyed) return;

    // Update the active session's pending approval status for SSE broadcast
    setSessionPendingApproval(requestSessionId, true);
    await container
      .resolve(TaskService)
      .applyChatSessionTaskLifecycleEvent(
        requestSessionId,
        'approval_requested',
        normalizedToolReason
          ? `Waiting for approval: ${normalizedToolReason}`
          : `Waiting for approval to run ${toolDisplayName}.`
      )
      .catch(error => {
        console.warn(
          '[EmployeeManagementService] Failed to reactivate task for pending approval:',
          error
        );
      });

    // NOTE: We no longer kill the provider process here.
    // Instead, we poll for approval and return the result directly.

    // Send push notification for tool approval
    // Use the effective approval policy computed for this request. Consumer
    // modes override legacy autoApproveTools; rereading that raw flag here
    // can suppress notification for an approval that is actually pending.
    const skipPushNotification = !credentialConsumption && sessionAutoApprove;

    if (skipPushNotification) {
      console.log(
        `🔕 [EmployeeManagementService] Skipping push notification - agent mode enabled:`,
        {
          toolName,
          toolDisplayName,
          sessionPath,
        }
      );
    } else {
      console.log(`🔔 [EmployeeManagementService] Tool approval notification:`, {
        toolId: tool.id,
        toolName,
        toolDisplayName,
        hasDisplayName: !!tool.displayName,
        toolReason: normalizedToolReason,
      });
      // Approval execution must not wait for image capture or an unavailable
      // OS push relay. Delivery remains bounded, audited and independently caught.
      void (async () => {
        const notificationApprovalImage = await captureApprovalNotificationWithDeadline(
          captureNotificationApprovalImage
        );
        await this.ports.sendToolApprovalPushNotification(
          employeeId,
          agentConfig.name || 'Agent',
          requestSessionId,
          pendingEntry.id,
          toolDisplayName,
          normalizedToolReason ?? undefined,
          approvalRequest,
          toolPresentation.actionLabel,
          pendingToolAppIcon,
          notificationToolArgs,
          notificationApprovalImage ?? undefined
        );
      })().catch(error => {
        console.warn('[EmployeeManagementService] Approval notification delivery failed:', error);
      });
    }
  }

  verboseLog('⏸️ [EmployeeManagementService] Tool execution paused pending approval:', {
    toolName,
    employeeId,
    sessionId: requestSessionId,
    toolExecutionId: pendingEntry.id,
  });

  // Keep the original tool request pending until its decision callback settles.
  verboseLog('⏳ [EmployeeManagementService] Waiting for approval decision (non-stream):', {
    toolExecutionId: pendingEntry.id,
    toolName,
  });

  const approvalResult = await approvalResolutionPromise;
  if (approvalRequestLifetime.signal.aborted || req.aborted || res.destroyed) return;

  if (approvalResult.status === 'rejected') {
    approvalStatusForMetadata = 'rejected';
    verboseLog('❌ [EmployeeManagementService] Approval rejected (non-stream):', {
      toolExecutionId: pendingEntry.id,
    });
    const rejectionReason = approvalResult.entry?.message?.trim();
    const rejectionResult = buildApprovalRejectionFollowUpResult(rejectionReason, approvalResult.entry?.rejectionSource);
    const rejectionResponse: JSONRPCResponse = {
      jsonrpc: '2.0',
      id: req.body.id || null,
      result: rejectionResult,
    };
    // Return 200 so providers treat this as a normal follow-up payload
    // instead of a transport/tool failure.
    res.status(200).json(rejectionResponse);
    return;
  }

  if (approvalResult.status === 'aborted') {
    approvalStatusForMetadata = 'rejected';
    verboseLog('🛑 [EmployeeManagementService] Approval request cancelled:', {
      toolExecutionId: pendingEntry.id,
    });
    const abortedResponse: JSONRPCResponse = {
      jsonrpc: '2.0',
      id: req.body.id || null,
      result: {
        content: [{ type: 'text', text: 'Tool approval was aborted' }],
        isError: true,
      },
    };
    res.status(499).json(abortedResponse);
    return;
  }


  // Approved! Emit resolved event and fall through to execute the tool
  verboseLog('✅ [EmployeeManagementService] Approval granted, executing tool (non-stream):', {
    toolExecutionId: pendingEntry.id,
    toolName,
  });

  // Fall through to execute the tool below (don't return)
  pendingToolExecutionIdFromApproval = pendingEntry.id;
  if (
    this.ports.isExecuteToolsWrapperAction({
      toolName,
      resolvedToolId,
      args,
    })
  ) {
    (requestToolContext as Record<string, unknown>).executeToolsWrapperApproved = true;
  }
  approvalStatusForMetadata = 'approved';
  return { pendingToolStartEmitted, pendingToolExecutionIdFromApproval, approvalStatusForMetadata } as const;
}
