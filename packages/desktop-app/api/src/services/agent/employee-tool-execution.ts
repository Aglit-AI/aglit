import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { executeToolCall } from '@aglit-ai/runtime-api/provider/tools';
import { createToolApprovalRequestLifetime } from './tool-approval-request-lifetime';
import { manualTodoActor } from '../chat/todo-manual-completion';
import { readTodoEditFollowUp } from '../chat/todo-edit-follow-up';
import { resolveAuthenticatedMessageAuthor } from '../chat/authenticated-message-author';
import { customerGuestConsoleReceipt } from '../sdk/customer-guest-console-principal';
import { isAuthenticatedLocalSdkRequest } from '../sdk/local-sdk-authorization';
import { getAuthenticatedRemoteChannel } from '../../middleware/remote-channel-principal';
import type { RemoteAccessRequest } from '../../middleware/remote-api-access-security-middleware';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { currentModelOwner } from '../provider/user-model-connections';
import { personalDeviceEnrollmentTeam } from '../remote/personal-device-enrollment';
import * as crypto from 'crypto';
import { Request, Response } from 'express';
import * as fs from 'fs';
import { container } from 'tsyringe';
import type { AglitToolRequestMeta, ToolId, ToolExecutionRecord } from '@aglit-ai/types';
import { isApprovalAssetInScope, readApprovalResource } from '@aglit-ai/types';
import { AgentConfig, AgentToolContext, CallToolResult, getToolSchema, isRetiredCustomTool, JSONRPCResponse, createToolPresentation } from '@aglit-ai/types';
import path from 'path';
import { PathManager } from '../../utils/path-manager';
import { readSessionConfig, updateSessionProfiles, updateSessionTitle } from '../chat/chat-history-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { getSessionAgentFilePath } from '../chat/session-agent-snapshot';
import { emitEventToSession, getSessionAutoApproveTools, getSessionPauseState, setSessionPendingApproval, setSessionTitle, wasSessionUserCancelled } from '../chat/chat-orchestrator-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { forwardTerminalRequestToOwner } from '../core/terminal/terminal-owner-routing';
import { ProviderTool } from '../tool/tool-provider-types';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { buildGeneratedToolInputError } from '../tool/tool-input-error';
import { normalizeCustomBrowserToolInput, validateGeneratedToolInput } from '../tool/tool-input-schema-validation';
import { TaskService } from '../task/task-service';
import { PausedToolService, PendingApprovalEntry } from '../../runtime/desktop-approvals';
import { hasCanonicalApprovalPreview, resolveSessionScopedApprovalImage } from './approval-image-policy';
import { captureApprovalNotificationWithDeadline, createApprovalNotificationPreview } from './approval-notification-preview';
import { ROOT_EMPLOYEE_ID } from './system/root-agent';
import { consumerToolApprovalMode, consumerToolRequiresApproval, shouldRequireRuntimeToolApproval } from '@aglit-ai/runtime-api/provider/approval-policy';
import { getEffectiveScopedToolExecutionEmployeeId } from '../../routers/remote-access-scoped-tool-execution';
import { buildApprovalRejectionFollowUpResult } from './tool-rejection-followup';
import { toolInputDeclaresProperty } from '../tool/tool-input-schema-property';
import type { EmployeeToolApprovalPolicy } from './employee-tool-approval-policy';
import type { EmployeeToolApprovals } from './employee-tool-approvals';
import { parseTaskCreationAudience } from '../task/task-creation-audience';
import { parsePrivateEmployeeTaskProject, REQUIRED_SYNCED_PROJECT_ARGUMENT } from '../devices/employee-task-project-binding';
import type { ReassignmentProject } from '../devices/task-reassignment-project';
import type { EmployeeToolHistory } from './employee-tool-history';
import type { EmployeeNotifications } from './employee-notifications';
import { SystemSettingsServiceLike, verboseLog, customToolPreviewDebugLog, normalizeToolIdentifier, normalizeOptionalString, resolveWebsiteFaviconUrl, splitToolPreviewPayloadMeta, sanitizeToolReasonText, normalizeApprovalPrompt, buildApprovalRequest } from './employee-tool-support';


async function isEnrolledEmployeeTaskSource(req: RemoteAccessRequest, storage: FileStorageManager) {
  if (
    getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' ||
    !req.encryptionKey ||
    !req.remoteSession?.signingPublicKey ||
    !req.remoteUser?.email
  ) return false;

  const deviceId = getLocalSessionDeviceId();
  const owner = await currentModelOwner(storage);
  const team = await personalDeviceEnrollmentTeam(storage, deviceId);
  if (!team ||
      owner.email.trim().toLowerCase() !== req.remoteUser.email.trim().toLowerCase() ||
      owner.email.trim().toLowerCase() !== team.account.trim().toLowerCase())
    return false;
  const signingKey = crypto.createPublicKey({
    key: Buffer.from(req.remoteSession.signingPublicKey, 'base64'),
    format: 'der',
    type: 'spki',
  }).export({ type: 'spki', format: 'pem' }).toString();
  const peers = team.computers.filter(peer => peer.publicKey === signingKey);
  return peers.length === 1 && peers[0].deviceId !== deviceId;
}

class DuplicateToolExecutionIdError extends Error {
  readonly code = 'DUPLICATE_TOOL_EXECUTION_ID';

  constructor(readonly toolExecutionId: string) {
    super(`Tool execution id already exists: ${toolExecutionId}`);
    this.name = 'DuplicateToolExecutionIdError';
  }
}

const TOOL_PERFORMANCE_LOG_MAX_BYTES = 8 * 1024 * 1024;

let toolPerformanceLogWrite: Promise<void> = Promise.resolve();


/** Tool name plus its action and caller, so tool time can be attributed (never argument values). */
const toolPerformanceLabel = (toolName: string, args: Record<string, any> | undefined): string => {
  const action = typeof args?.action === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(args.action) ? `.${args.action}` : '';
  return `${toolName}${action}${args?.__remoteAccess === true ? ' [remote]' : ''}`;
};

const appendToolPerformanceLog = (line: string): void => {
  toolPerformanceLogWrite = toolPerformanceLogWrite
    .catch(() => undefined)
    .then(async () => {
      const logDirectory = path.join(PathManager.getUserDataPath(), 'logs');
      const logPath = path.join(logDirectory, 'perf.log');
      const rotatedPath = `${logPath}.1`;
      await fs.promises.mkdir(logDirectory, { recursive: true });
      const size = await fs.promises
        .stat(logPath)
        .then(stat => stat.size)
        .catch(() => 0);
      if (size >= TOOL_PERFORMANCE_LOG_MAX_BYTES) {
        await fs.promises.rm(rotatedPath, { force: true }).catch(() => undefined);
        await fs.promises.rename(logPath, rotatedPath).catch(() => undefined);
      }
      await fs.promises.appendFile(logPath, line, 'utf8');
    })
    .catch(() => undefined);
};


const MAX_UNKNOWN_TOOL_LOG_LENGTH = 2000;

const safeStringifyForToolLog = (value: unknown, maxLength = MAX_UNKNOWN_TOOL_LOG_LENGTH) => {
  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized === 'string' && serialized.length > maxLength) {
      return `${serialized.slice(0, maxLength)}…`;
    }
    return serialized;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown';
    return `[unserializable: ${message}]`;
  }
};


const toolListIncludesIdentifier = (
  toolIds: readonly string[] | undefined,
  candidate: string | undefined | null
): boolean => {
  if (!Array.isArray(toolIds) || toolIds.length === 0) {
    return false;
  }
  const normalizedCandidate = normalizeToolIdentifier(candidate);
  if (!normalizedCandidate) {
    return false;
  }
  return toolIds.some(toolId => normalizeToolIdentifier(toolId) === normalizedCandidate);
};


const inferCustomToolIdFromBrowserTarget = (
  args: Record<string, any> | undefined,
  employeeId: string,
  sessionId: string | undefined
): string => {
  if (!args || !sessionId) {
    return '';
  }
  const rawTarget =
    (typeof args.windowId === 'string' ? args.windowId : '') ||
    (typeof args.tabId === 'string'
      ? args.tabId
      : typeof args.tabId === 'number' && Number.isFinite(args.tabId)
        ? String(Math.trunc(args.tabId))
        : '');
  const target = rawTarget.trim().toLowerCase();
  if (!target.startsWith('web-auto-')) {
    return '';
  }
  const runMarkerIndex = target.indexOf('--run-');
  const normalizedTarget = runMarkerIndex >= 0 ? target.slice(0, runMarkerIndex) : target;
  const normalizedAgent = employeeId.trim().toLowerCase();
  const normalizedSession = sessionId.trim().toLowerCase();
  const sessionSuffix = `-${normalizedAgent}-${normalizedSession}`;
  if (!normalizedTarget.endsWith(sessionSuffix)) {
    return '';
  }
  const middle = normalizedTarget
    .slice('web-auto-'.length, normalizedTarget.length - sessionSuffix.length)
    .trim();
  if (!middle) {
    return '';
  }
  return normalizeToolIdentifier(middle.replace(/-/g, '_'));
};


const MAX_APPROVAL_REQUEST_LENGTH = 240;


export const isConciseApprovalQuestion = (approvalRequest: unknown): boolean =>
  typeof approvalRequest === 'string' &&
  approvalRequest.trim().length > 0 &&
  approvalRequest.trim().length <= MAX_APPROVAL_REQUEST_LENGTH &&
  approvalRequest.trim().endsWith('?');


export const isExplicitHighRiskApprovalRequest = (
  riskScore: number | null,
  approvalRequest: unknown
): boolean => riskScore !== null && riskScore > 75 && isConciseApprovalQuestion(approvalRequest);


const MIN_TOOL_TIMEOUT_SECONDS = 1;

// Default to "infinite" for now. Some first-party tools (e.g. local image gen)
// can legitimately take minutes on consumer hardware, and the old default caused
// false failures + cascading retries (which can lead to OOM).
const DEFAULT_TOOL_TIMEOUT_SECONDS: number | null = null;


const parseDefaultToolTimeout = (raw?: string | null): number | null | undefined => {
  if (!raw || !raw.trim()) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'inf' || normalized === 'infinite' || normalized === 'infinity') {
    return null;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }
  return Math.round(parsed);
};


const parsedGlobalTimeout = parseDefaultToolTimeout(
  process.env.AGLIT_DEFAULT_TOOL_TIMEOUT_SECONDS ?? null
);

const GLOBAL_TOOL_TIMEOUT_SECONDS =
  parsedGlobalTimeout === undefined ? DEFAULT_TOOL_TIMEOUT_SECONDS : parsedGlobalTimeout;


class ToolExecutionCancelledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolExecutionCancelledError';
  }
}

const appendAglitProxyDebugLog = (event: string, payload: Record<string, unknown>) => {
  try {
    fs.appendFileSync(
      '/tmp/aglit-proxy-debug.log',
      `${new Date().toISOString()} ${event} ${JSON.stringify(payload)}\n`,
      'utf8'
    );
  } catch {}
};

interface EmployeeToolExecutionPorts {
  annotateLiveStreamToolStart: EmployeeToolHistory['annotateLiveStreamToolStart'];
  applyReasonRequirementToSystemPrompt: (agent: AgentConfig) => AgentConfig;
  applySchemaActionPresentation: EmployeeToolApprovalPolicy['applySchemaActionPresentation'];
  enrichExecuteToolsBatchPreviewArgs: EmployeeToolApprovalPolicy['enrichExecuteToolsBatchPreviewArgs'];
  enrichPendingApprovalPreviewArgs: EmployeeToolApprovalPolicy['enrichPendingApprovalPreviewArgs'];
  enrichPendingApprovalPreviewPayload: EmployeeToolApprovalPolicy['enrichPendingApprovalPreviewPayload'];
  ensureAlwaysEnabledTools: (agent: AgentConfig) => AgentConfig;
  extractToolReason: EmployeeToolApprovalPolicy['extractToolReason'];
  extractToolRiskScore: EmployeeToolApprovalPolicy['extractToolRiskScore'];
  formatApprovalNotificationToolArgs: EmployeeNotifications['formatApprovalNotificationToolArgs'];
  getAgent: (employeeId: string, options?: {
    skipReload?: boolean;
    skipProviderHydration?: boolean;
}) => Promise<AgentConfig | null>;
  getLiveStreamController: EmployeeToolHistory['getLiveStreamController'];
  getToolOperation: EmployeeToolApprovalPolicy['getToolOperation'];
  hydrateMissingExecuteToolsChildPreviews: EmployeeToolApprovalPolicy['hydrateMissingExecuteToolsChildPreviews'];
  hydrateRootAgentTools: (agent: AgentConfig, options?: {
    skipProviderHydration?: boolean;
}) => Promise<AgentConfig>;
  inferSessionIdFromToolArgs: EmployeeToolApprovalPolicy['inferSessionIdFromToolArgs'];
  isConsumerExecuteToolsApprovalExempt: EmployeeToolApprovalPolicy['isConsumerExecuteToolsApprovalExempt'];
  isExecuteToolsWrapperAction: EmployeeToolApprovalPolicy['isExecuteToolsWrapperAction'];
  isNeverApprovalToolAction: EmployeeToolApprovalPolicy['isNeverApprovalToolAction'];
  logPendingApproval: EmployeeToolHistory['logPendingApproval'];
  logToolExecution: EmployeeToolHistory['logToolExecution'];
  logToolExecutionStart: EmployeeToolHistory['logToolExecutionStart'];
  rejectPendingTool: EmployeeToolApprovals['rejectPendingTool'];
  reloadAgentsFromDiskIfStale: (reason: string) => Promise<void>;
  requireToolsProviderService: () => ToolsProviderService;
  resolveAutoExecuteSetting: EmployeeToolApprovalPolicy['resolveAutoExecuteSetting'];
  resolveIntelligentApprovalPolicyRequiresApproval: EmployeeToolApprovalPolicy['resolveIntelligentApprovalPolicyRequiresApproval'];
  resolvePendingApprovalStreamIdentity: EmployeeToolHistory['resolvePendingApprovalStreamIdentity'];
  resolveToolContextOverrides: EmployeeToolApprovalPolicy['resolveToolContextOverrides'];
  resolveToolReasonRequirement: EmployeeToolApprovalPolicy['resolveToolReasonRequirement'];
  sendToolApprovalPushNotification: EmployeeNotifications['sendToolApprovalPushNotification'];
  publishSessionStartedAttention: EmployeeNotifications['publishSessionStartedAttention'];
  shouldAutoApproveSessionScopedFileRead: EmployeeToolApprovalPolicy['shouldAutoApproveSessionScopedFileRead'];
  shouldHideToolExecutionFromConversation: EmployeeToolHistory['shouldHideToolExecutionFromConversation'];
  storageManager: FileStorageManager;
  syncRemoteSnapshotsAfterTool: EmployeeToolHistory['syncRemoteSnapshotsAfterTool'];
  systemSettingsService: SystemSettingsServiceLike | undefined;
  toolApprovalService: PausedToolService;
  toolRequiresApproval: EmployeeToolApprovalPolicy['toolRequiresApproval'];
}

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
    return riskScore !== null && riskScore > 75;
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
    
    
    const executeStart = Date.now();
    let toolExecutionIdForNonStreaming: string | null = null;
    let pendingToolExecutionIdFromApproval: string | null = null;
    let toolStartTimeMs = 0;
    let emitToolEventFn:
      | ((
          eventType: 'tool_start' | 'tool_complete' | 'tool_error',
          data: Record<string, unknown>
        ) => void)
      | null = null;
    let baseMetadataForNonStreaming: Record<string, unknown> | null = null;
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
    let persistToolExecutionForNonStreaming = true;

    // Extract _meta at function scope so it's accessible in catch block
    const _meta: AglitToolRequestMeta = (req.body as any)?._meta ?? {};
    const persistToolExecutionRequested = _meta.persistExecution !== false;
    persistToolExecutionForNonStreaming = persistToolExecutionRequested;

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
      if (!params.arguments || typeof params.arguments !== 'object') {
        params.arguments = args;
      }

      const sessionIdFromMeta = typeof _meta.sessionId === 'string' ? _meta.sessionId : undefined;
      const sessionIdFromParamsContext =
        typeof params?.context?.sessionId === 'string' ? params.context.sessionId : undefined;
      const sessionIdFromBodyContext =
        typeof (req.body as any)?.context?.sessionId === 'string'
          ? (req.body as any).context.sessionId
          : undefined;
      requestSessionId =
        sessionIdFromMeta || sessionIdFromParamsContext || sessionIdFromBodyContext;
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

      // Note: Cached intro audio fast path removed - now handled by avatar tool
      // which includes voice ID in cache key for proper voice setting support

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
        delete args.x_aglit_approval_request;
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
        normalizedToolRiskScore !== null &&
        normalizedToolRiskScore > 75 &&
        !isConciseApprovalQuestion(args.x_aglit_ai_approval_request)
      ) {
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32602,
            message:
              'x_aglit_ai_approval_request must be a concise question for tools with a risk score above 75',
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
      const normalizedToolAction =
        typeof args.action === 'string' ? args.action.trim().toLowerCase() : '';
      const isApprovalResolverTool =
        toolName === 'p1_approvals' ||
        (toolName === 'p1_system' &&
          (normalizedToolAction === 'approve' ||
            normalizedToolAction === 'reject' ||
            normalizedToolAction === 'list'));
      const executeToolsChildCall = _meta.executeToolsChildCall === true;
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
      const requiresRuntimeApproval = !delegatedCreate && shouldRequireRuntimeToolApproval({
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
      // One original call owns each decision. Do not chain another approval onto it.
      if (requiresRuntimeApproval && requestSessionId && !isApprovalResolverTool &&
          this.ports.toolApprovalService.listPendingApprovalsForSession(requestSessionId).length > 0) {
        res.status(409).json({ jsonrpc: '2.0', id: req.body.id || null,
          error: { code: -32000, message: 'Another tool is awaiting approval in this chat.' } });
        return;
      }
      let approvalStatusForMetadata: 'pending' | 'approved' | 'rejected' | 'not_required' =
        requiresRuntimeApproval ? 'pending' : 'not_required';
      const approvalBypassReason:
        | 'user_initiated'
        | 'session_auto_approve'
        | 'desktop_disabled'
        | 'internal_tool_metadata'
        | 'execute_tools_child_call'
        | null = requiresRuntimeApproval
        ? null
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
      if (requiresRuntimeApproval) {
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
          (typeof args.x_aglit_ai_approval_request === 'string'
            ? args.x_aglit_ai_approval_request.trim() || null
            : null) ??
          (typeof args.x_aglit_approval_request === 'string'
            ? args.x_aglit_approval_request.trim() || null
            : null);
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
      }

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

      toolExecutionIdForNonStreaming =
        pendingToolExecutionIdFromApproval ??
        effectiveRequestedToolExecutionId ??
        crypto.randomUUID();
      toolStartTimeMs = Date.now();
      const preExecMs = toolStartTimeMs - executeStart;
      // Log ALL tool timings to file for debugging (async to not block)
      const perfLog = `[${new Date().toISOString()}] ${toolPerformanceLabel(toolName, args)}: preExec=${preExecMs}ms\n`;
      appendToolPerformanceLog(perfLog);
      const toolExecutionId = toolExecutionIdForNonStreaming;
      const toolStartIso = new Date(toolStartTimeMs).toISOString();
      const hideToolExecutionFromConversation = this.ports.shouldHideToolExecutionFromConversation(
        _meta,
        toolName,
        args,
        sessionPath
      );
      const persistToolExecution = persistToolExecutionRequested;
      persistToolExecutionForNonStreaming = persistToolExecution;
      const toolSource = _meta?.source === 'user' && !isAuthenticatedLocalSdkRequest(req) &&
        (getAuthenticatedRemoteChannel(req)?.kind === 'viewer' || Boolean(customerGuestConsoleReceipt(req)))
        ? 'user' : 'automation';
      const userHidden = toolSource === 'user' && req.body?.context?.userHidden === true;
      const userAuthor = toolSource === 'user' && !userHidden &&
        getAuthenticatedRemoteChannel(req)?.kind === 'viewer'
        ? await resolveAuthenticatedMessageAuthor(this.ports.storageManager, (req as RemoteAccessRequest).remoteUser?.email)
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
      };
      baseMetadataForNonStreaming = baseMetadata;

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
      emitToolEventFn = emitToolEvent;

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

      // Reject before allocating a timer: a stopped request never enters the
      // execution cleanup below.
      if (!isStoppedSessionResumeControl) {
        this.throwIfSessionStopped(
          requestSessionId,
          'Tool execution cancelled due to session stop'
        );
      }
      if (persistToolExecution && !hideToolExecutionFromConversation && requestSessionId &&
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
        if (!isStoppedSessionResumeControl) {
          this.throwIfSessionStopped(
            requestSessionId,
            'Tool execution cancelled due to session stop'
          );
        }

        // Use cached session config (already read at start of this request)
        const sessionConfig = cachedSessionConfig;
        let systemVisionProvider: string | undefined;
        let systemVisionModel: string | null | undefined;
        if (this.ports.systemSettingsService) {
          try {
            const settings = await this.ports.systemSettingsService.getSettings();
            systemVisionProvider =
              typeof settings.providerSettings?.visionProvider === 'string'
                ? settings.providerSettings.visionProvider
                : undefined;
            systemVisionModel =
              typeof settings.providerSettings?.visionModel === 'string' ||
              settings.providerSettings?.visionModel === null
                ? (settings.providerSettings?.visionModel ?? undefined)
                : undefined;
          } catch {
            systemVisionProvider = undefined;
            systemVisionModel = undefined;
          }
        }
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
          visionProvider:
            typeof resolvedProviderSettings?.visionProvider === 'string'
              ? (resolvedProviderSettings.visionProvider as any)
              : systemVisionProvider,
          visionModel:
            typeof resolvedProviderSettings?.visionModel === 'string' ||
            resolvedProviderSettings?.visionModel === null
              ? (resolvedProviderSettings.visionModel as any)
              : systemVisionModel,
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
        if (abortSignal?.aborted) throw abortSignal.reason ?? new ToolExecutionCancelledError('Tool execution cancelled');
        const executionPromise = toolsProviderService.executeTool(
          toolName, // Use toolName which is the full tool ID
          cleanedArgs,
          executionContext
        );
        const executionResult = await executionPromise;
        const execMs = Date.now() - toolStartTimeMs;
        // Log tool execution time to file (async to not block)
        appendToolPerformanceLog(
          `[${new Date().toISOString()}] ${toolPerformanceLabel(toolName, args)}: exec=${execMs}ms, total=${Date.now() - executeStart}ms\n`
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

      // Extract displayName from result._meta if available (e.g., p1_custom returns the actual tool name)
      const resultMeta = result && typeof result === 'object' && (result as any)._meta;
      const resolvedDisplayName =
        resultMeta && typeof resultMeta.displayName === 'string' && resultMeta.displayName.trim()
          ? resultMeta.displayName.trim()
          : toolDisplayName;

      const toolDurationMs = Date.now() - toolStartTimeMs;
      console.log(
        `[ToolLatency] tool_complete session=${requestSessionId ?? 'unknown'} tool=${toolName} durationMs=${toolDurationMs} toolExecutionId=${toolExecutionId}`
      );
      emitToolEvent('tool_complete', {
        id: toolExecutionId,
        toolName,
        displayName: resolvedDisplayName,
        arguments: args,
        result,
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
        void this.ports.syncRemoteSnapshotsAfterTool(employeeId, requestSessionId, toolName, result)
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
          mcpResult,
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
      res.json(response);
    } catch (error: any) {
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
          baseMetadataForNonStreaming
            ? (baseMetadataForNonStreaming.displayName as string | null | undefined)
            : null
        ) ??
        normalizeOptionalString(tool?.displayName) ??
        toolName;
      const toolMetadataForErrorLog =
        baseMetadataForNonStreaming && typeof baseMetadataForNonStreaming === 'object'
          ? ({ ...baseMetadataForNonStreaming } as Record<string, unknown>)
          : undefined;

      const toolExecutionId = toolExecutionIdForNonStreaming;
      if (
        persistToolExecutionForNonStreaming &&
        requestSessionId &&
        toolExecutionId &&
        emitToolEventFn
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
            baseMetadataForNonStreaming
              ? (baseMetadataForNonStreaming.displayName as string | null | undefined)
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
            durationMs: toolStartTimeMs > 0 ? Date.now() - toolStartTimeMs : undefined,
            ...(baseMetadataForNonStreaming ?? {}),
            isExecuting: false,
          },
        };

        emitToolEventFn('tool_complete', errorPayload);
        emitToolEventFn('tool_error', {
          ...errorPayload,
          error: errorMessage,
        });
      }

      if (persistToolExecutionForNonStreaming && sessionPath && toolExecutionIdForNonStreaming) {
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
          toolExecutionId: toolExecutionIdForNonStreaming,
          message: errorMessage,
          displayName:
            normalizeOptionalString(
              baseMetadataForNonStreaming
                ? (baseMetadataForNonStreaming.displayName as string | null | undefined)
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
