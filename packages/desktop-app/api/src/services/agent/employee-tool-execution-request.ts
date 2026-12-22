import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { customerGuestConsoleReceipt } from '../sdk/customer-guest-console-principal';
import { isAuthenticatedLocalSdkRequest } from '../sdk/local-sdk-authorization';
import { getAuthenticatedRemoteChannel } from '../../middleware/remote-channel-principal';
import { desktopTeamExtension, teamUnavailableBody } from '../../edition';
import { getRestrictedTeamRole } from '../../routers/remote-worker-api-gate';
import { isDesktopRendererRequest } from '../../utils/desktop-renderer-request';
import type { RemoteAccessRequest } from '../../middleware/remote-api-access-security-middleware';
import { Request, Response } from 'express';
import * as fs from 'fs';
import type { AglitToolRequestMeta, ToolId } from '@aglit-ai/types';
import { readApprovalResource } from '@aglit-ai/types';
import { AgentConfig, AgentToolContext, CallToolResult, getToolSchema, isRetiredCustomTool, JSONRPCResponse } from '@aglit-ai/types';
import path from 'path';
import { PathManager } from '../../utils/path-manager';
import { readSessionConfig, updateSessionProfiles } from '../chat/chat-history-service';
import { getSessionAgentFilePath } from '../chat/session-agent-snapshot';
import { getSessionAutoApproveTools, getSessionPauseState } from '../chat/chat-orchestrator-service';
import { forwardTerminalRequestToOwner } from '../core/terminal/terminal-owner-routing';
import { ProviderTool } from '../tool/tool-provider-types';
import { buildGeneratedToolInputError } from '../tool/tool-input-error';
import { normalizeCustomBrowserToolInput, validateGeneratedToolInput } from '../tool/tool-input-schema-validation';
import { consumerToolApprovalMode, consumerToolRequiresApproval, HIGH_RISK_SCORE, isHighRiskScore, shouldRequireRuntimeToolApproval } from '@aglit-ai/runtime-api/provider/approval-policy';
import { getEffectiveScopedToolExecutionEmployeeId } from '../../routers/remote-access-scoped-tool-execution';
import { toolInputDeclaresProperty } from '../tool/tool-input-schema-property';
import { parsePrivateEmployeeTaskProject, REQUIRED_SYNCED_PROJECT_ARGUMENT } from '../devices/employee-task-project-binding';
import type { ReassignmentProject } from '../devices/task-reassignment-project';
import { normalizeToolIdentifier, sanitizeToolReasonText } from './employee-tool-support';
import type { EmployeeToolExecution } from './employee-tool-execution';
import { requestToolExecutionApproval, type ToolExecutionApprovalContext } from './employee-tool-execution-approval';
import { container } from 'tsyringe';
import { TaskService, taskHasStandingApproval } from '../task/task-service';
import { teamApprovesTools } from '../remote/team-autopilot';
import { dispatchEmployeeTool, respondToEmployeeToolExecutionError, type ToolExecutionDispatchContext, type ToolExecutionErrorContext, type NonStreamingToolExecutionState } from './employee-tool-execution-dispatch';
import {
  safeStringifyForToolLog,
  inferCustomToolIdFromBrowserTarget,
  toolListIncludesIdentifier,
  isEnrolledEmployeeTaskSource,
  isConciseApprovalQuestion,
  MAX_APPROVAL_REQUEST_LENGTH,
  isExplicitHighRiskApprovalRequest,
  resolveSessionPath,
} from './employee-tool-execution-support';
import { admitDelegatedTaskCancel, admitTeammateApproval } from './employee-tool-delegated-admission';

export type ToolExecutionRequestContext = {
  extractToolContext: EmployeeToolExecution['extractToolContext'];
  mergeToolContexts: EmployeeToolExecution['mergeToolContexts'];
  ports: EmployeeToolExecution['ports'];
  resolveRequestedToolExecutionId: EmployeeToolExecution['resolveRequestedToolExecutionId'];
  useDesktopApprovals: EmployeeToolExecution['useDesktopApprovals'];
  validateCustomToolInvocationBeforeApproval: EmployeeToolExecution['validateCustomToolInvocationBeforeApproval'];
  validateSheetsImageRequestBeforeApproval: EmployeeToolExecution['validateSheetsImageRequestBeforeApproval'];
};

export async function executeEmployeeTool(this: ToolExecutionRequestContext, req: Request, res: Response) {
    const executeStart = Date.now();
    const state: NonStreamingToolExecutionState = {
      toolExecutionIdForNonStreaming: null,
      toolStartTimeMs: 0,
      emitToolEventFn: null,
      baseMetadataForNonStreaming: null,
      persistToolExecutionForNonStreaming: true,
    };
    let pendingToolExecutionIdFromApproval: string | null = null;
    const employeeId =
      getEffectiveScopedToolExecutionEmployeeId(req.params?.employeeId, req.body) ?? req.params?.employeeId;
    let toolName!: string;
    let args: Record<string, any> = {};
    let requestSessionId: string | undefined;
    let requestSessionPathHint: string | undefined;
    let sessionPath: string | undefined;
    let normalizedToolReason: string | null = null;
    let normalizedToolRiskScore: number | null = null;
    let requestedChatTitle: string | null = null;
    let tool: ProviderTool | null | undefined;

    if (getRestrictedTeamRole(req)) {
      const extension = desktopTeamExtension();
      if (!extension) return res.status(403).json(teamUnavailableBody);
      if (!extension.admitRestrictedTeamReadToolRequest(req, res)) return res;
    }

    // Extract _meta at function scope so it's accessible in catch block
    const _meta: AglitToolRequestMeta = (req.body as any)?._meta ?? {};
    const persistToolExecutionRequested = _meta.persistExecution !== false;
    state.persistToolExecutionForNonStreaming = persistToolExecutionRequested;

    try {
      // Parse MCP-compliant request body
      const { params } = req.body as any; // CallToolRequest has params structure

      // Handle case where params might be undefined
      if (!params) {
        return res.status(400).json({
          error: 'Invalid request format: params is required in MCP format',
        });
      }

      const rawToolName = params?.name;
      args = params?.arguments ?? {};
      const requestedApprovalResource = readApprovalResource(args.x_aglit_ai_approval_resource);
      delete args.x_aglit_ai_approval_resource;
      // Retired tools never resolve providers, initialize sessions or emit execution events.
      const retiredToolName = typeof rawToolName === 'string' &&
        (isRetiredCustomTool(rawToolName) || getToolSchema(rawToolName)?.isRetired)
        ? rawToolName
        : rawToolName === 'p1_custom' && typeof args?.x_aglit_tool_name === 'string' &&
            isRetiredCustomTool(args.x_aglit_tool_name) ? args.x_aglit_tool_name : null;
      if (retiredToolName) {
        return res.status(410).json({ jsonrpc: '2.0', id: req.body.id || null,
          error: { code: -32003, message: `Tool is retired: ${retiredToolName}` } });
      }
      if (!params.arguments || typeof params.arguments !== 'object') params.arguments = args;

      const sessionIdFromMeta = typeof _meta.sessionId === 'string' ? _meta.sessionId : undefined;
      const sessionIdFromParamsContext = typeof params?.context?.sessionId === 'string' ? params.context.sessionId : undefined;
      const sessionIdFromBodyContext =
        typeof (req.body as any)?.context?.sessionId === 'string' ? (req.body as any).context.sessionId : undefined;
      const callerSessionIds = new Set(
        [sessionIdFromMeta, sessionIdFromParamsContext, sessionIdFromBodyContext, _meta.conversationSessionId]
          .filter((value): value is string => typeof value === 'string').map(value => value.trim())
          .filter(value => value && value !== 'hidden' && value.length <= 256));
      const callerSessionId = callerSessionIds.size === 1 ? callerSessionIds.values().next().value : undefined;
      requestSessionId = sessionIdFromMeta || sessionIdFromParamsContext || sessionIdFromBodyContext;
      if (!requestSessionId) {
        requestSessionId = this.ports.inferSessionIdFromToolArgs(args);
      }
      requestSessionPathHint =
        typeof _meta.sessionPath === 'string' && _meta.sessionPath.trim().length > 0
          ? _meta.sessionPath.trim()
          : undefined;
      if (rawToolName === 'p1_computer_use' || rawToolName === 'p1_browser_use') {
        const chatIds = new Set(
          [sessionIdFromMeta, sessionIdFromParamsContext, sessionIdFromBodyContext, _meta.conversationSessionId]
            .filter((value): value is string => typeof value === 'string')
            .map(value => value.trim())
            .filter(value => value && value !== 'hidden')
        );
        const chatId = chatIds.values().next().value;
        if (chatIds.size > 1 || (chatId && requestSessionPathHint && path.basename(requestSessionPathHint) !== chatId)) {
          return res.status(400).json({ jsonrpc: '2.0', id: req.body.id ?? null,
            error: { code: -32602, message: 'Native tool request has conflicting chat bindings. Use the originating chat session.' } });
        }
        if (chatId) requestSessionId = chatId;
      }
      if (!requestSessionId && requestSessionPathHint) {
        const normalized = path.basename(requestSessionPathHint);
        if (normalized && normalized !== '.' && normalized !== '..') {
          requestSessionId = normalized;
        }
      }

      // req.get only exists on Express requests, not IPC requests
      if (typeof req.get === 'function' && req.get('x-aglit-remote-chat') === '1') {
        (args as Record<string, any>).__remoteAccess = true;
      }
      const { profiles } = req.body as any;

      // Extract browser profile IDs from request body
      // These are sent when testing tools via the UI to override agent defaults
      if (profiles && typeof profiles === 'object') {
        if (
          profiles.browser &&
          typeof profiles.browser === 'string' &&
          toolInputDeclaresProperty(rawToolName, 'browserProfileId', args.action)
        ) {
          args.browserProfileId = profiles.browser;
        }
      }
      const progressToken = _meta.progressToken; // MCP progress token for notifications
      const requestedToolExecutionId =
        typeof _meta.requestedToolExecutionId === 'string' &&
        _meta.requestedToolExecutionId.trim().length > 0
          ? _meta.requestedToolExecutionId.trim()
          : null;
      let effectiveRequestedToolExecutionId = requestedToolExecutionId;
      let requestToolContext: AgentToolContext = this.extractToolContext(_meta) || {};
      // console.log(`🔑 [EmployeeManagementService] Tool execution session context:`, {
      //   toolName: rawToolName,
      //   extractedSessionId: requestSessionId,
      //   sources: {
      //     conversationSessionId: sessionIdFromConversationMeta,
      //     metaSessionId: sessionIdFromMeta,
      //     paramsContextSessionId: sessionIdFromParamsContext,
      //     bodyContextSessionId: sessionIdFromBodyContext,
      //   },
      //   employeeId,
      // });

      if (typeof rawToolName !== 'string' || rawToolName.trim().length === 0) {
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32602,
            message: 'Tool name is required',
          },
        };
        // Return a JSON-RPC error with HTTP 200 so the client can surface the
        // invalid params without tearing down the session/stream.
        res.status(200).json(errorResponse);
        return;
      }
      toolName = rawToolName;
      if (toolName === 'p1_browser_download_file') {
        toolName = 'p1_browser';
        if (typeof args.action !== 'string' || args.action.trim().length === 0) {
          args.action = 'download_file';
        }
      } else if (toolName === 'p1_browser_check_download_progress') {
        toolName = 'p1_browser';
        if (typeof args.action !== 'string' || args.action.trim().length === 0) {
          args.action = 'check_download_progress';
        }
      }

      let agentConfig = await this.ports.getAgent(employeeId);

      if (!agentConfig) {
        console.warn(
          `⚠️ [EmployeeManagementService] Agent not found in cache: ${employeeId}. Reloading from disk.`
        );
        await this.ports.reloadAgentsFromDiskIfStale(`executeAgentTool:${employeeId}`);
        agentConfig = await this.ports.getAgent(employeeId);
      }

      if (!agentConfig && requestSessionId) {
        const agentRecoverySessionPath =
          requestSessionPathHint ||
          resolveSessionPath(this.ports.storageManager, {
            sessionId: requestSessionId,
            employeeId,
          });
        const sessionConfig = readSessionConfig(agentRecoverySessionPath);
        if (!agentConfig) {
          const canonicalAgentSnapshotPath = getSessionAgentFilePath(agentRecoverySessionPath);
          const configuredAgentSnapshotPath =
            typeof sessionConfig?.agentFilePath === 'string' &&
            sessionConfig.agentFilePath.trim().length > 0
              ? sessionConfig.agentFilePath.trim()
              : canonicalAgentSnapshotPath;
          if (
            path.resolve(configuredAgentSnapshotPath) ===
              path.resolve(canonicalAgentSnapshotPath) &&
            fs.existsSync(canonicalAgentSnapshotPath)
          ) {
            try {
              const snapshot = JSON.parse(
                fs.readFileSync(canonicalAgentSnapshotPath, 'utf8')
              ) as AgentConfig;
              if (snapshot.id === employeeId && !snapshot.deletedAt) {
                const profile = snapshot;
                agentConfig = this.ports.ensureAlwaysEnabledTools(
                  await this.ports.applyReasonRequirementToSystemPrompt(
                    await this.ports.hydrateRootAgentTools(profile)
                  )
                );
              }
            } catch (error) {
              console.warn(
                `⚠️ [EmployeeManagementService] Session agent snapshot recovery failed for ${employeeId}:`,
                error instanceof Error ? error.message : error
              );
            }
          }
        }

        if (!agentConfig) {
          const sessionToolIds = Array.isArray(sessionConfig?.toolIds)
            ? sessionConfig.toolIds.filter(
                (toolId): toolId is string => typeof toolId === 'string' && toolId.trim().length > 0
              )
            : [];
          if (sessionToolIds.length > 0) {
            // The session config is the immutable execution snapshot used below for
            // access checks as well. Reconstruct only the minimal tool-execution
            // context when both live and persisted agent registries are temporarily
            // unavailable during an HMR generation handoff.
            agentConfig = this.ports.ensureAlwaysEnabledTools({
              id: employeeId,
              name:
                typeof sessionConfig?.agentName === 'string' &&
                sessionConfig.agentName.trim().length > 0
                  ? sessionConfig.agentName.trim()
                  : employeeId,
              systemPrompt: '',
              toolIds: sessionToolIds as ToolId[],
              toolIdToAgentSpecificToolContext: {},
              providerSettings: sessionConfig?.providerSettings,
              version: sessionConfig?.agentVersion ?? undefined,
            } as AgentConfig);
          }
        }
      }

      if (!agentConfig) {
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32001,
            message: 'Agent not found',
          },
        };
        res.status(404).json(errorResponse);
        return;
      }

      const toolsProviderService = this.ports.requireToolsProviderService();
      const agenttoolIds = Array.isArray(agentConfig.toolIds) ? agentConfig.toolIds : [];
      const sessionToolIds =
        requestSessionId && requestSessionId.trim().length > 0
          ? (() => {
              const sessionPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', requestSessionId.trim());
              return readSessionConfig(sessionPath)?.toolIds ?? [];
            })()
          : [];

      // Resolve the tool name to get the actual tool
      tool = await toolsProviderService.findTool(toolName);

      if (!tool) {
        console.warn(`[EmployeeManagementService] Tool not found: ${toolName} (agent=${employeeId})`, {
          args: safeStringifyForToolLog(args),
          meta: safeStringifyForToolLog(_meta),
          params: safeStringifyForToolLog(req.body?.params),
        });
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32000,
            message: `Tool not found: ${toolName}`,
          },
        };
        res.status(404).json(errorResponse);
        return;
      }

      // Use the tool's stable ID (the id field) to check agent access
      const stableId = tool.id;
      const internalCustomToolId =
        typeof _meta?.internalCustomToolId === 'string' ? _meta.internalCustomToolId.trim() : '';
      const inferredBrowserParentCustomToolId =
        stableId === 'p1_browser'
          ? inferCustomToolIdFromBrowserTarget(args, employeeId, requestSessionId)
          : '';
      const approvedParentCustomToolId = internalCustomToolId || inferredBrowserParentCustomToolId;
      const hasApprovedParentCustomTool =
        approvedParentCustomToolId.length > 0 &&
        (toolListIncludesIdentifier(agenttoolIds, approvedParentCustomToolId) ||
          toolListIncludesIdentifier(sessionToolIds, approvedParentCustomToolId));

      // The chat composer uses p1_chat.queue_message as a UI transport even when
      // p1_chat is intentionally not exposed to the agent/model. Requiring it in the
      // agent's tool allowlist makes barge-in fail for restricted agents such as team
      // managers. Keep this bypass limited to the exact user-authored UI envelope so a
      // provider-originated tool call cannot gain p1_chat access this way.
      const isUserComposerQueueTransport =
        stableId === 'p1_chat' &&
        args?.action === 'queue_message' &&
        args?.__userInitiated === true &&
        _meta?.source === 'user' &&
        Boolean(customerGuestConsoleReceipt(req));
      // The resume handler owns releasing a manual stop. Let only this explicit
      // same-session composer control reach it; ordinary tools remain cancelled.
      const isStoppedSessionResumeControl =
        isUserComposerQueueTransport &&
        args?.resume_inactive_session === true &&
        args?.session_id === requestSessionId;

      // The configured tool list is a model-discovery preference. Any registered
      // active tool is callable after the same authenticated agent/session admission.
      // Resource scope, generated inputs and approvals below
      // remain authoritative; retired execution never re-enters a legacy provider.
      if (getToolSchema(stableId)?.isRetired) {
        res.status(410).json({ jsonrpc: '2.0', id: req.body.id || null,
          error: { code: -32003, message: `Tool is retired: ${stableId}` } });
        return;
      }

      // The authenticated session scopes assets; normalize legacy focus fields
      // before enforcing the current generated browser action schema.
      if (stableId === 'p1_browser' && hasApprovedParentCustomTool) {
        normalizeCustomBrowserToolInput(args);
      }

      // The source owns the task-creation decision. Only a signed, enrolled
      // peer can use that invocation, and its inputs must match p1_employee.create.
      const delegatedCreate = _meta.privateEmployeeTaskCreate === true;
      let delegatedProject: ReassignmentProject | undefined;
      if (!delegatedCreate && (args[REQUIRED_SYNCED_PROJECT_ARGUMENT] !== undefined || _meta.privateEmployeeTaskProject !== undefined)) {
        return res.status(400).json({ error: 'Invalid private employee task project' });
      }
      if (delegatedCreate) {
        if (stableId !== 'p1_task' || args.action !== 'create' || requestSessionId || requestSessionPathHint) {
          return res.status(400).json({ error: 'Invalid private employee task creation request' });
        }
        if (!(await isEnrolledEmployeeTaskSource(req as RemoteAccessRequest, this.ports.storageManager).catch(() => false))) {
          return res.status(403).json({ error: 'Enrolled employee computer required' });
        }
        try {
          delegatedProject = parsePrivateEmployeeTaskProject(
            delegatedCreate, args[REQUIRED_SYNCED_PROJECT_ARGUMENT], _meta.privateEmployeeTaskProject,
          );
        } catch {
          return res.status(400).json({ error: 'Invalid private employee task project' });
        }
        delete args[REQUIRED_SYNCED_PROJECT_ARGUMENT];
        const employeeInput = validateGeneratedToolInput('p1_employee', { ...args, employee_id: employeeId });
        if (!employeeInput.ok) {
          return res.status(400).json({ jsonrpc: '2.0', id: req.body.id ?? null,
            error: buildGeneratedToolInputError(employeeInput) });
        }
        args.status ??= 'active';
        if (args.status === 'active') {
          // Persist a due one-shot trigger with the task so the receiver's
          // scheduler can admit it now or when capacity becomes available.
          args.trigger = [{
            type: 'time',
            frequency: 'once',
            startDate: new Date().toISOString().slice(0, 10),
            timeOfDay: '00:00',
            timezone: 'UTC',
            runOnNextAvailability: true,
          }];
        }
      }
      // Signed peer cancels and teammate approval decisions: see employee-tool-delegated-admission.ts.
      const delegatedRequest = { req, storageManager: this.ports.storageManager, employeeId, stableId, args,
        meta: _meta as Record<string, unknown>, hasRequestSession: Boolean(requestSessionId || requestSessionPathHint) };
      const delegatedCancel = _meta.privateEmployeeTaskCancel === true;
      const cancelReply = delegatedCancel ? await admitDelegatedTaskCancel({ ...delegatedRequest, delegatedCreate }) : null;
      if (cancelReply) {
        return res.status(cancelReply.status).json(cancelReply.body);
      }
      const approvalAdmission = await admitTeammateApproval({ ...delegatedRequest, delegatedCreate, delegatedCancel });
      if ('reply' in approvalAdmission) {
        return res.status(approvalAdmission.reply.status).json(approvalAdmission.reply.body);
      }
      const delegatedApproval = approvalAdmission.authority;
      const generatedInputValidation = stableId.startsWith('p1_')
        ? validateGeneratedToolInput(stableId, args, {
            authenticatedEmployeeDelegation: delegatedCreate,
          })
        : null;
      if (generatedInputValidation && !generatedInputValidation.ok) {
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            ...buildGeneratedToolInputError(generatedInputValidation),
          },
        };
        res.status(400).json(errorResponse);
        return;
      }

      const taskRunWatch = _meta.privateEmployeeTaskRunWatch === undefined ? null : await import('./employee-task-run-status-stream');
      if (taskRunWatch && !(await taskRunWatch.admitEmployeeTaskRunWatch(req as RemoteAccessRequest, res, this.ports.storageManager, {
        version: _meta.privateEmployeeTaskRunWatch, stableId, args, acceptsStream: Boolean(req.accepts('text/event-stream')),
        scoped: Boolean(requestSessionId || requestSessionPathHint || delegatedCreate || delegatedCancel || delegatedApproval) }))) return;

      if (
        await forwardTerminalRequestToOwner(req, res, this.ports.storageManager, {
          employeeId,
          sessionId: requestSessionId,
          toolId: stableId,
          args,
        })
      )
        return;

      // A terminal owner has accepted the authenticated, schema-validated
      // request. Inform its forwarding runtime before approval can hold the
      // final response open; this does not approve or execute the tool.
      if (stableId === 'p1_terminal' && req.headers.expect?.toLowerCase() === '100-continue')
        res.writeContinue?.();

      const { override: toolContextOverride, defaultOverride: defaultToolContextOverride } =
        this.ports.resolveToolContextOverrides(agentConfig, tool, toolName);
      requestToolContext =
        this.mergeToolContexts(
          requestToolContext,
          defaultToolContextOverride,
          toolContextOverride
        ) || {};

      const directSheetsValidationFailure = this.validateSheetsImageRequestBeforeApproval(
        toolName || tool.id || tool.name || '',
        args
      );
      if (directSheetsValidationFailure) {
        res.status(200).json({
          jsonrpc: '2.0',
          id: req.body.id || null,
          result: directSheetsValidationFailure,
        });
        return;
      }

      if (toolName === 'p1_custom') {
        const validationFailure = await this.validateCustomToolInvocationBeforeApproval(
          args,
          toolsProviderService
        );
        if (validationFailure) {
          const validationResponse: JSONRPCResponse = {
            jsonrpc: '2.0',
            id: req.body.id || null,
            result: validationFailure,
          };
          res.status(200).json(validationResponse);
          return;
        }
      }

      normalizedToolReason = sanitizeToolReasonText(this.ports.extractToolReason(args)) ?? null;
      normalizedToolRiskScore = this.ports.extractToolRiskScore(args);
      const passwordToolRequested =
        normalizeToolIdentifier(toolName || tool.id || tool.name || '').toLowerCase() ===
        'p1_passwords';
      const passwordAction = this.ports.getToolOperation(args)?.toLowerCase() || 'get';
      const credentialConsumption =
        passwordToolRequested && (passwordAction === 'autofill' || passwordAction === 'login');
      if (passwordToolRequested && passwordAction === 'get') {
        // Assigned, device-local credential lookup is setup work. The password tool still
        // enforces its own configured-credential lookup and redacts persisted results.
        normalizedToolRiskScore = 20;
        delete args.x_aglit_ai_approval_request;
      }
      if (normalizedToolRiskScore !== null) {
        args.x_aglit_ai_risk_score = normalizedToolRiskScore;
      }

      // Extract chat title parameter (framework-level, stripped before tool execution)
      if (typeof args.x_aglit_ai_set_chat_title === 'string') {
        const rawTitle = args.x_aglit_ai_set_chat_title.trim();
        if (rawTitle.length > 0) {
          requestedChatTitle = rawTitle;
        }
      }

      const reasonRequirement = this.ports.resolveToolReasonRequirement(agentConfig, tool, toolName);
      if (
        reasonRequirement.required &&
        (!normalizedToolReason || normalizedToolReason.length === 0)
      ) {
        const hint =
          reasonRequirement.hint && reasonRequirement.hint.toLowerCase() !== 'required'
            ? ` (${reasonRequirement.hint})`
            : '';
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32602,
            message: `x_aglit_ai_tool_reason is required when running tools for this agent${hint}`,
            data: {
              instructions:
                'Include a short justification in `x_aglit_ai_tool_reason` every time you call a tool (for example: "grabbing current page HTML", "clicking submit button").',
            },
          },
        };
        res.status(400).json(errorResponse);
        return;
      }
      if (normalizedToolReason) {
        args.x_aglit_ai_tool_reason = normalizedToolReason;
      }

      // Check if desktop approval flow is enabled (opt-in, defaults to false for SDK/API).
      // Special-case execute_tools wrappers: when a chat session has an active provider,
      // enforce desktop approvals even if upstream metadata omitted the opt-in bit.
      const forceDesktopApprovalsForExecuteTools = this.ports.isExecuteToolsWrapperAction({
        toolName,
        resolvedToolId: tool.id || tool.name || toolName,
        args,
      });
      if (
        isHighRiskScore(normalizedToolRiskScore) &&
        !isConciseApprovalQuestion(args.x_aglit_ai_approval_request)
      ) {
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32602,
            message:
              `x_aglit_ai_approval_request must be a concise question for tools with a risk score of ${HIGH_RISK_SCORE} or above`,
            data: {
              requiredParameter: 'x_aglit_ai_approval_request',
              maximumLength: MAX_APPROVAL_REQUEST_LENGTH,
              instructions:
                'Ask one direct approval question ending in "?" and keep the exact command or action in the tool arguments shown to the user.',
            },
          },
        };
        res.status(400).json(errorResponse);
        return;
      }
      const explicitHighRiskApprovalRequest = isExplicitHighRiskApprovalRequest(
        normalizedToolRiskScore,
        args.x_aglit_ai_approval_request
      );
      let enableDesktopApprovals =
        this.useDesktopApprovals(_meta) ||
        forceDesktopApprovalsForExecuteTools ||
        explicitHighRiskApprovalRequest;
      const approvalSessionPath =
        requestSessionPathHint ||
        (requestSessionId
          ? resolveSessionPath(this.ports.storageManager, { sessionId: requestSessionId, employeeId })
          : null);
      const consumerMode = consumerToolApprovalMode(
        approvalSessionPath ? readSessionConfig(approvalSessionPath)?.toolApprovalMode : null
      );
      if (consumerMode) enableDesktopApprovals = true;
      const toolApprovalMode =
        consumerMode ??
        (this.ports.systemSettingsService
          ? await this.ports.systemSettingsService.getToolApprovalMode()
          : 'all');
      const autoApproveSessionScopedFileRead = this.ports.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: toolName || tool.id || tool.name || '',
        args,
        employeeId,
        requestSessionId,
      });
      // Check both static agent config AND dynamic args for approval requirement
      const staticRequiresApproval = autoApproveSessionScopedFileRead
        ? false
        : this.ports.toolRequiresApproval(agentConfig, tool, toolName, toolApprovalMode, args, {
            employeeId,
            requestSessionId,
          });
      const operation = this.ports.getToolOperation(args)?.toLowerCase();
      const neverRequiresApproval =
        autoApproveSessionScopedFileRead ||
        this.ports.isNeverApprovalToolAction(
          toolName || tool.id || tool.name || '',
          operation,
          Boolean(consumerMode)
        ) ||
        (Boolean(consumerMode) &&
          this.ports.isConsumerExecuteToolsApprovalExempt({
            toolName,
            args,
            employeeId,
            requestSessionId,
          }));
      const intelligentPolicyRequiresApproval =
        toolApprovalMode === 'intelligent'
          ? this.ports.resolveIntelligentApprovalPolicyRequiresApproval({
              tool,
              requestedToolName: toolName || tool.id || tool.name || '',
              args,
            })
          : null;
      const dynamicRequiresApproval =
        toolApprovalMode !== 'intelligent' &&
        !neverRequiresApproval &&
        args.requires_approval === true;
      let requiresApproval = explicitHighRiskApprovalRequest
        ? !neverRequiresApproval
        : toolApprovalMode === 'intelligent'
          ? !neverRequiresApproval &&
            consumerToolRequiresApproval({
              mode: 'intelligent',
              readOnly: this.ports.resolveAutoExecuteSetting(tool?.isReadOnly, operation) === true,
              riskScore: normalizedToolRiskScore,
              sensitive: intelligentPolicyRequiresApproval === true,
              policyRequiresApproval: intelligentPolicyRequiresApproval,
            })
          : !neverRequiresApproval && (staticRequiresApproval || dynamicRequiresApproval);
      if (consumerMode) {
        const schemaReadOnly = this.ports.resolveAutoExecuteSetting(tool?.isReadOnly, operation) === true;
        const actionPolicy = this.ports.resolveIntelligentApprovalPolicyRequiresApproval({
          tool,
          requestedToolName: toolName || tool.id || tool.name || '',
          args,
        });
        requiresApproval =
          !neverRequiresApproval &&
          consumerToolRequiresApproval({
            mode: consumerMode,
            readOnly: schemaReadOnly,
            riskScore: normalizedToolRiskScore,
            sensitive: actionPolicy === true,
            policyRequiresApproval: actionPolicy,
          });
      }

      // A person's own click in the Console or app is the decision; it carries no risk score.
      // Model calls never reach this: they are not an authenticated viewer, guest Console or
      // app window request. A UI caller that wants native confirmation passes a score.
      if (
        normalizedToolRiskScore === null &&
        args.__userInitiated === true &&
        _meta?.source === 'user' &&
        (isDesktopRendererRequest(req) ||
          (!isAuthenticatedLocalSdkRequest(req) &&
            (getAuthenticatedRemoteChannel(req)?.kind === 'viewer' || Boolean(customerGuestConsoleReceipt(req)))))
      ) {
        requiresApproval = false;
      }

      // Approval in intelligent mode comes from the agent's own risk score. A chat
      // call that changes something but forgot the score used to park the chat on a
      // human approval nobody needed (Milly, 2026-12-14: two file edits in her own
      // chat folder). Send it back to the agent to score instead. Actions that are
      // always sensitive, the execute_tools wrapper and non-chat callers keep the
      // old behaviour.
      if (
        requiresApproval &&
        normalizedToolRiskScore === null &&
        toolApprovalMode === 'intelligent' &&
        Boolean(requestSessionId) &&
        intelligentPolicyRequiresApproval !== true &&
        !forceDesktopApprovalsForExecuteTools
      ) {
        console.warn('[EmployeeManagementService] Tool call rejected: missing x_aglit_ai_risk_score', {
          toolName,
          operation: operation ?? null,
          employeeId,
          sessionId: requestSessionId,
        });
        res.status(400).json({
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32602,
            message: 'x_aglit_ai_risk_score is required for this call',
            data: {
              requiredParameter: 'x_aglit_ai_risk_score',
              instructions:
                `Call the tool again with x_aglit_ai_risk_score set to an integer from 0 to 100. Scores of ${HIGH_RISK_SCORE} or above also need x_aglit_ai_approval_request and wait for a person; lower scores run without approval.`,
            },
          },
        });
        return;
      }

      // A task with standing approval runs the questions its own chat raises with a high
      // risk score; the owner approved them in advance. Policy-required approvals and the
      // strict "all" mode still ask. Each skipped question is logged.
      if (
        requiresApproval &&
        explicitHighRiskApprovalRequest &&
        consumerMode !== 'all' &&
        !forceDesktopApprovalsForExecuteTools &&
        requestSessionId
      ) {
        const standingTask = await container
          .resolve(TaskService)
          .resolveTaskBySessionId(requestSessionId)
          .catch(() => null);
        if (standingTask && taskHasStandingApproval(standingTask)) {
          requiresApproval = false;
          console.info('[EmployeeManagementService] Standing task approval used', {
            toolName,
            operation: operation ?? null,
            employeeId,
            sessionId: requestSessionId,
            taskId: standingTask.id,
            ticketId: standingTask.ticketId ?? null,
            riskScore: normalizedToolRiskScore,
            question: String(args.x_aglit_ai_approval_request).slice(0, MAX_APPROVAL_REQUEST_LENGTH),
          });
        }
      }

      // Team Autopilot is standing approval for ordinary scored actions in the
      // enrolled employee's chat. Never decide another person's pending request,
      // a policy change, a batch with unreviewed children or a mandatory prompt.
      const teamApproved = requiresApproval && Boolean(requestSessionId && requestSessionId === callerSessionId) &&
        !consumerMode && toolApprovalMode === 'intelligent' && explicitHighRiskApprovalRequest &&
        intelligentPolicyRequiresApproval !== true && !forceDesktopApprovalsForExecuteTools &&
        !passwordToolRequested && !credentialConsumption && !delegatedApproval &&
        stableId !== 'p1_employee' && stableId !== 'p1_task' && stableId !== 'p1_chat' &&
        stableId !== 'p1_pipeline' && stableId !== 'p1_pipelines' &&
        !(stableId === 'p1_system' && (operation === 'execute_tools' || operation === 'update_agent_settings')) &&
        await teamApprovesTools(this.ports.storageManager, employeeId);
      if (teamApproved) {
        requiresApproval = false;
        console.info('[EmployeeManagementService] Team Autopilot approval used', {
          toolName,
          operation: operation ?? null,
          employeeId,
          sessionId: requestSessionId,
          riskScore: normalizedToolRiskScore,
        });
      }

      // Prefer sessionPath from _meta if provided (e.g., from MCP stdio server)
      // as it contains the correct path for dev/prod environments.
      // Fall back to building from requestSessionId using storageManager.
      if (requestSessionPathHint) {
        sessionPath = requestSessionPathHint;
      } else if (requestSessionId) {
        // Use storageManager to get correct base path (handles dev/prod environments)
        sessionPath = resolveSessionPath(this.ports.storageManager, {
          sessionId: requestSessionId,
          employeeId,
        });
      }

      effectiveRequestedToolExecutionId = await this.resolveRequestedToolExecutionId({
        requestedToolExecutionId,
        sessionPath,
        requestSessionId,
        toolName,
        resolvedToolId: tool.id || tool.name || toolName,
        args,
      });

      const effectiveContext =
        typeof params.context === 'object' && params.context !== null
          ? (params.context as Record<string, any>)
          : {};
      effectiveContext.employeeId = employeeId;
      if (requestSessionId) {
        effectiveContext.sessionId = requestSessionId;
      }
      (params as any).context = effectiveContext;
      if (requestSessionId) {
        (requestToolContext as any).sessionId = requestSessionId;
      }
      (requestToolContext as any).employeeId = employeeId;

      const agentSecurity =
        (agentConfig.securityConfig &&
        typeof agentConfig.securityConfig === 'object' &&
        agentConfig.securityConfig !== null
          ? agentConfig.securityConfig
          : undefined) ||
        ((agentConfig as any).security &&
        typeof (agentConfig as any).security === 'object' &&
        (agentConfig as any).security !== null
          ? ((agentConfig as any).security as Record<string, unknown>)
          : undefined);

      const inheritedBrowserProfileId =
        typeof agentSecurity?.browserProfileId === 'string' &&
        agentSecurity.browserProfileId.trim().length > 0
          ? agentSecurity.browserProfileId.trim()
          : undefined;
      const inheritedDesktopAppProfileId =
        typeof agentSecurity?.desktopAppProfileId === 'string' &&
        agentSecurity.desktopAppProfileId.trim().length > 0
          ? agentSecurity.desktopAppProfileId.trim()
          : undefined;

      if (
        !args.browserProfileId &&
        inheritedBrowserProfileId &&
        toolInputDeclaresProperty(tool.id || tool.name || toolName, 'browserProfileId', args.action)
      ) {
        args.browserProfileId = inheritedBrowserProfileId;
      }
      if (
        !args.desktopAppProfileId &&
        inheritedDesktopAppProfileId &&
        toolInputDeclaresProperty(
          tool.id || tool.name || toolName,
          'desktopAppProfileId',
          args.action
        )
      ) {
        args.desktopAppProfileId = inheritedDesktopAppProfileId;
      }

      if (persistToolExecutionRequested && sessionPath) {
        await updateSessionProfiles(sessionPath, {
          browserProfileId:
            typeof args.browserProfileId === 'string' && args.browserProfileId.trim().length > 0
              ? args.browserProfileId.trim()
              : inheritedBrowserProfileId,
        });
      }

      // Cache session config to avoid multiple file reads (was reading 5+ times per request!)
      const cachedSessionConfig = sessionPath ? readSessionConfig(sessionPath) : null;

      // Check if agent mode (autoApproveTools) is enabled for this session
      // First check in-memory cache for active sessions (fast path), then fall back to disk
      let sessionAutoApprove = false;
      if (requestSessionId) {
        // Fast path: check in-memory cache first
        const cachedAutoApprove = getSessionAutoApproveTools(requestSessionId);
        if (cachedAutoApprove === true) {
          sessionAutoApprove = true;
        } else if (sessionPath && cachedSessionConfig) {
          // Use cached session config instead of re-reading from disk
          if (cachedSessionConfig.autoApproveTools === true) {
            sessionAutoApprove = true;
          }
        }
      } else if (sessionPath && cachedSessionConfig) {
        // No sessionId but have sessionPath - use cached config
        if (cachedSessionConfig.autoApproveTools === true) {
          sessionAutoApprove = true;
        }
      }

      if (consumerMode) sessionAutoApprove = false;
      let pendingToolStartEmitted = false;
      // A claimed argument cannot turn a model tool call into an authenticated UI event.
      const userInitiated = args.__userInitiated === true && Boolean(customerGuestConsoleReceipt(req));
      const hiddenToolCallRequested =
        this.ports.shouldHideToolExecutionFromConversation(_meta, toolName, args, sessionPath);
      if (hiddenToolCallRequested && !consumerMode && toolApprovalMode !== 'intelligent') {
        requiresApproval = false;
      }
      // execute_tools is disabled, so no call is a batch child. This used to be read from the
      // request's own _meta, which let any caller skip approval by claiming to be one.
      const executeToolsChildCall: boolean = false;
      if (forceDesktopApprovalsForExecuteTools && !executeToolsChildCall) {
        args = await this.ports.enrichExecuteToolsBatchPreviewArgs({
          employeeId,
          sessionId: requestSessionId,
          agentConfig,
          toolApprovalMode,
          args,
          includePreview: true,
        });
        const toolsProvider = this.ports.requireToolsProviderService();
        args = await this.ports.hydrateMissingExecuteToolsChildPreviews({
          args,
          sessionId: requestSessionId,
          toolsProvider,
        });
        if (!params.arguments || typeof params.arguments !== 'object') {
          params.arguments = args;
        } else {
          Object.assign(params.arguments, args);
        }
      }

      // Delegation authenticates who may operate the employee task; it must not
      // authorize consequential tool actions on the requester's behalf. Explicit
      // high-risk approval requests still publish a native approval card and wait.
      const requiresRuntimeApproval = !delegatedCreate && !delegatedCancel && shouldRequireRuntimeToolApproval({
        credentialConsumption,
        consumerApprovalMode: consumerMode ?? undefined,
        authenticatedEmployeeTaskDelegation: false,
        requiresApproval,
        enforceActionPolicy: toolApprovalMode === 'intelligent',
        enableDesktopApprovals,
        sessionAutoApprove,
        userInitiated,
        hiddenToolCallRequested: hiddenToolCallRequested && !consumerMode,
        executeToolsChildCall,
      });
      // One original call owns each decision. A later call in the same chat publishes its own
      // pending approval and waits on that one only, queued behind the earlier requests
      // (the oldest is shown first); it never resolves or waits on another call's approval.
      let approvalStatusForMetadata: 'pending' | 'approved' | 'rejected' | 'not_required' =
        requiresRuntimeApproval ? 'pending' : 'not_required';
      const approvalBypassReason:
        | 'user_initiated'
        | 'session_auto_approve'
        | 'team_autopilot'
        | 'desktop_disabled'
        | 'internal_tool_metadata'
        | 'execute_tools_child_call'
        | null = requiresRuntimeApproval
        ? null
        : teamApproved ? 'team_autopilot'
        : hiddenToolCallRequested && !consumerMode
          ? 'internal_tool_metadata'
          : userInitiated
            ? 'user_initiated'
            : sessionAutoApprove
              ? 'session_auto_approve'
              : executeToolsChildCall
                ? 'execute_tools_child_call'
                : !enableDesktopApprovals
                  ? 'desktop_disabled'
                  : null;

      const pauseState = requestSessionId ? getSessionPauseState(requestSessionId) : null;
      // Only block tools when the user explicitly stopped the session (clicked stop button),
      // NOT when the session is in awaiting_user_message state (agent called respond_to_user).
      // awaiting_user_message is a normal state where the agent is waiting for user input,
      // not a user-initiated pause.
      const isPausedByUser = pauseState?.pausedByUser === true && pauseState.status === 'stopped';

      if (isPausedByUser && !userInitiated) {
        const stoppedResult: CallToolResult = {
          content: [
            {
              type: 'text',
              text: 'Tool execution was cancelled because the session was stopped.',
            },
          ],
          isError: false,
          _meta: {
            toolNotCompleted: true,
            sessionStopped: true,
          },
        };
        const stoppedResponse: JSONRPCResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          result: stoppedResult,
        };
        res.status(200).json(stoppedResponse);
        return;
      }

      if (taskRunWatch && requiresRuntimeApproval) return res.status(403).json({ error: 'This task-run watch requires an approved tool session' });
      if (requiresRuntimeApproval) {
        const approved = await requestToolExecutionApproval.call(this as unknown as ToolExecutionApprovalContext, {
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
          pendingToolStartEmitted,
          approvalStatusForMetadata,
          pendingToolExecutionIdFromApproval,
        });
        if (!approved) return;
        ({ pendingToolStartEmitted, pendingToolExecutionIdFromApproval, approvalStatusForMetadata } = approved);
      }

      if (taskRunWatch) return await taskRunWatch.streamEmployeeTaskRunStatus(req as RemoteAccessRequest, res, this.ports.storageManager, employeeId, args.taskId, args.runId);
      await dispatchEmployeeTool.call(this as unknown as ToolExecutionDispatchContext, {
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
      });
    } catch (error) {
      await respondToEmployeeToolExecutionError.call(this as unknown as ToolExecutionErrorContext, {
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
      });
    }
}
