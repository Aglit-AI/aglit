import { customerGuestConsoleReceipt } from '../sdk/customer-guest-console-principal';
import { assertCustomerModelSelection } from '../provider/customer-model-catalog';
import { resolveCanonicalRootAgent } from './canonical-root-agent';
import { resolveSessionToolSnapshot } from '../chat/managed-session-tools';
import { isAuthenticatedLocalSdkRequest } from '../sdk/local-sdk-authorization';
import { resolveInheritedAgentTools } from './agent-tool-inheritance';
import { projectTaskAssignmentPresentation } from '../chat/task-assignment-presentation';
import {
  getAuthenticatedEmployeeTaskDelegation,
  getAuthenticatedEmployeeCapacity,
  getAuthenticatedEmployeeTaskDiscovery,
} from '../../middleware/employee-task-principal';
import * as crypto from 'crypto';
import { Request, Response } from 'express';
import * as fs from 'fs';
import { container, delay, inject, singleton } from 'tsyringe';

import type {
  AglitToolRequestMeta,
  ToolApprovalMode,
  ToolId,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  AgentAsset,
  AgentConfig,
  AgentToolContext,
  AgentVersion,
  AgentVersionDelta,
  AgentVersionHistory,
  ALWAYS_ENABLED_TOOL_IDS,
  CallToolResult,
  CARTESIA_VOICE_AGENT_VOICE_IDS,
  DEFAULT_TTS_MODEL,
  DEFAULT_TTS_PROVIDER,
  DEFAULT_TTS_VOICE,
  getToolSchema,
  JSONRPCResponse,
  normalizeProviderInput,
  createToolPresentation,
  resolveProviderModelSelection,
  SessionSecuritySnapshot,
  VersionChange,
} from '@aglit-ai/types';
import path from 'path';
import { PathManager } from '../../utils/path-manager';
import {
  readSessionConfig,
  updateSessionProfiles,
  updateSessionTitle,
} from '../chat/chat-history-service';
import { resolveSessionPath } from '../chat/session-path-resolver';
import {
  getSessionAgentFilePath,
  persistSessionAgentSnapshot,
} from '../chat/session-agent-snapshot';
import { writeSessionConfigFile } from '../chat/session-config-utils';
import {
  clearSessionTerminalState,
  isSessionPersistentlyTerminal,
} from '../chat/session-lifecycle-state-service';
import { stampDeferredToolSoftTimeout } from '../tool/deferred-tool-execution-hints';
import { buildDeferredPendingReceipt } from '../tool/deferred-tool-result-contract';
import { appendSessionTimelineEntry, ensureSessionTimeline } from '../chat/session-timeline-log';
import { PendingUserMessageService } from '../chat/pending-user-message-service';
import {
  clearUserCancelledFlag,
  clearFinalizedFlag,
  emitEventToSession,
  getActiveProviderInvocations,
  getSessionAutoApproveTools,
  getSessionPauseState,
  setSessionPendingApproval,
  setSessionTitle,
  wasSessionClarificationRequested,
  wasSessionFinalized,
  wasSessionUserCancelled,
} from '../chat/chat-orchestrator-service';
import { BackgroundExecutionManager } from '../core/background-execution-manager';
import { FileStorageManager } from '../core/file-storage-manager';
import { forwardTerminalRequestToOwner } from '../core/terminal/terminal-owner-routing';
import { SessionManager } from '../core/session-manager';
import { normalizeToolName, ProviderTool, type ToolExecutionContext } from '../tool/tool-provider-types';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { buildGeneratedToolInputError } from '../tool/tool-input-error';
import {
  normalizeCustomBrowserToolInput,
  validateGeneratedToolInput,
} from '../tool/tool-input-schema-validation';
import { TaskService } from '../task/task-service';
import { requireBiometricToolApproval } from '../tool/first-party-providers/system/tools/biometric-approval';
import { validateToolInputArgs } from '../tool/first-party-providers/system/tools/execute-tools';
import type { AgentLearningService } from './agent-learning-service';
import { PausedToolService, PendingApprovalEntry } from './paused-tool-service';

import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { BrowserProfileService } from '../profile/browser-profile-service';
import { DesktopAppProfileService } from '../profile/desktop-app-profile-service';
import { PushNotificationService } from '../remote/push-notification-service';
import {
  resolveNotificationSessionScope,
  type NotificationSessionScope,
} from '../remote/notification-session-scope';
import {
  getManagedResourcesSnapshot,
  getManagedWorkspaceAgent,
  isManagedAgentId,
} from '../workspace/workspace-service';
import { LocalToolsProviderService } from '../tool/local-tools-provider-service';
import type {
  PersistedStreamSnapshot,
  RemoteAccessService,
  StreamSnapshotUpdates,
} from '../remote/remote-access-service';
import { UserInformationService } from '../user/user-information-service';
import { SystemSettings } from '../system-settings-service';

type SystemSettingsServiceLike = {
  getSettings(): Promise<SystemSettings>;
  getToolApprovalMode(): Promise<ToolApprovalMode>;
  isBiometricToolApprovalEnabled(): Promise<boolean>;
};

class DuplicateToolExecutionIdError extends Error {
  readonly code = 'DUPLICATE_TOOL_EXECUTION_ID';

  constructor(readonly toolExecutionId: string) {
    super(`Tool execution id already exists: ${toolExecutionId}`);
    this.name = 'DuplicateToolExecutionIdError';
  }
}
import {
  ApprovalIntentClassifier,
  type ApprovalIntentClassification,
} from '../voice/approval-intent-classifier';
import { DefaultAgentService } from './default-agent-service';
import {
  hasCanonicalApprovalPreview,
  resolveSessionScopedApprovalImage,
} from './approval-image-policy';
import {
  captureApprovalNotificationWithDeadline,
  createApprovalNotificationPreview,
} from './approval-notification-preview';
import { resolveEnterpriseAgentDisplayName } from './enterprise-agent-display-name';
import { ROOT_AGENT_ID } from './system/root-agent';
import { consumerToolApprovalMode, consumerToolRequiresApproval } from './consumer-tool-approval';
import { getEffectiveScopedToolExecutionAgentId } from '../../routers/remote-access-scoped-tool-execution';
import { addGlobalSkillsToAgent } from '../skills/global-skills-service';
import { shouldRequireRuntimeToolApproval } from './approval-runtime-policy';
import {
  buildApprovalRejectionFollowUpMessage,
  buildApprovalRejectionFollowUpResult,
} from './tool-rejection-followup';
import {
  applyAlwaysAllowedActionsForTool,
  normalizeAllowedActions,
  resolveAllowedActionsFromToolContexts,
} from '../../utils/tool-action-allowlist';
import { scopeManagerChatHistory } from '../../utils/manager-chat-history-scope';
import { ACTION_PRESENTATION_EXTENSION } from '../../utils/tool-schema-os-filter';
import { sanitizeToolResponseForStorage } from '../../utils/sanitize-tool-response';
import { getAppIconBase64 } from '../core/window/window-management-service';
import {
  ensureSessionReadLink,
  inferMimeTypeFromPath,
  persistFilePreviewAsset,
} from '../tool/first-party-providers/file/file-tool-service';
import { toolInputDeclaresProperty } from '../tool/tool-input-schema-property';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;
const DEBUG_REJECTION_REASON = process.env.AGLIT_DEBUG_REJECTION_REASON === '1';
const DEBUG_CUSTOM_TOOL_PREVIEW = process.env.AGLIT_DEBUG_CUSTOM_TOOL_PREVIEW === '1';
const TOOL_PERFORMANCE_LOG_MAX_BYTES = 8 * 1024 * 1024;
let toolPerformanceLogWrite: Promise<void> = Promise.resolve();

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

const customToolPreviewDebugLog = (...args: unknown[]): void => {
  if (!DEBUG_CUSTOM_TOOL_PREVIEW) {
    return;
  }
  console.warn('[CustomToolPreviewDebug][AgentManagement]', ...args);
};

const MAX_UNKNOWN_TOOL_LOG_LENGTH = 2000;
const TOOL_ID_APPROVAL_PATTERN = /\b(p1_[a-z0-9_]+)\b/gi;
const NEVER_APPROVAL_TOOL_IDS = new Set(['p1_todo']);
const DISABLED_AGENT_TOOL_IDS = new Set<ToolId>();
function resolveCanonicalAgentName(
  agentId: string | undefined,
  agentName: string | undefined
): string | undefined {
  const enterpriseDisplayName = resolveEnterpriseAgentDisplayName(agentId);
  if (enterpriseDisplayName) {
    return enterpriseDisplayName;
  }
  if (typeof agentName !== 'string') {
    return undefined;
  }
  const trimmedName = agentName.trim();
  return trimmedName.length > 0 ? trimmedName : undefined;
}

const NEVER_APPROVAL_SYSTEM_ACTIONS = new Set([
  'speak',
  'wait',
  'request_clarification',
  'respond_to_user',
  'request_user_input',
  'set_chat_title',
  'view_action_input_schema',
  'view_tool_result',
  'list_tools',
  'list_tool_names',
]);
type LocalCodingProvider = 'codex' | 'claude';
const LOCAL_CODING_PROVIDER_ACTION_LABELS: Record<LocalCodingProvider, string> = {
  codex: 'Codex',
  claude: 'Claude',
};
const LOCAL_CODING_PROVIDER_APP_ICONS: Record<LocalCodingProvider, string> = {
  codex: '/openai-favicon.png',
  claude: '/claude.png',
};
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

const normalizeToolIdentifier = (value: string | undefined | null): string => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return '';
  }
  const lowered = trimmed.toLowerCase();
  const resolverSegments = lowered.split('__').filter(Boolean);
  const resolverCandidate =
    resolverSegments.length > 0 ? resolverSegments[resolverSegments.length - 1] : lowered;
  const direct = normalizeToolName(resolverCandidate);
  const suffix = resolverCandidate.includes(':')
    ? normalizeToolName(resolverCandidate.split(':').pop() || '')
    : '';
  return suffix || direct;
};

const normalizeOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeBaseAgentId = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const extractAgentSessionFromPath = (
  candidatePath: string
): { agentId: string; sessionId: string; sessionRoot: string } | null => {
  const trimmed = candidatePath.trim();
  if (!trimmed) {
    return null;
  }
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  const agentsIndex = parts.findIndex(
    (part, index) =>
      part.toLowerCase() === 'agents' && parts[index + 2]?.toLowerCase() === 'sessions'
  );
  if (agentsIndex < 0) {
    return null;
  }
  const agentId = parts[agentsIndex + 1];
  const sessionId = parts[agentsIndex + 3];
  if (!agentId || !sessionId) {
    return null;
  }
  const sessionRootParts = parts.slice(0, agentsIndex + 4);
  const hasWindowsDrivePrefix = /^[a-z]:$/i.test(sessionRootParts[0] || '');
  const hasUnixAbsolutePrefix = trimmed.startsWith('/');
  const hasWindowsUncPrefix = trimmed.startsWith('\\\\');

  let sessionRoot = sessionRootParts.join(path.sep);
  if (hasWindowsUncPrefix) {
    sessionRoot = `\\\\${sessionRoot}`;
  } else if (!hasWindowsDrivePrefix && hasUnixAbsolutePrefix) {
    sessionRoot = `${path.sep}${sessionRoot}`;
  }

  return {
    agentId,
    sessionId,
    sessionRoot: path.resolve(sessionRoot),
  };
};

const resolveWebsiteFaviconUrl = (website: string | null | undefined): string | null => {
  const normalizedWebsite = normalizeOptionalString(website);
  if (!normalizedWebsite) {
    return null;
  }
  const withScheme = /^[a-z]+:\/\//i.test(normalizedWebsite)
    ? normalizedWebsite
    : `https://${normalizedWebsite}`;
  try {
    const url = new URL(withScheme);
    const domain = url.hostname.trim().toLowerCase();
    if (!domain) {
      return null;
    }
    return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${domain}`)}`;
  } catch {
    return null;
  }
};

const normalizeLocalCodingProvider = (value: unknown): LocalCodingProvider | null => {
  const normalized = normalizeOptionalString(value)?.toLowerCase();
  if (normalized === 'codex' || normalized === 'claude') {
    return normalized;
  }
  return null;
};

type ToolActionPresentationOverride = {
  displayName?: string;
  actionLabel?: string;
  appIcon?: string;
  appId?: string;
  resolvedToolId?: string;
  desktopAppleBundleId?: string;
  approvalPolicy?: IntelligentApprovalPolicy;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

type IntelligentApprovalPolicy = 'read_only' | 'reversible' | 'sensitive';

const coerceIntelligentApprovalPolicy = (value: unknown): IntelligentApprovalPolicy | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase().replace(/-/g, '_');
  if (normalized === 'read_only' || normalized === 'readonly') {
    return 'read_only';
  }
  if (normalized === 'reversible' || normalized === 'safe_reversible') {
    return 'reversible';
  }
  if (
    normalized === 'sensitive' ||
    normalized === 'requires_approval' ||
    normalized === 'approval_required'
  ) {
    return 'sensitive';
  }
  return null;
};

const splitToolPreviewPayloadMeta = (
  value: unknown
): {
  previewPayload: Record<string, unknown> | null;
  argsPatch: Record<string, unknown> | null;
} => {
  if (!isRecord(value)) {
    return { previewPayload: null, argsPatch: null };
  }

  const previewPayload = isRecord(value.previewPayload)
    ? (value.previewPayload as Record<string, unknown>)
    : isRecord(value.preview)
      ? (value.preview as Record<string, unknown>)
      : null;
  const argsPatchEntries = Object.entries(value).filter(
    ([key]) => key !== 'previewPayload' && key !== 'preview'
  );
  if (argsPatchEntries.length === 0) {
    return { previewPayload, argsPatch: null };
  }
  return {
    previewPayload,
    argsPatch: Object.fromEntries(argsPatchEntries),
  };
};

const getCaseInsensitiveRecordValue = (
  record: Record<string, unknown>,
  key: string
): unknown | null => {
  const normalizedKey = key.trim().toLowerCase();
  if (!normalizedKey) {
    return null;
  }
  for (const [entryKey, entryValue] of Object.entries(record)) {
    if (entryKey.trim().toLowerCase() === normalizedKey) {
      return entryValue;
    }
  }
  return null;
};

const coerceActionPresentationOverride = (
  value: unknown
): ToolActionPresentationOverride | null => {
  if (!isRecord(value)) {
    return null;
  }
  const displayName = normalizeOptionalString(value.displayName);
  const actionLabel = normalizeOptionalString(value.actionLabel);
  const appIcon = normalizeOptionalString(value.appIcon);
  const appId = normalizeOptionalString(value.appId);
  const resolvedToolId = normalizeOptionalString(value.resolvedToolId);
  const desktopAppleBundleId = normalizeOptionalString(value.desktopAppleBundleId);
  const approvalPolicy =
    coerceIntelligentApprovalPolicy(value.approvalPolicy) ??
    coerceIntelligentApprovalPolicy(value.x_aglit_ai_approval_policy);
  if (
    !displayName &&
    !actionLabel &&
    !appIcon &&
    !appId &&
    !resolvedToolId &&
    !desktopAppleBundleId &&
    !approvalPolicy
  ) {
    return null;
  }
  return {
    ...(displayName ? { displayName } : {}),
    ...(actionLabel ? { actionLabel } : {}),
    ...(appIcon ? { appIcon } : {}),
    ...(appId ? { appId } : {}),
    ...(resolvedToolId ? { resolvedToolId } : {}),
    ...(desktopAppleBundleId ? { desktopAppleBundleId } : {}),
    ...(approvalPolicy ? { approvalPolicy } : {}),
  };
};

const getPhotosActionPresentation = (
  args: Record<string, any>,
  platform: NodeJS.Platform
): ToolActionPresentationOverride | null => {
  const normalizedToolName = 'p1_photos';
  const action = normalizeOptionalString(args.action);
  if (!action) {
    return null;
  }

  const inputSchema = getToolSchema(normalizedToolName)?.inputSchema as
    | Record<string, unknown>
    | undefined;
  if (!isRecord(inputSchema)) {
    return null;
  }

  const properties = isRecord(inputSchema.properties) ? inputSchema.properties : null;
  const actionSchema =
    properties && isRecord(properties.action)
      ? (properties.action as Record<string, unknown>)
      : null;
  if (!actionSchema) {
    return null;
  }

  const presentationMapRaw = actionSchema[ACTION_PRESENTATION_EXTENSION];
  if (!isRecord(presentationMapRaw)) {
    return null;
  }

  const actionEntry = getCaseInsensitiveRecordValue(presentationMapRaw, action);
  if (!actionEntry) {
    return null;
  }

  const platformKey = platform.toLowerCase();
  if (isRecord(actionEntry)) {
    const platformEntry =
      getCaseInsensitiveRecordValue(actionEntry, platformKey) ??
      getCaseInsensitiveRecordValue(actionEntry, 'default') ??
      getCaseInsensitiveRecordValue(actionEntry, 'all');
    if (platformEntry && isRecord(platformEntry)) {
      return coerceActionPresentationOverride(platformEntry);
    }
    return coerceActionPresentationOverride(actionEntry);
  }

  return null;
};

const getActionPresentationFromInputSchema = (
  inputSchema: Record<string, unknown> | undefined,
  args: Record<string, any>,
  platform: NodeJS.Platform
): ToolActionPresentationOverride | null => {
  const action = normalizeOptionalString(args.action);
  if (!action) {
    return null;
  }

  if (!isRecord(inputSchema)) {
    return null;
  }

  const properties = isRecord(inputSchema.properties) ? inputSchema.properties : null;
  const actionSchema =
    properties && isRecord(properties.action)
      ? (properties.action as Record<string, unknown>)
      : null;
  if (!actionSchema) {
    return null;
  }

  const presentationMapRaw = actionSchema[ACTION_PRESENTATION_EXTENSION];
  if (!isRecord(presentationMapRaw)) {
    return null;
  }

  let actionEntry = getCaseInsensitiveRecordValue(presentationMapRaw, action);
  if (!actionEntry) {
    const normalizedAction = action.trim().toLowerCase();
    for (const entry of Object.values(presentationMapRaw)) {
      if (!isRecord(entry)) {
        continue;
      }
      const canonicalAction = normalizeOptionalString(entry.canonicalAction)?.toLowerCase();
      if (canonicalAction && canonicalAction === normalizedAction) {
        actionEntry = entry;
        break;
      }
    }
  }
  if (!actionEntry) {
    return null;
  }

  const platformKey = platform.toLowerCase();
  if (isRecord(actionEntry)) {
    const platformEntry =
      getCaseInsensitiveRecordValue(actionEntry, platformKey) ??
      getCaseInsensitiveRecordValue(actionEntry, 'default') ??
      getCaseInsensitiveRecordValue(actionEntry, 'all');
    if (platformEntry && isRecord(platformEntry)) {
      return coerceActionPresentationOverride(platformEntry);
    }
    return coerceActionPresentationOverride(actionEntry);
  }

  return null;
};

const getGenericActionPresentation = (
  toolName: string,
  args: Record<string, any>,
  platform: NodeJS.Platform
): ToolActionPresentationOverride | null => {
  const inputSchema = getToolSchema(toolName)?.inputSchema as Record<string, unknown> | undefined;
  return getActionPresentationFromInputSchema(inputSchema, args, platform);
};

const getCodeActionPresentation = (
  args: Record<string, any>
): ToolActionPresentationOverride | null => {
  const action = normalizeOptionalString(args.action)?.toLowerCase();
  if (action && action !== 'launch' && action !== 'run' && action !== 'start') {
    return null;
  }

  const provider = normalizeLocalCodingProvider(args.provider);
  const providerLabel = provider ? LOCAL_CODING_PROVIDER_ACTION_LABELS[provider] : null;
  const appIcon = provider ? LOCAL_CODING_PROVIDER_APP_ICONS[provider] : undefined;

  return {
    displayName: 'Code',
    resolvedToolId: 'p1_code',
    actionLabel: providerLabel ? `Launch ${providerLabel} CLI` : 'Launch CLI',
    ...(provider ? { appId: provider } : {}),
    ...(appIcon ? { appIcon } : {}),
  };
};

const getSchemaActionPresentation = (
  toolName: string,
  args: Record<string, any>,
  platform: NodeJS.Platform
): ToolActionPresentationOverride | null => {
  if (toolName === 'p1_code') {
    return getCodeActionPresentation(args);
  }
  if (toolName === 'p1_photos') {
    return getPhotosActionPresentation(args, platform);
  }
  return getGenericActionPresentation(toolName, args, platform);
};

const getDefaultToolPresentation = async (
  toolName: string
): Promise<ToolActionPresentationOverride | null> => {
  if (toolName !== 'p1_photos') {
    return null;
  }

  const appId = process.platform === 'win32' ? 'Microsoft.Windows.Photos' : 'com.apple.Photos';
  let appIcon: string | undefined;
  try {
    appIcon = normalizeOptionalString(await getAppIconBase64(appId)) ?? undefined;
  } catch {
    appIcon = undefined;
  }

  return {
    displayName: 'Photos',
    resolvedToolId: 'p1_photos',
    ...(appIcon ? { appIcon } : {}),
    appId,
    ...(process.platform === 'darwin' ? { desktopAppleBundleId: appId } : {}),
  };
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
  agentId: string,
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
  const normalizedAgent = agentId.trim().toLowerCase();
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

const replaceToolIdsInText = (value: string, fallbackLabel?: string): string => {
  if (!value) {
    return value;
  }
  return value.replace(TOOL_ID_APPROVAL_PATTERN, match => {
    const key = match.toLowerCase();
    return getToolSchema(key)?.displayName?.trim() || fallbackLabel || match;
  });
};

const sanitizeToolReasonText = (value?: string | null, fallbackLabel?: string): string | null => {
  if (!value || typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = replaceToolIdsInText(trimmed, fallbackLabel).trim();
  return normalized.length > 0 ? normalized : null;
};

const getRequiredSchemaFields = (schema: unknown): string[] => {
  if (!schema || typeof schema !== 'object') {
    return [];
  }
  const required = (schema as { required?: unknown }).required;
  if (!Array.isArray(required)) {
    return [];
  }
  return required
    .filter((field): field is string => typeof field === 'string' && field.trim().length > 0)
    .map(field => field.trim());
};

const isMissingRequiredValue = (value: unknown): boolean => {
  if (value === undefined || value === null) {
    return true;
  }
  if (typeof value === 'string') {
    return value.trim().length === 0;
  }
  return false;
};

const MAX_APPROVAL_REQUEST_LENGTH = 240;

const normalizeApprovalPrompt = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }
  const cleaned = trimmed.replace(/[.!?…]+$/u, '').trim();
  if (!cleaned) {
    return '';
  }
  return `${cleaned}?`;
};

export const isConciseApprovalQuestion = (approvalRequest: unknown): boolean =>
  typeof approvalRequest === 'string' &&
  approvalRequest.trim().length > 0 &&
  approvalRequest.trim().length <= MAX_APPROVAL_REQUEST_LENGTH &&
  approvalRequest.trim().endsWith('?');

export const buildApprovalRequest = (params: {
  provided?: string | null;
  displayName?: string;
  toolReason?: string | null;
}): string => {
  const fallbackLabel = params.displayName?.trim() || undefined;
  const provided = sanitizeToolReasonText(params.provided, fallbackLabel);
  if (provided) {
    return normalizeApprovalPrompt(provided);
  }

  const reason = sanitizeToolReasonText(params.toolReason, fallbackLabel);
  if (reason) {
    return normalizeApprovalPrompt(reason);
  }

  return '';
};

export const isExplicitHighRiskApprovalRequest = (
  riskScore: number | null,
  approvalRequest: unknown
): boolean => riskScore !== null && riskScore > 75 && isConciseApprovalQuestion(approvalRequest);

const buildManagedOriginKey = (slug: unknown, resourceId: unknown): string | null => {
  if (typeof slug !== 'string' || typeof resourceId !== 'string') {
    return null;
  }
  const normalizedSlug = slug.trim().toLowerCase();
  const normalizedResourceId = resourceId.trim();
  if (!normalizedSlug || !normalizedResourceId) {
    return null;
  }
  return `${normalizedSlug}:${normalizedResourceId}`;
};

const deriveManagedSlugFromImportSource = (sourceUrl: unknown): string | null => {
  if (typeof sourceUrl !== 'string') {
    return null;
  }
  const trimmed = sourceUrl.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('package:')) {
    const packageName = trimmed.slice('package:'.length).trim();
    if (!packageName) {
      return null;
    }
    const segments = packageName.split('/').filter(Boolean);
    return segments.length > 0 ? segments[segments.length - 1].toLowerCase() : null;
  }
  try {
    const parsed = new URL(trimmed);
    const slug = parsed.searchParams.get('slug');
    return slug && slug.trim().length > 0 ? slug.trim().toLowerCase() : null;
  } catch {
    return null;
  }
};

const getManagedOriginKeyFromAgent = (agent: AgentConfig | null | undefined): string | null => {
  if (!agent || typeof agent !== 'object') {
    return null;
  }

  const managedSource = (agent as any)?.managedSource as Record<string, unknown> | undefined;
  const managedOriginKey = buildManagedOriginKey(managedSource?.slug, managedSource?.resourceId);
  if (managedOriginKey) {
    return managedOriginKey;
  }

  const importSource = (agent as any)?.importSource as Record<string, unknown> | undefined;
  const importAgentId =
    typeof importSource?.agentId === 'string' ? importSource.agentId.trim() : '';
  const importSlug = deriveManagedSlugFromImportSource(importSource?.sourceUrl);
  return buildManagedOriginKey(importSlug, importAgentId);
};

const getManagedOriginKeyFromManagedEntry = (entry: {
  id: string;
  agent: AgentConfig;
  source?: { slug?: string | null };
}): string | null => {
  const importSource = (entry.agent as any)?.importSource as Record<string, unknown> | undefined;
  const originalAgentId = typeof importSource?.agentId === 'string' ? importSource.agentId : '';
  return (
    buildManagedOriginKey(entry.source?.slug, originalAgentId) ||
    buildManagedOriginKey(entry.source?.slug, entry.id) ||
    getManagedOriginKeyFromAgent(entry.agent)
  );
};

const canonicalizeManagedAgentLookupId = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const legacyScopedMatch = /^ws_[a-z0-9]+-(.+)$/i.exec(trimmed);
  return (legacyScopedMatch?.[1] || trimmed).trim() || null;
};

const managedAgentMatchesLookupId = (
  entry: { id: string; agent: AgentConfig },
  requestedAgentId: string
): boolean => {
  const requestedCanonical = canonicalizeManagedAgentLookupId(requestedAgentId);
  if (!requestedCanonical) {
    return false;
  }

  const importSource = (entry.agent as any)?.importSource as Record<string, unknown> | undefined;
  const managedSource = (entry.agent as any)?.managedSource as Record<string, unknown> | undefined;
  const candidates = [
    entry.id,
    entry.agent.id,
    typeof importSource?.agentId === 'string' ? importSource.agentId : null,
    typeof managedSource?.resourceId === 'string' ? managedSource.resourceId : null,
  ];

  return candidates.some(
    candidate => canonicalizeManagedAgentLookupId(candidate) === requestedCanonical
  );
};

const isPersistedManagedPackageAgent = (agent: AgentConfig | null | undefined): boolean =>
  Boolean(getManagedOriginKeyFromAgent(agent));

const mergeManagedAgentWithPersistedState = (
  managedAgent: AgentConfig,
  persistedAgent: AgentConfig
): AgentConfig => {
  const preservedFields = [
    'remoteMcpEnabled',
    'remotePublicChatEnabled',
    'remotePublicChatDomain',
    'remotePublicChatUrl',
    'remoteAccessPublicKey',
  ] as const;

  const persistedRecord = persistedAgent as unknown as Record<string, unknown>;
  const preserved: Record<string, unknown> = {};
  for (const field of preservedFields) {
    if (persistedRecord[field] !== undefined) {
      preserved[field] = persistedRecord[field];
    }
  }

  return {
    ...managedAgent,
    ...(preserved as Partial<AgentConfig>),
    id: managedAgent.id,
  };
};

// Terminal stream context helpers (moved from stream-snapshot-service)
interface TerminalStreamContext {
  streamId: string;
  title: string;
  metadata: Record<string, unknown>;
}

const resolveTerminalStreamContext = (
  _sessionId: string,
  payloadData: any
): TerminalStreamContext | null => {
  if (!payloadData) return null;

  const rawMetadata =
    payloadData.metadata && typeof payloadData.metadata === 'object'
      ? { ...(payloadData.metadata as Record<string, unknown>) }
      : {};

  const metaRecord =
    payloadData._meta && typeof payloadData._meta === 'object'
      ? (payloadData._meta as Record<string, unknown>)
      : null;

  const resultRecord =
    payloadData.result && typeof payloadData.result === 'object'
      ? (payloadData.result as Record<string, unknown>)
      : null;

  const resultMetaRecord =
    resultRecord && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;

  const resultMetadataRecord =
    resultRecord && typeof resultRecord.metadata === 'object'
      ? (resultRecord.metadata as Record<string, unknown>)
      : null;

  const metadataSources: Record<string, unknown>[] = [rawMetadata];
  if (metaRecord) metadataSources.push(metaRecord);
  if (resultMetaRecord) metadataSources.push(resultMetaRecord);
  if (resultMetadataRecord) metadataSources.push(resultMetadataRecord);

  const toolName = typeof payloadData.toolName === 'string' ? payloadData.toolName : null;
  const normalizedToolName = (toolName ?? '').toLowerCase();
  const explicitTerminalId =
    typeof payloadData.terminalSessionId === 'string' ? payloadData.terminalSessionId.trim() : '';
  const metadataTerminalId =
    typeof rawMetadata.terminalSessionId === 'string'
      ? (rawMetadata.terminalSessionId as string).trim()
      : '';

  let terminalSessionId = explicitTerminalId || metadataTerminalId;

  const terminalRecords: Record<string, unknown>[] = [];
  const collectTerminalMetadata = (record: Record<string, unknown>) => {
    const candidate =
      record && typeof record.terminal === 'object'
        ? (record.terminal as Record<string, unknown>)
        : null;
    if (candidate) terminalRecords.push(candidate);

    const alternative =
      record && typeof record.terminalMetadata === 'object'
        ? (record.terminalMetadata as Record<string, unknown>)
        : null;
    if (alternative) terminalRecords.push(alternative);

    const candidateSessionId =
      typeof record.windowId === 'string' && record.windowId.trim().length > 0
        ? record.windowId.trim()
        : typeof record.terminalSessionId === 'string' && record.terminalSessionId.trim().length > 0
          ? record.terminalSessionId.trim()
          : typeof record.sessionId === 'string' && record.sessionId.trim().length > 0
            ? record.sessionId.trim()
            : undefined;
    if (candidateSessionId && !terminalSessionId) {
      terminalSessionId = candidateSessionId;
    }
  };

  metadataSources.forEach(source => collectTerminalMetadata(source));

  terminalRecords.forEach(record => {
    const candidateSessionId =
      typeof record.windowId === 'string' && record.windowId.trim().length > 0
        ? record.windowId.trim()
        : typeof record.terminalSessionId === 'string' && record.terminalSessionId.trim().length > 0
          ? record.terminalSessionId.trim()
          : typeof record.sessionId === 'string' && record.sessionId.trim().length > 0
            ? record.sessionId.trim()
            : undefined;
    if (candidateSessionId && !terminalSessionId) {
      terminalSessionId = candidateSessionId;
    }
  });

  const looksLikeTerminal =
    !!terminalSessionId ||
    terminalRecords.length > 0 ||
    normalizedToolName.includes('terminal') ||
    metadataSources.some(source => source.isTerminal === true || source.isTerminal === 'true');

  if (!looksLikeTerminal || !terminalSessionId || terminalSessionId.trim().length === 0) {
    return null;
  }

  const streamId = terminalSessionId.trim();

  const title =
    (typeof rawMetadata.terminalTitle === 'string' && rawMetadata.terminalTitle.trim()) ||
    (typeof rawMetadata.terminalProfileName === 'string' &&
      rawMetadata.terminalProfileName.trim()) ||
    (typeof rawMetadata.title === 'string' && rawMetadata.title.trim()) ||
    'Terminal';

  const metadata: Record<string, unknown> = {};

  const mergeMetadata = (source: Record<string, unknown>) => {
    Object.entries(source).forEach(([key, value]) => {
      if (key === 'terminal' && value && typeof value === 'object') {
        const existingTerminal =
          metadata.terminal && typeof metadata.terminal === 'object'
            ? (metadata.terminal as Record<string, unknown>)
            : {};
        metadata.terminal = { ...existingTerminal, ...(value as Record<string, unknown>) };
        return;
      }
      if (metadata[key] === undefined) {
        metadata[key] = value;
      }
    });
  };

  metadataSources.forEach(source => mergeMetadata(source));
  terminalRecords.forEach(record => mergeMetadata({ terminal: record }));

  metadata.streamSubtype = metadata.streamSubtype ?? 'terminal_log';
  if (terminalSessionId) {
    metadata.terminalSessionId = terminalSessionId;
  }
  metadata.terminalStreamId = streamId;
  metadata.isTerminalStream = true;
  if (typeof metadata.source !== 'string') metadata.source = 'terminal';
  if (typeof metadata.provider !== 'string') metadata.provider = 'terminal';

  return { streamId, title, metadata };
};

const extractTerminalText = (payloadData: any): string | null => {
  if (!payloadData) return null;

  if (typeof payloadData?.result === 'string') return payloadData.result;

  if (Array.isArray(payloadData?.result)) {
    return payloadData.result
      .map((item: any) => (item && typeof item.text === 'string' ? item.text : null))
      .filter(Boolean)
      .join('\n');
  }

  if (payloadData?.result && typeof payloadData.result === 'object') {
    const raw = payloadData.result as Record<string, any>;
    if (Array.isArray(raw.content)) {
      return raw.content
        .map((item: any) => (item && typeof item.text === 'string' ? item.text : null))
        .filter(Boolean)
        .join('\n');
    }
    if (typeof raw.output === 'string') return raw.output;
    if (typeof raw.stdout === 'string') return raw.stdout;
  }

  if (typeof payloadData?.error === 'string') return payloadData.error;

  return null;
};

const MIN_TOOL_TIMEOUT_SECONDS = 1;
const MAX_TOOL_TIMEOUT_SECONDS = Number.POSITIVE_INFINITY;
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

// Keep a finite response soft-timeout enabled so long-running tools can return
// a deferred status instead of stalling the turn indefinitely.
const DEFAULT_TOOL_RESPONSE_SOFT_TIMEOUT_SECONDS = 10;
const parseResponseSoftTimeoutSeconds = (raw?: string | null): number | undefined => {
  if (!raw || !raw.trim()) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }
  return Math.round(parsed);
};
const parsedSoftToolResponseTimeout = parseResponseSoftTimeoutSeconds(
  process.env.AGLIT_DEFAULT_TOOL_RESPONSE_TIMEOUT_SECONDS ?? null
);
const GLOBAL_TOOL_RESPONSE_SOFT_TIMEOUT_SECONDS =
  parsedSoftToolResponseTimeout ?? DEFAULT_TOOL_RESPONSE_SOFT_TIMEOUT_SECONDS;

// Recovery timeout for deferred tool executions (those that already exceeded soft-timeout and
// continued in background). Kept scoped to quick-turn custom invokes to avoid impacting
// intentionally long-running tools.
const DEFAULT_DEFERRED_TOOL_RECOVERY_TIMEOUT_SECONDS = 45;
const parseDeferredRecoveryTimeoutSeconds = (raw?: string | null): number | undefined => {
  if (!raw || !raw.trim()) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }
  return Math.round(parsed);
};
const parsedDeferredRecoveryTimeout = parseDeferredRecoveryTimeoutSeconds(
  process.env.AGLIT_DEFERRED_TOOL_RECOVERY_TIMEOUT_SECONDS ?? null
);
const DEFERRED_TOOL_RECOVERY_TIMEOUT_SECONDS =
  parsedDeferredRecoveryTimeout ?? DEFAULT_DEFERRED_TOOL_RECOVERY_TIMEOUT_SECONDS;
// Proof-backed todo completion performs a nested semantic review. The reviewer can legitimately
// outlive the ordinary first-party recovery budget (especially on a cold provider start), but it
// must still remain bounded so an actually stuck review cannot retain its provider generation.
const DEFAULT_COMPLETION_PROOF_DEFERRED_RECOVERY_TIMEOUT_SECONDS = 5 * 60;
const parsedCompletionProofDeferredRecoveryTimeout = parseDeferredRecoveryTimeoutSeconds(
  process.env.AGLIT_COMPLETION_PROOF_DEFERRED_RECOVERY_TIMEOUT_SECONDS ?? null
);
const COMPLETION_PROOF_DEFERRED_RECOVERY_TIMEOUT_SECONDS =
  parsedCompletionProofDeferredRecoveryTimeout ??
  DEFAULT_COMPLETION_PROOF_DEFERRED_RECOVERY_TIMEOUT_SECONDS;
const DEFAULT_WEB_CUSTOM_TOOL_RESPONSE_SOFT_TIMEOUT_MS = 8_000;
const DEFAULT_WEB_DEFERRED_RECOVERY_TIMEOUT_MS = 75_000;
const MAX_WEB_DEFERRED_RECOVERY_TIMEOUT_MS = 105_000;

class ToolExecutionCancelledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolExecutionCancelledError';
  }
}

/**
 * Fields in providerSettings that should ALWAYS come from packaged defaults for root-agent.
 * These are not user-customizable and will be reset on app updates.
 * Add new packaged-only fields here to ensure they're preserved during agent updates.
 */
const ROOT_AGENT_PACKAGED_PROVIDER_FIELDS = ['ttsVoice', 'ttsSpeed', 'ttsProvider'] as const;

/**
 * Fields in providerSettings that should be DELETED from root-agent stored settings.
 * The root-agent should always inherit chatProvider/chatModel from system settings,
 * never storing its own override. This prevents stale provider settings from persisting.
 */
const ROOT_AGENT_SYSTEM_INHERITED_FIELDS = ['chatProvider', 'chatModel'] as const;
const ROOT_AGENT_SYNC_CHECK_INTERVAL_MS = 2000;

function isAutomaticSessionResumptionDisabled(): boolean {
  const raw = process.env.AGLIT_DISABLE_TASK_RESUMPTION?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

// Cache for resolved agent configs to avoid redundant hydration
// during session init → stream request sequence (30 second TTL)
const AGENT_CONFIG_CACHE_TTL_MS = 30000;
interface CachedResolvedAgent {
  config: AgentConfig;
  cachedAt: number;
}
let resolvedAgentCache = new Map<string, CachedResolvedAgent>();

/**
 * Clear the resolved agent cache so fresh agent configs are loaded after HMR.
 */
export function clearResolvedAgentCache(): void {
  const count = resolvedAgentCache.size;
  // Replacing the map also prevents pending hydration from restoring old entries.
  resolvedAgentCache = new Map();
  console.log(`[AgentManagement] Cleared resolved agent cache (${count} entries)`);
}

export const isSuccessfulFinalizationToolResult = (result: unknown): boolean => {
  if (!result || typeof result !== 'object') {
    return true;
  }
  const resultRecord = result as Record<string, unknown>;
  if (resultRecord.isError === true) {
    return false;
  }
  const meta =
    resultRecord._meta && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;
  return !(
    meta?.agentToolError === true ||
    (typeof meta?.error === 'string' && meta.error.trim().length > 0)
  );
};

@singleton()
export class AgentManagementService {
  // Object-local provenance: serialized caller fields cannot authorize a custom action.
  private readonly customInvokeApprovalHints = new WeakMap<object, {
    readOnly: boolean;
    approvalPolicy: IntelligentApprovalPolicy | null;
  }>();
  private userCreatedAgents: Map<string, AgentConfig> = new Map();
  private ephemeralAgents: Map<string, { agent: AgentConfig; expiresAt?: number }> = new Map();
  private agentVersions: Map<string, AgentVersionHistory> = new Map();
  private backgroundManager: BackgroundExecutionManager;
  private sseResponseRegistry: Map<string, Response> = new Map();
  private toolExecutionFileMap: Map<string, string> = new Map();
  private activeToolExecutions: Map<string, Map<string, AbortController>> = new Map();
  private agentsReloadInFlight: Promise<void> | null = null;
  private rootAgentSyncInFlight: Promise<void> | null = null;
  private systemAgentsSyncInFlight: Promise<void> | null = null;
  private lastAgentsReloadAt = 0;
  private lastRootAgentSyncCheckAt = 0;
  private rootBaseFingerprint = '';
  private lastSystemAgentsSyncCheckAt = 0;
  private deferredAutoContinueRequests = new Map<
    string,
    { agentId: string; sessionId: string; sessionPath: string; resumeMessage: string }
  >();
  // Cache to track sessions that have been initialized this process - avoids redundant file I/O
  private initializedSessions: Set<string> = new Set();
  private userInformationService?: UserInformationService;
  private pushNotificationService?: PushNotificationService;
  private liveStreamControllerService: LiveStreamControllerService | null;
  private approvalIntentClassifier: ApprovalIntentClassifier;
  constructor(
    private toolsProviderService: ToolsProviderService | null,
    @inject(delay(() => LocalToolsProviderService))
    private localToolsProviderService: LocalToolsProviderService | null,
    @inject('StorageManager') private storageManager: FileStorageManager,
    private toolApprovalService: PausedToolService,
    @inject('LiveStreamControllerService') liveStreamController?: LiveStreamControllerService,
    @inject('RemoteAccessService') private remoteAccessService?: RemoteAccessService,
    @inject(delay(() => SessionManager)) private sessionManager?: SessionManager,
    @inject('SystemSettingsService')
    private systemSettingsService?: SystemSettingsServiceLike,
    @inject('AgentLearningService')
    private agentLearningService?: AgentLearningService
  ) {
    // Initialize background execution manager
    this.backgroundManager = new BackgroundExecutionManager({
      defaultTimeout: 300000, // 5 minutes default for agent tools
      maxConcurrentExecutions: 10, // Allow more concurrent operations for agents
      cleanupInterval: 600000, // 10 minutes cleanup interval
    });
    this.liveStreamControllerService = liveStreamController ?? null;
    this.approvalIntentClassifier = new ApprovalIntentClassifier(this.toolsProviderService);
    this.resolvePendingApprovalFromUserMessage =
      this.resolvePendingApprovalFromUserMessage.bind(this);

    // Note: initializeAsync() must be called explicitly after construction
  }

  public setUserInformationService(service: UserInformationService): void {
    this.userInformationService = service;
  }

  public setPushNotificationService(service: PushNotificationService): void {
    this.pushNotificationService = service;
  }

  public setAgentLearningService(service: AgentLearningService): void {
    this.agentLearningService = service;
  }

  private resolveNotificationSessionScope(
    agentId: string,
    sessionId: string
  ): NotificationSessionScope {
    return resolveNotificationSessionScope(this.storageManager, agentId, sessionId);
  }

  private async resolveNotificationRecipientEmails(
    agentId: string,
    sessionId: string
  ): Promise<string[]> {
    const scope = this.resolveNotificationSessionScope(agentId, sessionId);
    if (
      Array.isArray(scope.allowedNotificationRecipientEmails) &&
      scope.allowedNotificationRecipientEmails.length > 0
    ) {
      return scope.allowedNotificationRecipientEmails;
    }

    // Local owner sessions created before notification-recipient metadata was
    // persisted still have an authenticated public API identity. Target only
    // that authenticated owner; never infer a recipient from route/session IDs.
    const currentUserEmail = (await this.getCurrentUserEmail())?.trim().toLowerCase();
    return currentUserEmail ? [currentUserEmail] : [];
  }

  private async resolveNotificationAgentName(
    agentId: string,
    fallbackName: string | undefined,
    options?: { sessionId?: string }
  ): Promise<string | undefined> {
    const { resolveWorkspaceScope } = await import('../tool/first-party-providers/system/tools/workspace-scope');
    const { workspaceId } = await resolveWorkspaceScope(this.storageManager, {});
    if (!workspaceId) {
      return (await this.getAgent(agentId))?.name?.trim() || fallbackName;
    }

    // Progress emitters need not carry a display name. Resolve the actual scoped
    // employee before considering primary-assistant branding or caller snapshots.
    const scopedAgent = await getManagedWorkspaceAgent(this.storageManager, workspaceId, agentId);
    if (scopedAgent?.name?.trim()) return scopedAgent.name.trim();

    const snapshot = await this.getManagedSnapshotSafely(
      `resolveNotificationAgentName:${agentId}:${workspaceId}`
    );
    const reference = snapshot.references.find(entry => entry.id === workspaceId);
    const primaryAssistantAgentId = reference?.primaryAssistantAgentId?.trim();
    const primaryAssistantName = reference?.primaryAssistantName?.trim();

    if (
      primaryAssistantName &&
      (agentId === ROOT_AGENT_ID || agentId === primaryAssistantAgentId)
    ) {
      return primaryAssistantName;
    }
    return fallbackName;
  }

  private async resolveNotificationTaskContext(sessionId: string): Promise<{
    taskId?: string;
    taskName?: string;
    taskTicketId?: string;
    assignedAgentId?: string;
    isRecurring?: boolean;
  }> {
    try {
      const task = await container.resolve(TaskService).resolveTaskBySessionId(sessionId);
      if (!task) return {};
      const taskRecord = task as typeof task & { ticketId?: string };
      const assignedAgentId =
        typeof task.sequence?.tool?.config?.agentId === 'string'
          ? task.sequence.tool.config.agentId.trim() || undefined
          : undefined;
      const isRecurring = Array.isArray(task.trigger)
        ? task.trigger.some(trigger => {
            const record = trigger as unknown as { type?: string; frequency?: string };
            return record.type === 'time' && record.frequency !== 'once';
          })
        : false;
      return {
        taskId: typeof task.id === 'string' ? task.id.trim() || undefined : undefined,
        taskName: typeof task.name === 'string' ? task.name.trim() || undefined : undefined,
        taskTicketId:
          typeof taskRecord.ticketId === 'string'
            ? taskRecord.ticketId.trim() || undefined
            : undefined,
        assignedAgentId,
        isRecurring,
      };
    } catch (error) {
      console.warn('[AgentManagementService] Failed to resolve notification task context:', error);
      return {};
    }
  }

  private resolveNotificationSessionOwner(sessionId: string): {
    agentId?: string;
    agentName?: string;
  } {
    try {
      const sessionPath = resolveSessionPath(this.storageManager, { sessionId });
      const readObject = (fileName: string): Record<string, unknown> => {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(sessionPath, fileName), 'utf-8'));
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
        } catch {
          return {};
        }
      };
      const sessionConfig = readObject('session-config.json');
      const agentSnapshot = readObject('agent.json');
      return {
        agentId:
          normalizeOptionalString(sessionConfig.agentId) ??
          normalizeOptionalString(agentSnapshot.agentId) ??
          normalizeOptionalString(agentSnapshot.id) ??
          undefined,
        agentName:
          normalizeOptionalString(sessionConfig.agentName) ??
          normalizeOptionalString(agentSnapshot.agentName) ??
          normalizeOptionalString(agentSnapshot.name) ??
          undefined,
      };
    } catch {
      return {};
    }
  }

  private formatApprovalNotificationToolArgs(
    resolvedToolId: string,
    args: Record<string, unknown>
  ): string | undefined {
    const normalizedToolId = resolvedToolId.trim().toLowerCase();
    const action = normalizeOptionalString(args.action);
    if (normalizedToolId.includes('terminal')) {
      const command = normalizeOptionalString(args.text) ?? normalizeOptionalString(args.command);
      if (command) {
        return `${action ? `Action: ${action} — ` : ''}Command: ${command}`;
      }
    }
    return action ? `Action: ${action}` : undefined;
  }

  private getToolApprovalService(): PausedToolService | null {
    if (this.toolApprovalService) {
      return this.toolApprovalService;
    }

    try {
      const resolved = container.resolve(PausedToolService);
      if (resolved) {
        this.toolApprovalService = resolved;
        return resolved;
      }
    } catch {
      // Fall through to the string token used by the bootstrap path.
    }

    try {
      const resolved = container.resolve<PausedToolService>('PausedToolService');
      if (resolved) {
        this.toolApprovalService = resolved;
        return resolved;
      }
    } catch {
      // The caller can continue without approval-resolution behavior.
    }

    return null;
  }

  private async getCustomToolActionPresentationFromSchema(params: {
    normalizedToolName: string;
    args: Record<string, any>;
  }): Promise<ToolActionPresentationOverride | null> {
    const toolsProvider = this.toolsProviderService;
    if (!toolsProvider) {
      return null;
    }

    const candidates: Array<{ toolId: string; actionArgs: Record<string, any> }> = [];
    if (params.normalizedToolName === 'p1_custom') {
      const customToolId = normalizeOptionalString(params.args?.x_aglit_tool_name);
      const payload = isRecord(params.args?.payload)
        ? (params.args.payload as Record<string, any>)
        : null;
      if (customToolId && payload) {
        candidates.push({ toolId: customToolId, actionArgs: payload });
      }
    } else if (params.normalizedToolName.startsWith('custom_')) {
      candidates.push({ toolId: params.normalizedToolName, actionArgs: params.args });
    }

    for (const candidate of candidates) {
      try {
        const customTool = await toolsProvider.findTool(candidate.toolId);
        if (!customTool) {
          continue;
        }
        const inputSchema = isRecord(customTool.inputSchema)
          ? (customTool.inputSchema as Record<string, unknown>)
          : undefined;
        const presentation = getActionPresentationFromInputSchema(
          inputSchema,
          candidate.actionArgs,
          process.platform
        );
        if (!presentation) {
          continue;
        }

        const displayName =
          presentation.displayName ??
          normalizeOptionalString(customTool.displayName) ??
          normalizeOptionalString(customTool.name) ??
          undefined;
        const resolvedToolId =
          presentation.resolvedToolId ??
          normalizeOptionalString(customTool.name) ??
          normalizeOptionalString(customTool.id) ??
          candidate.toolId;
        const appIcon =
          presentation.appIcon ??
          normalizeOptionalString((customTool as { appIcon?: string }).appIcon);
        const appId =
          presentation.appId ?? normalizeOptionalString((customTool as { appId?: string }).appId);

        return {
          ...presentation,
          ...(displayName ? { displayName } : {}),
          ...(resolvedToolId ? { resolvedToolId } : {}),
          ...(appIcon ? { appIcon } : {}),
          ...(appId ? { appId } : {}),
        };
      } catch {
        // Best-effort presentation fallback from custom tool schema.
      }
    }

    return null;
  }

  private async applySchemaActionPresentation(params: {
    toolName: string;
    args: Record<string, any>;
    displayName: string;
    resolvedToolId: string;
    appIcon: string | null;
  }): Promise<{
    displayName: string;
    resolvedToolId: string;
    appIcon: string | null;
    actionLabel: string | null;
    appId: string | null;
    desktopAppleBundleId: string | null;
  }> {
    const normalizedToolName = normalizeToolIdentifier(params.toolName);
    const actionPresentation = getSchemaActionPresentation(
      normalizedToolName,
      params.args,
      process.platform
    );
    const customSchemaPresentation =
      actionPresentation ??
      (await this.getCustomToolActionPresentationFromSchema({
        normalizedToolName,
        args: params.args,
      }));
    const fallbackPresentation =
      customSchemaPresentation ?? (await getDefaultToolPresentation(normalizedToolName));
    if (!fallbackPresentation) {
      return {
        displayName: params.displayName,
        resolvedToolId: params.resolvedToolId,
        appIcon: params.appIcon,
        actionLabel: null,
        appId: null,
        desktopAppleBundleId: null,
      };
    }

    let appIcon = params.appIcon;
    if (!appIcon && fallbackPresentation.appIcon) {
      appIcon = fallbackPresentation.appIcon;
    }
    if (!appIcon && fallbackPresentation.appId) {
      try {
        appIcon = normalizeOptionalString(await getAppIconBase64(fallbackPresentation.appId));
      } catch {
        // Best-effort icon lookup; retain null if unavailable.
      }
    }

    return {
      displayName: fallbackPresentation.displayName ?? params.displayName,
      resolvedToolId: fallbackPresentation.resolvedToolId ?? params.resolvedToolId,
      appIcon,
      actionLabel: fallbackPresentation.actionLabel ?? null,
      appId: fallbackPresentation.appId ?? null,
      desktopAppleBundleId: fallbackPresentation.desktopAppleBundleId ?? null,
    };
  }

  private async applySystemModel(agent: AgentConfig): Promise<AgentConfig> {
    // Historical persisted records may carry the retired selector. Never expose it.
    agent = { ...agent };
    delete (agent as AgentConfig & Record<string, unknown>)['harness'];
    if ((agent.providerSettings?.chatProvider as string | undefined) === 'hermes') {
      agent.providerSettings = { ...agent.providerSettings, chatProvider: 'codex' };
    }
    const hasExplicitModel =
      typeof agent.providerSettings?.chatModel === 'string' &&
      agent.providerSettings.chatModel.trim().length > 0 &&
      agent.providerSettings.chatModel.trim().toLowerCase() !== 'system';

    if (!hasExplicitModel && this.systemSettingsService) {
      try {
        const settings = await this.systemSettingsService.getSettings();
        const systemProvider = normalizeProviderInput(
          typeof settings.providerSettings?.chatProvider === 'string'
            ? settings.providerSettings.chatProvider
            : typeof agent.providerSettings?.chatProvider === 'string'
              ? agent.providerSettings.chatProvider
              : undefined
        );
        const configuredModel =
          typeof settings.providerSettings?.chatModel === 'string' &&
          settings.providerSettings.chatModel.trim().length > 0
            ? settings.providerSettings.chatModel.trim()
            : null;
        const defaultModel = resolveProviderModelSelection(systemProvider, configuredModel);
        if (defaultModel) {
          return {
            ...agent,
            providerSettings: {
              ...(agent.providerSettings ?? {}),
              chatModel: defaultModel,
            },
          };
        }
      } catch (error) {
        console.warn(
          '⚠️ [AgentManagement] Failed to apply default model from system settings:',
          error instanceof Error ? error.message : error
        );
      }
    }

    return agent;
  }

  private normalizeTimeoutSeconds(value: unknown): number | null | undefined {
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

  private resolveToolTimeoutMillis(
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

  private isApprovalGatedToolCall(toolArgs?: Record<string, any> | null): boolean {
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
    const riskScore = this.extractToolRiskScore(toolArgs);
    return riskScore !== null && riskScore > 75;
  }

  private shouldBypassToolResponseSoftTimeout(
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

  private resolveToolResponseSoftTimeoutMillis(
    toolId?: string,
    toolArgs?: Record<string, any> | null,
    _options?: {
      userInitiated?: boolean;
      source?: string | null;
    }
  ): number | null {
    if (this.shouldBypassToolResponseSoftTimeout(toolId, toolArgs)) {
      return null;
    }

    const action = typeof toolArgs?.action === 'string' ? toolArgs.action.trim() : null;
    if (toolId === 'p1_file' && action === 'image_to_text') {
      // OCR can pay a one-time vision-worker cold start cost; avoid premature deferred responses.
      return Math.max(Math.max(1, GLOBAL_TOOL_RESPONSE_SOFT_TIMEOUT_SECONDS), 45) * 1000;
    }
    if (toolId === 'p1_custom' && action === 'invoke') {
      const targetToolId =
        typeof toolArgs?.x_aglit_tool_name === 'string' ? toolArgs.x_aglit_tool_name.trim() : '';

      if (/^custom_web_/i.test(targetToolId)) {
        // Keep web custom tools responsive: return deferred status quickly and let the
        // background execution continue while the agent polls/checks progress.
        return DEFAULT_WEB_CUSTOM_TOOL_RESPONSE_SOFT_TIMEOUT_MS;
      }
    }

    return Math.max(1, GLOBAL_TOOL_RESPONSE_SOFT_TIMEOUT_SECONDS) * 1000;
  }

  private resolveDeferredToolRecoveryTimeoutMillis(
    toolId: string,
    toolArgs: Record<string, any> | null | undefined,
    toolTimeoutMs: number | null,
    responseSoftTimeoutMs: number
  ): number | null {
    // If a hard timeout is already configured, recovery should align with the remaining hard-timeout budget.
    if (toolTimeoutMs !== null) {
      const remaining = toolTimeoutMs - responseSoftTimeoutMs;
      return remaining > 0 ? remaining : 1000;
    }

    // Typing duration is agent-controlled. Each extension request has its own
    // transport deadline, and the session can still cancel the active execution.
    if (toolId === 'p1_browser' && toolArgs?.action === 'type_text') {
      return null;
    }

    // Cold Windows native control and focus perform fresh identity observations
    // before the harness action. The ordinary 45-second recovery can cancel the
    // first browser call and discard its REPL bindings before it finishes.
    // Retain a finite budget, explicit hard limits and normal cancellation.
    if (process.platform === 'win32' && ['execute','capture','focus'].includes(toolArgs?.action) &&
      (toolId === 'p1_codex_browser' || toolId === 'p1_codex_computer')) {
      return 180_000;
    }

    // A deferred execution must always have a bounded recovery path. The provider-facing
    // response has already returned at this point, so leaving the execution registered forever
    // strands retired runtime generations and retains the tool/provider resources they own.
    // Explicitly long-running custom tools are handled below. Proof-backed todo completion gets
    // a larger, still-bounded budget because it waits on a nested semantic reviewer; other
    // first-party actions keep the ordinary recovery budget.
    if (toolId !== 'p1_custom') {
      const action = typeof toolArgs?.action === 'string' ? toolArgs.action.trim() : '';
      if (
        toolId === 'p1_todo' &&
        action === 'mark_done' &&
        toolArgs?.proof &&
        typeof toolArgs.proof === 'object'
      ) {
        return Math.max(5_000, COMPLETION_PROOF_DEFERRED_RECOVERY_TIMEOUT_SECONDS * 1000);
      }
      return Math.max(5_000, DEFERRED_TOOL_RECOVERY_TIMEOUT_SECONDS * 1000);
    }
    const action = typeof toolArgs?.action === 'string' ? toolArgs.action.trim() : '';
    if (action !== 'invoke') {
      return null;
    }

    const targetToolId =
      typeof toolArgs?.x_aglit_tool_name === 'string' ? toolArgs.x_aglit_tool_name : '';
    const payload =
      toolArgs?.payload && typeof toolArgs.payload === 'object'
        ? (toolArgs.payload as Record<string, unknown>)
        : null;

    const parsePositiveNumber = (value: unknown): number | null => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        return null;
      }
      return value;
    };

    const explicitLongTimeoutMs =
      parsePositiveNumber(toolArgs?.timeoutMs) ??
      parsePositiveNumber(payload?.timeoutMs) ??
      parsePositiveNumber(payload?.generationTimeoutMs) ??
      parsePositiveNumber(payload?.downloadResultTimeoutMs) ??
      parsePositiveNumber(payload?.resultWaitMs) ??
      parsePositiveNumber(payload?.maxWaitMs);
    if (explicitLongTimeoutMs !== null && explicitLongTimeoutMs >= 120_000) {
      if (/^custom_web_/i.test(targetToolId)) {
        return Math.min(
          MAX_WEB_DEFERRED_RECOVERY_TIMEOUT_MS,
          Math.max(DEFAULT_WEB_DEFERRED_RECOVERY_TIMEOUT_MS, explicitLongTimeoutMs + 15_000)
        );
      }
      return null;
    }

    if (/^custom_web_/i.test(targetToolId)) {
      return DEFAULT_WEB_DEFERRED_RECOVERY_TIMEOUT_MS;
    }

    return Math.max(5_000, DEFERRED_TOOL_RECOVERY_TIMEOUT_SECONDS * 1000);
  }

  private buildToolUseSessionAssetPath(
    agentId: string,
    sessionId: string | undefined,
    sessionPath: string | undefined,
    absoluteToolFilePath: string | null
  ): string | null {
    if (!sessionId || !sessionPath || !absoluteToolFilePath) {
      return null;
    }

    if (!absoluteToolFilePath.startsWith(sessionPath)) {
      return null;
    }

    const relativePath = path.relative(sessionPath, absoluteToolFilePath);
    if (!relativePath || relativePath.startsWith('..')) {
      return null;
    }

    const encodedRelativePath = relativePath
      .split(path.sep)
      .filter(Boolean)
      .map(segment => encodeURIComponent(segment))
      .join('/');

    if (!encodedRelativePath) {
      return null;
    }

    const agentSessionSuffix = path.join('agents', agentId, 'sessions', sessionId);
    const normalizedSessionPath = path.normalize(sessionPath);
    const isAgentScopedSession = normalizedSessionPath.endsWith(agentSessionSuffix);
    return isAgentScopedSession
      ? `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/${encodedRelativePath}`
      : `/session-assets/sessions/${encodeURIComponent(sessionId)}/${encodedRelativePath}`;
  }

  private normalizeAgentAssets(assets?: AgentAsset[] | null): AgentAsset[] {
    if (!Array.isArray(assets)) {
      return [];
    }

    const seenIds = new Set<string>();
    const normalized: AgentAsset[] = [];

    for (const entry of assets) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }

      const id = typeof entry.id === 'string' ? entry.id.trim() : '';
      const label = typeof entry.label === 'string' ? entry.label.trim() : '';
      const uri = typeof entry.uri === 'string' ? entry.uri.trim() : '';
      const type = entry.type === 'url' ? 'url' : entry.type === 'file' ? 'file' : null;

      if (!id || !label || !uri || !type) {
        continue;
      }

      if (seenIds.has(id)) {
        continue;
      }
      seenIds.add(id);

      const description =
        typeof entry.description === 'string' ? entry.description.trim() : undefined;

      normalized.push({
        id,
        label,
        type,
        uri,
        ...(description ? { description } : {}),
      });
    }

    return normalized;
  }

  setToolsProviderService(service: ToolsProviderService): void {
    this.toolsProviderService = service;
  }

  private requireToolsProviderService(): ToolsProviderService {
    if (!this.toolsProviderService) {
      throw new Error('ToolsProviderService is not initialized');
    }
    return this.toolsProviderService;
  }

  async initializeAsync(): Promise<void> {
    verboseLog('🔄 [AgentManagement] Starting initialization...');
    await this.loadAgentsFromDisk();
    await this.ensureSystemAgentUpToDate();
    verboseLog(
      `📂 [AgentManagement] After loadAgentsFromDisk: ${this.userCreatedAgents.size} user-created agents loaded`
    );
    await this.loadVersionsFromDisk();
    await this.purgeSystemAgentVersionsFromHistory();
    if (process.env.AGLIT_SKIP_DEFAULT_AGENT_VERSIONS !== '1') {
      if (this.agentVersions.size === 0) {
        await this.initializeDefaultAgentVersions().catch(err =>
          console.error('Failed to initialize default agent versions:', err)
        );
      }

      await this.ensureDefaultAgentVersionsUpToDate().catch(err =>
        console.error('Failed to ensure default agent versions are up to date:', err)
      );
    }

    // Clean up old test agents in the background (don't block startup)
    this.cleanupOldTestAgents().catch(err =>
      console.warn('⚠️ [AgentManagement] Failed to cleanup old test agents:', err)
    );

    verboseLog(
      `✅ [AgentManagement] Initialization complete. DefaultAgentService.getAllAgents(): ${DefaultAgentService.getAllAgents().length}, userCreatedAgents: ${this.userCreatedAgents.size}`
    );
    // Removed: TTS pre-generation on startup was causing 15+ second delays
    // TTS is now generated on-demand when the avatar speaks (1-2s per phrase)
  }

  /**
   * Clean up old test/custom agents that are older than 7 days.
   * Targets agents with prefixes: test-*, custom-*
   * This runs in the background and doesn't block startup.
   */
  private async cleanupOldTestAgents(): Promise<void> {
    const storageManager = container.resolve<FileStorageManager>('StorageManager');
    const agentsDir = storageManager.getFullFilePath(['agents'], { ensureParent: false });

    try {
      const entries = await fs.promises.readdir(agentsDir, { withFileTypes: true });
      const ephemeralAgentDirs = entries.filter(
        e => e.isDirectory() && (e.name.startsWith('test-') || e.name.startsWith('custom-'))
      );

      const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      let cleanedCount = 0;

      for (const dir of ephemeralAgentDirs) {
        const agentPath = path.join(agentsDir, dir.name);
        try {
          const stat = await fs.promises.stat(agentPath);
          if (stat.mtimeMs < sevenDaysAgo) {
            await fs.promises.rm(agentPath, { recursive: true, force: true });
            this.userCreatedAgents.delete(dir.name);
            cleanedCount++;
          }
        } catch {
          // Ignore errors for individual agents
        }
      }

      if (cleanedCount > 0) {
        verboseLog(`🧹 [AgentManagement] Cleaned up ${cleanedCount} old test/custom agents`);
      }
    } catch (err) {
      // Silently fail - this is a background cleanup task
    }
  }

  private async ensureDefaultAgentVersionsUpToDate(): Promise<void> {
    let updatedCount = 0;

    for (const agent of DefaultAgentService.getAllAgents()) {
      if (!agent.id) {
        continue;
      }
      if (this.isSystemAgent(agent)) {
        continue;
      }

      const targetVersion = agent.version ?? 1;
      const history = this.agentVersions.get(agent.id);

      if (!history) {
        continue;
      }

      const hasTargetVersion = history.versions.some(v => v.version === targetVersion);
      if (hasTargetVersion) {
        continue;
      }

      const versionEntry = this.createVersionFromAgent(
        {
          ...agent,
          version: targetVersion,
        },
        `Default agent updated to v${targetVersion}`,
        history.currentVersion
      );

      await this.addAgentVersion(agent.id, versionEntry);
      updatedCount++;
      console.log(
        `🔁 [AgentManagement] Added default agent version v${targetVersion} for ${agent.id}`
      );
    }

    if (updatedCount > 0) {
      console.log(
        `✅ [AgentManagement] Ensured ${updatedCount} default agent(s) are on their latest version`
      );
    }
  }

  /**
   * Get the background execution manager for monitoring and control
   */
  getBackgroundManager(): BackgroundExecutionManager {
    return this.backgroundManager;
  }

  private extractToolContext(meta: any): AgentToolContext | undefined {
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

  private async loadAgentsFromDisk(): Promise<void> {
    try {
      const agentsArray = (await this.storageManager.get<AgentConfig[]>('agents', 'list')) || [];
      const normalizeLegacyImportedName = (name: unknown): string | null => {
        if (typeof name !== 'string') {
          return null;
        }
        const trimmed = name.trim();
        if (!trimmed) {
          return null;
        }
        const withoutLegacyPrefix = trimmed.replace(/^\[Imported\]\s*/i, '').trim();
        if (!withoutLegacyPrefix || withoutLegacyPrefix === trimmed) {
          return null;
        }
        return withoutLegacyPrefix;
      };
      let migratedLegacyImportedAgentNames = 0;

      verboseLog(`📂 [AgentManagement] Loading ${agentsArray.length} agents from storage...`);
      if (agentsArray.length > 0) {
        verboseLog(
          `📂 [AgentManagement] Agent IDs in storage:`,
          agentsArray.map(a => a.id).join(', ')
        );
      }

      // Clear existing and load from storage
      this.userCreatedAgents.clear();

      for (const agent of agentsArray) {
        const agentWithContext = {
          ...agent,
          toolIdToAgentSpecificToolContext: agent.toolIdToAgentSpecificToolContext || {},
          assets: this.normalizeAgentAssets(agent.assets),
        };
        const normalizedName = normalizeLegacyImportedName(agentWithContext.name);
        if (normalizedName) {
          agentWithContext.name = normalizedName;
          migratedLegacyImportedAgentNames += 1;
        }
        const legacyScenarios = (agentWithContext as any).scenarios as any[] | undefined;
        if (Array.isArray(legacyScenarios)) {
          delete (agentWithContext as any).scenarios;
        }
        // Load ALL persisted agents including system agents with overrides
        this.userCreatedAgents.set(agentWithContext.id, agentWithContext);
      }

      // Migrate legacy 'overrides' format to full agent configs
      const legacyOverrides = await this.storageManager
        .get<Record<string, Partial<AgentConfig>>>('agents', 'overrides')
        .catch(() => null);
      if (legacyOverrides && Object.keys(legacyOverrides).length > 0) {
        verboseLog(
          `🔄 [AgentManagement] Migrating ${Object.keys(legacyOverrides).length} legacy overrides...`
        );
        let migratedCount = 0;
        for (const [agentId, overrides] of Object.entries(legacyOverrides)) {
          // Skip if already loaded
          if (this.userCreatedAgents.has(agentId)) {
            continue;
          }
          // Get default agent and merge with overrides
          const defaultAgent = this.getDefaultAgent(agentId);
          if (defaultAgent) {
            const mergedAgent: AgentConfig = {
              ...defaultAgent,
              ...overrides,
              id: agentId,
              toolIdToAgentSpecificToolContext:
                overrides.toolIdToAgentSpecificToolContext ||
                defaultAgent.toolIdToAgentSpecificToolContext ||
                {},
            };
            this.userCreatedAgents.set(agentId, mergedAgent);
            migratedCount++;
          }
        }
        if (migratedCount > 0) {
          verboseLog(`✅ [AgentManagement] Migrated ${migratedCount} legacy overrides`);
          // Save migrated agents and remove legacy overrides
          await this.saveAgentsToDisk();
          await this.storageManager.delete('agents', 'overrides').catch(() => {});
        }
      }

      verboseLog(
        `✅ [AgentManagement] Loaded ${agentsArray.length} agents from storage (including system agent overrides)`
      );
      verboseLog(`✅ [AgentManagement] userCreatedAgents Map size: ${this.userCreatedAgents.size}`);
      if (migratedLegacyImportedAgentNames > 0) {
        await this.saveAgentsToDisk();
        console.log(
          `🧹 [AgentManagement] Removed legacy "[Imported]" prefixes from ${migratedLegacyImportedAgentNames} agent name(s)`
        );
      }

      await this.storageManager.delete('agents', 'deleted-defaults').catch(() => {
        /* Backwards compatibility cleanup */
      });
    } catch (error) {
      console.error('⚠️ [AgentManagement] Failed to load agents from storage:', error);
    }
  }

  private async reloadAgentsFromDiskIfStale(reason: string): Promise<void> {
    const now = Date.now();
    if (now - this.lastAgentsReloadAt < 2000) {
      return;
    }
    if (this.agentsReloadInFlight) {
      await this.agentsReloadInFlight;
      return;
    }
    // Reduce log noise - only log if DEBUG_AGENT_RELOAD is set
    if (process.env.DEBUG_AGENT_RELOAD) {
      console.warn(`🔄 [AgentManagement] Reloading agents from disk (${reason})`);
    }
    this.agentsReloadInFlight = this.loadAgentsFromDisk()
      .then(() => this.ensureSystemAgentUpToDate(true))
      .catch(error => {
        console.warn('⚠️ [AgentManagement] Reload from disk failed:', error);
      })
      .finally(() => {
        this.lastAgentsReloadAt = Date.now();
        this.agentsReloadInFlight = null;
      });
    await this.agentsReloadInFlight;
  }

  private async ensureRootAgentUpToDateIfStale(): Promise<void> {
    const now = Date.now();
    if (now - this.lastRootAgentSyncCheckAt < ROOT_AGENT_SYNC_CHECK_INTERVAL_MS) {
      if (this.rootAgentSyncInFlight) {
        await this.rootAgentSyncInFlight;
      }
      return;
    }
    this.lastRootAgentSyncCheckAt = now;
    if (this.rootAgentSyncInFlight) {
      await this.rootAgentSyncInFlight;
      return;
    }

    this.rootAgentSyncInFlight = this.ensureSystemAgentUpToDate()
      .then(() => {
        resolvedAgentCache.delete(ROOT_AGENT_ID);
      })
      .catch(error => {
        console.warn('⚠️ [AgentManagement] Root-agent sync check failed:', error);
      })
      .finally(() => {
        this.rootAgentSyncInFlight = null;
      });

    await this.rootAgentSyncInFlight;
  }

  private async ensureNonRootSystemAgentsUpToDateIfStale(): Promise<void> {
    const now = Date.now();
    if (now - this.lastSystemAgentsSyncCheckAt < ROOT_AGENT_SYNC_CHECK_INTERVAL_MS) {
      if (this.systemAgentsSyncInFlight) {
        await this.systemAgentsSyncInFlight;
      }
      return;
    }
    this.lastSystemAgentsSyncCheckAt = now;
    if (this.systemAgentsSyncInFlight) {
      await this.systemAgentsSyncInFlight;
      return;
    }

    this.systemAgentsSyncInFlight = this.ensureNonRootSystemAgentsUpToDate()
      .catch(error => {
        console.warn('⚠️ [AgentManagement] Non-root system-agent sync check failed:', error);
      })
      .finally(() => {
        this.systemAgentsSyncInFlight = null;
      });

    await this.systemAgentsSyncInFlight;
  }

  private async ensureNonRootSystemAgentsUpToDate(): Promise<void> {
    const { getSystemAgents, MYRA_LINKED_GLOBAL_SKILL_IDS } = await import('./system-agents');
    const systemAgents = getSystemAgents().filter(agent => agent.id !== ROOT_AGENT_ID);
    let changed = false;

    for (const packagedAgent of systemAgents) {
      const current = this.userCreatedAgents.get(packagedAgent.id);
      if (!current) {
        this.userCreatedAgents.set(packagedAgent.id, packagedAgent);
        changed = true;
        continue;
      }

      const shouldRefresh =
        current.hidden !== packagedAgent.hidden ||
        current.name !== packagedAgent.name ||
        current.baseAgentId !== packagedAgent.baseAgentId ||
        current.extendedSystemPrompt !== packagedAgent.extendedSystemPrompt ||
        current.description !== packagedAgent.description ||
        current.shortDescription !== packagedAgent.shortDescription ||
        current.systemPrompt !== packagedAgent.systemPrompt ||
        JSON.stringify(current.categories ?? []) !==
          JSON.stringify(packagedAgent.categories ?? []) ||
        JSON.stringify(current.toolIds ?? []) !== JSON.stringify(packagedAgent.toolIds ?? []) ||
        JSON.stringify(current.securityConfig ?? null) !==
          JSON.stringify(packagedAgent.securityConfig ?? null) ||
        JSON.stringify(current.toolIdToAgentSpecificToolContext ?? {}) !==
          JSON.stringify(packagedAgent.toolIdToAgentSpecificToolContext ?? {}) ||
        JSON.stringify(current.examplePhrases ?? []) !==
          JSON.stringify(packagedAgent.examplePhrases ?? []) ||
        JSON.stringify(current.introductionPhrases ?? []) !==
          JSON.stringify(packagedAgent.introductionPhrases ?? []) ||
        JSON.stringify(current.providerSettings ?? null) !==
          JSON.stringify(packagedAgent.providerSettings ?? null);

      if (shouldRefresh) {
        this.userCreatedAgents.set(packagedAgent.id, {
          ...packagedAgent,
          remoteMcpEnabled: current.remoteMcpEnabled,
          remotePublicChatEnabled: current.remotePublicChatEnabled,
          remotePublicChatDomain: current.remotePublicChatDomain,
          remotePublicChatUrl: current.remotePublicChatUrl,
          remoteAccessPublicKey: current.remoteAccessPublicKey,
        });
        changed = true;
      }
    }

    if (changed) {
      await this.saveAgentsToDisk();
      resolvedAgentCache.clear();
    }

    const linkedSkillMap: Record<string, readonly string[]> = {
      'myra-personalization': MYRA_LINKED_GLOBAL_SKILL_IDS,
    };

    for (const packagedAgent of systemAgents) {
      const skillIds = linkedSkillMap[packagedAgent.id];
      if (!Array.isArray(skillIds) || skillIds.length === 0) {
        continue;
      }
      try {
        await addGlobalSkillsToAgent(packagedAgent.id, [...skillIds]);
      } catch (error) {
        console.warn(
          `⚠️ [AgentManagement] Failed to attach linked skills for system agent ${packagedAgent.id}:`,
          error
        );
      }
    }
  }

  /** Invalidate derived agents when the code base changes; never rewrite saved base copies. */
  private async ensureSystemAgentUpToDate(forceRefresh: boolean = false): Promise<void> {
    const packaged = DefaultAgentService.getAgentById(ROOT_AGENT_ID);
    if (!packaged) return;
    const fingerprint = JSON.stringify([
      packaged.version,
      packaged.systemPrompt,
      packaged.extendedSystemPrompt,
      packaged.toolIds,
      packaged.toolIdToAgentSpecificToolContext,
    ]);
    if (forceRefresh || fingerprint !== this.rootBaseFingerprint) {
      this.rootBaseFingerprint = fingerprint;
      resolvedAgentCache.clear();
    }
  }

  private resolveRootAgent(saved?: AgentConfig | null): AgentConfig | null {
    const packaged = DefaultAgentService.getAgentById(ROOT_AGENT_ID);
    return packaged ? resolveCanonicalRootAgent(packaged, saved) : null;
  }

  private async saveAgentsToDisk(): Promise<void> {
    try {
      // Convert Map to array for storage - include system agents with overrides
      // Save the complete agent object as-is to avoid any field extraction issues
      const agentsArray: AgentConfig[] = [];
      for (const agent of Array.from(this.userCreatedAgents.values())) {
        // Only normalize empty fields, don't strip any data
        const normalized: AgentConfig = { ...agent };
        if (!normalized.toolIdToAgentSpecificToolContext) {
          normalized.toolIdToAgentSpecificToolContext = {};
        }
        normalized.assets = this.normalizeAgentAssets(agent.assets);
        const scenarioList = (normalized as any).scenarios as any[] | undefined;
        if (Array.isArray(scenarioList)) {
          delete (normalized as any).scenarios;
        }
        agentsArray.push(normalized);
      }

      // Save to storage
      await this.storageManager.put('agents', 'list', agentsArray);
      verboseLog(`💾 [AgentManagement] Saved ${agentsArray.length} agents to storage`);
    } catch (error) {
      console.error('⚠️ [AgentManagement] Failed to save agents to storage:', error);
    }
  }

  private async loadVersionsFromDisk(): Promise<void> {
    try {
      // Get list of agent databases (each agent has its own database namespace)
      const agentDatabases = (await this.storageManager.list?.('agent-versions')) || [];

      this.agentVersions.clear();
      for (const agentId of agentDatabases) {
        try {
          // Each agent has its own database: agent-versions/<agent-id>
          const agentDbName = `agent-versions/${agentId}`;

          // Load metadata
          const metadata = await this.storageManager.get<{
            agentId: string;
            currentVersion: number;
          }>(agentDbName, 'metadata');
          if (!metadata) continue;

          // Get all version keys for this agent
          const versionKeys = (await this.storageManager.list?.(agentDbName)) || [];
          const versions: AgentVersion[] = [];

          for (const versionKey of versionKeys) {
            if (versionKey.startsWith('v') && versionKey !== 'metadata') {
              const versionData = await this.storageManager.get<AgentVersion>(
                agentDbName,
                versionKey
              );
              if (versionData) {
                versions.push({
                  ...versionData,
                  toolIdToAgentSpecificToolContext:
                    versionData.toolIdToAgentSpecificToolContext || {},
                });
              }
            }
          }

          // Sort versions by version number
          versions.sort((a, b) => (a.version || 0) - (b.version || 0));

          const versionHistory: AgentVersionHistory = {
            agentId: metadata.agentId,
            versions,
            currentVersion: metadata.currentVersion,
          };

          this.agentVersions.set(agentId, versionHistory);
        } catch (error) {
          console.error(
            `⚠️ [AgentManagement] Failed to load versions for agent ${agentId}:`,
            error
          );
        }
      }

      verboseLog(
        `✅ [AgentManagement] Loaded ${agentDatabases.length} agent version histories from folder structure`
      );
    } catch (error) {
      console.error('⚠️ [AgentManagement] Failed to load versions from storage:', error);
    }
  }

  private async saveVersionsToDisk(): Promise<void> {
    try {
      const versionHistories = Array.from(this.agentVersions.values());

      for (const history of versionHistories) {
        const agentId = history.agentId;
        const agentDbName = `agent-versions/${agentId}`;

        // Save metadata to agent-versions/<agent-id>/metadata
        const metadata = {
          agentId: history.agentId,
          currentVersion: history.currentVersion,
        };
        await this.storageManager.put(agentDbName, 'metadata', metadata);

        // Save each version as a separate file: agent-versions/<agent-id>/v<number>
        for (const version of history.versions) {
          const versionData = {
            ...version,
            toolIdToAgentSpecificToolContext: version.toolIdToAgentSpecificToolContext || {},
          };
          await this.storageManager.put(agentDbName, `v${version.version}`, versionData);
        }
      }

      verboseLog(
        `💾 [AgentManagement] Saved ${versionHistories.length} agent version histories to folder structure`
      );
    } catch (error) {
      console.error('⚠️ [AgentManagement] Failed to save versions to storage:', error);
    }
  }

  private generateVersion(agentId?: string): number {
    if (!agentId) {
      // For new agents without history, start with version 1
      return 1;
    }

    // For existing agents, find the highest version number and add 1
    const versionHistory = this.agentVersions.get(agentId);
    if (!versionHistory || versionHistory.versions.length === 0) {
      return 1;
    }

    const maxVersion = Math.max(...versionHistory.versions.map(v => v.version));
    return maxVersion + 1;
  }

  private createVersionFromAgent(
    agent: AgentConfig,
    changelog?: string,
    parentVersion?: number
  ): AgentVersion {
    const now = new Date().toISOString();
    return {
      ...agent,
      version: agent.version || this.generateVersion(agent.id),
      createdAt: agent.createdAt || now,
      changelog: changelog || 'Agent created',
      parentVersion: parentVersion,
      createdBy: 'system', // TODO: Replace with actual user ID when auth context available
    };
  }

  private async addAgentVersion(agentId: string, version: AgentVersion): Promise<void> {
    if (this.isSystemAgent(version)) {
      return;
    }
    let versionHistory = this.agentVersions.get(agentId);

    if (!versionHistory) {
      versionHistory = {
        agentId: agentId,
        versions: [],
        currentVersion: version.version || 1,
      };
    }

    versionHistory.versions.push(version);
    versionHistory.currentVersion = version.version || 1;

    // Keep only the last 10 versions to prevent unlimited growth
    if (versionHistory.versions.length > 10) {
      versionHistory.versions = versionHistory.versions.slice(-10);
    }

    this.agentVersions.set(agentId, versionHistory);
    await this.saveVersionsToDisk();
  }

  compareAgentVersions(
    agentId: string,
    fromVersion: number,
    toVersion: number
  ): AgentVersionDelta | null {
    const versionHistory = this.agentVersions.get(agentId);
    if (!versionHistory) return null;

    const fromVersionAgent = versionHistory.versions.find(v => v.version === fromVersion);
    const toVersionAgent = versionHistory.versions.find(v => v.version === toVersion);

    if (!fromVersionAgent || !toVersionAgent) return null;

    const changes: VersionChange[] = [];
    let added = 0,
      removed = 0,
      modified = 0,
      unchanged = 0;

    // Compare each field
    const fieldsToCompare: (keyof AgentConfig)[] = [
      'name',
      'baseAgentId',
      'extendedSystemPrompt',
      'systemPrompt',
      'toolIds',
      'toolIdToAgentSpecificToolContext',
    ];

    fieldsToCompare.forEach(field => {
      const oldValue = fromVersionAgent[field];
      const newValue = toVersionAgent[field];

      if (field === 'toolIds') {
        // Special handling for toolIds array comparison
        const oldTools = (oldValue as string[]) || [];
        const newTools = (newValue as string[]) || [];

        const addedTools = newTools.filter(tool => !oldTools.includes(tool));
        const removedTools = oldTools.filter(tool => !newTools.includes(tool));

        if (addedTools.length > 0) {
          changes.push({
            field,
            type: 'added',
            newValue: addedTools,
            description: `Added tools: ${addedTools.join(', ')}`,
          });
          added += addedTools.length;
        }

        if (removedTools.length > 0) {
          changes.push({
            field,
            type: 'removed',
            oldValue: removedTools,
            description: `Removed tools: ${removedTools.join(', ')}`,
          });
          removed += removedTools.length;
        }

        if (addedTools.length === 0 && removedTools.length === 0) {
          unchanged++;
        }
      } else {
        // Standard field comparison
        if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
          const changeType = !oldValue ? 'added' : !newValue ? 'removed' : 'modified';
          changes.push({
            field,
            type: changeType,
            oldValue,
            newValue,
            description: `${field} ${changeType}: ${oldValue || 'none'} → ${newValue || 'none'}`,
          });

          if (changeType === 'added') added++;
          else if (changeType === 'removed') removed++;
          else modified++;
        } else {
          unchanged++;
        }
      }
    });

    return {
      fromVersion,
      toVersion,
      changes,
      summary: { added, removed, modified, unchanged },
    };
  }

  getAgentVersionHistory(agentId: string): AgentVersionHistory | null {
    return this.agentVersions.get(agentId) || null;
  }

  getAgentVersion(agentId: string, version: number): AgentVersion | null {
    const versionHistory = this.agentVersions.get(agentId);
    if (!versionHistory) return null;

    return versionHistory.versions.find(v => v.version === version) || null;
  }

  private async initializeDefaultAgentVersions(): Promise<void> {
    // Initialize version history for each default agent if not already exists
    DefaultAgentService.getAllAgents().forEach(agent => {
      if (this.isSystemAgent(agent)) {
        return;
      }
      if (!this.agentVersions.has(agent.id)) {
        const initialVersion: AgentVersion = {
          version: 1,
          createdAt: new Date().toISOString(),
          createdBy: 'system',
          changelog: 'Initial default agent configuration',
          // Spread agent properties directly since AgentVersion extends AgentConfig
          ...agent,
        };

        const versionHistory: AgentVersionHistory = {
          agentId: agent.id,
          versions: [initialVersion],
          currentVersion: 1,
        };

        this.agentVersions.set(agent.id, versionHistory);
        verboseLog(`📦 Initialized version history for default agent: ${agent.id} v1`);
      }
    });

    // Save the initialized versions to storage
    await this.saveVersionsToDisk();
  }

  private getDefaultAgent(agentId: string) {
    return DefaultAgentService.getAgentById(agentId);
  }

  /**
   * Only root-agent has update/delete restrictions.
   * All other agents (including other default agents) are fully modifiable.
   */
  private isRootAgent(agentId: string): boolean {
    return agentId === ROOT_AGENT_ID;
  }

  // Legacy aliases - redirect to isRootAgent for simplicity
  private isSystemAgent(agent: AgentConfig | null | undefined): boolean {
    return agent?.id === ROOT_AGENT_ID;
  }

  private isSystemAgentId(agentId: string): boolean {
    return agentId === ROOT_AGENT_ID;
  }

  /**
   * Get a default agent by ID - centralized lookup function
   */
  static getDefaultAgentById(agentId: string): AgentConfig | null {
    return DefaultAgentService.getAgentById(agentId);
  }

  /**
   * Get all default agents - centralized access
   */
  static getDefaultAgents(): AgentConfig[] {
    return DefaultAgentService.getAllAgents();
  }

  getAllAgentIds(): string[] {
    const ids = new Set<string>();
    for (const agent of DefaultAgentService.getAllAgents()) {
      ids.add(agent.id);
    }
    for (const agent of this.userCreatedAgents.values()) {
      if (agent.deletedAt) {
        ids.delete(agent.id);
      } else {
        ids.add(agent.id);
      }
    }
    return Array.from(ids);
  }

  private normalizeAgentToolContext(agent: AgentConfig): AgentConfig {
    return {
      ...agent,
      toolIdToAgentSpecificToolContext: agent.toolIdToAgentSpecificToolContext || {},
    };
  }

  private mergeInheritedAgentConfig(baseAgent: AgentConfig, childAgent: AgentConfig): AgentConfig {
    const basePrompt =
      typeof baseAgent.systemPrompt === 'string' ? baseAgent.systemPrompt.trim() : '';
    const childPrompt =
      typeof childAgent.systemPrompt === 'string' ? childAgent.systemPrompt.trim() : '';
    const childExtendedPrompt =
      typeof childAgent.extendedSystemPrompt === 'string'
        ? childAgent.extendedSystemPrompt.trim()
        : '';

    const mergedSystemPrompt =
      childPrompt.length > 0
        ? childPrompt
        : [basePrompt, childExtendedPrompt].filter(part => part.length > 0).join('\n\n');

    const { toolIds: mergedToolIds, toolIdToAgentSpecificToolContext: mergedToolContext } =
      resolveInheritedAgentTools(baseAgent, childAgent);

    const mergedProviderSettings =
      baseAgent.providerSettings || childAgent.providerSettings
        ? {
            ...(baseAgent.providerSettings || {}),
            ...(childAgent.providerSettings || {}),
          }
        : undefined;

    const mergedProviderModelSettings =
      baseAgent.providerModelSettings || childAgent.providerModelSettings
        ? {
            ...(baseAgent.providerModelSettings || {}),
            ...(childAgent.providerModelSettings || {}),
          }
        : undefined;

    const mergedSecurityConfig =
      baseAgent.securityConfig || childAgent.securityConfig
        ? {
            ...(baseAgent.securityConfig || {}),
            ...(childAgent.securityConfig || {}),
          }
        : undefined;

    return {
      ...baseAgent,
      ...childAgent,
      id: childAgent.id,
      name: childAgent.name || baseAgent.name,
      baseAgentId: childAgent.baseAgentId,
      systemPrompt: mergedSystemPrompt,
      toolIds: mergedToolIds,
      toolIdToAgentSpecificToolContext: mergedToolContext,
      providerSettings: mergedProviderSettings,
      providerModelSettings: mergedProviderModelSettings,
      securityConfig: mergedSecurityConfig,
      isDefault: childAgent.isDefault ?? false,
      deletedAt: childAgent.deletedAt,
    };
  }

  private resolveAgentInheritanceFromMap(
    agent: AgentConfig,
    agentMap: Map<string, AgentConfig>
  ): AgentConfig {
    if (agent.id === ROOT_AGENT_ID) return this.resolveRootAgent(agent) ?? agent;
    const baseAgentId = normalizeBaseAgentId(agent.baseAgentId);
    if (!baseAgentId) {
      if (
        (!agent.systemPrompt || agent.systemPrompt.trim().length === 0) &&
        typeof agent.extendedSystemPrompt === 'string' &&
        agent.extendedSystemPrompt.trim().length > 0
      ) {
        return {
          ...agent,
          systemPrompt: agent.extendedSystemPrompt.trim(),
        };
      }
      return agent;
    }

    if (baseAgentId === agent.id) {
      console.warn(`⚠️ [AgentManagement] Agent ${agent.id} cannot inherit from itself`);
      return agent;
    }

    const baseAgent = baseAgentId === ROOT_AGENT_ID
      ? this.resolveRootAgent(agentMap.get(baseAgentId))
      : agentMap.get(baseAgentId);
    if (!baseAgent || baseAgent.deletedAt) {
      console.warn(
        `⚠️ [AgentManagement] Agent ${agent.id} references missing base agent: ${baseAgentId}`
      );
      return agent;
    }

    if (normalizeBaseAgentId(baseAgent.baseAgentId)) {
      console.warn(
        `⚠️ [AgentManagement] Agent ${agent.id} inherits from ${baseAgentId}, but nested inheritance is not allowed`
      );
      return agent;
    }

    return this.mergeInheritedAgentConfig(baseAgent, agent);
  }

  private async getRawAgentById(
    agentId: string,
    options?: { skipReload?: boolean }
  ): Promise<AgentConfig | null> {
    if (agentId === ROOT_AGENT_ID) {
      return this.resolveRootAgent(this.userCreatedAgents.get(ROOT_AGENT_ID));
    }
    const ephemeral = this.getEphemeralAgent(agentId);
    if (ephemeral) {
      return this.normalizeAgentToolContext(ephemeral);
    }

    const persistedAgent = this.userCreatedAgents.get(agentId);
    if (persistedAgent) {
      if (persistedAgent.deletedAt) {
        return null;
      }
      if (agentId !== ROOT_AGENT_ID) {
        const managedSnapshot = await this.getManagedSnapshotSafely(`getRawAgentById:${agentId}`);
        const managedAgent = managedSnapshot.agents.find(entry =>
          managedAgentMatchesLookupId(entry, agentId)
        );
        if (managedAgent) {
          return this.normalizeAgentToolContext(
            mergeManagedAgentWithPersistedState(managedAgent.agent, persistedAgent)
          );
        }
      }
      return this.normalizeAgentToolContext(persistedAgent);
    }

    if (agentId !== ROOT_AGENT_ID) {
      const managedSnapshot = await this.getManagedSnapshotSafely(`getRawAgentById:${agentId}`);
      const managedAgent = managedSnapshot.agents.find(entry =>
        managedAgentMatchesLookupId(entry, agentId)
      );
      if (managedAgent) {
        return this.normalizeAgentToolContext(managedAgent.agent);
      }
    }

    const defaultAgent = this.getDefaultAgent(agentId);
    if (defaultAgent) {
      return this.normalizeAgentToolContext(defaultAgent);
    }

    if (!options?.skipReload) {
      await this.reloadAgentsFromDiskIfStale(`getRawAgentById:${agentId}`);
      return this.getRawAgentById(agentId, { skipReload: true });
    }

    return null;
  }

  private async getManagedSnapshotSafely(
    context: string
  ): Promise<Awaited<ReturnType<typeof getManagedResourcesSnapshot>>> {
    try {
      return await getManagedResourcesSnapshot(this.storageManager);
    } catch (error) {
      console.warn(
        `⚠️ [AgentManagement] Managed resources snapshot failed during ${context}; continuing without managed resources:`,
        error instanceof Error ? error.message : error
      );
      return {
        generatedAt: new Date().toISOString(),
        references: [],
        agents: [],
        tasks: [],
        customTools: [],
        skills: [],
        widgets: [],
        conflicts: [],
      };
    }
  }

  private async resolveAgentInheritance(agent: AgentConfig): Promise<AgentConfig> {
    if (agent.id === ROOT_AGENT_ID) return this.resolveRootAgent(agent) ?? agent;
    const baseAgentId = normalizeBaseAgentId(agent.baseAgentId);
    if (!baseAgentId) {
      if (
        (!agent.systemPrompt || agent.systemPrompt.trim().length === 0) &&
        typeof agent.extendedSystemPrompt === 'string' &&
        agent.extendedSystemPrompt.trim().length > 0
      ) {
        return {
          ...agent,
          systemPrompt: agent.extendedSystemPrompt.trim(),
        };
      }
      return agent;
    }

    if (baseAgentId === agent.id) {
      console.warn(`⚠️ [AgentManagement] Agent ${agent.id} cannot inherit from itself`);
      return agent;
    }

    if (baseAgentId === ROOT_AGENT_ID) {
      await this.ensureRootAgentUpToDateIfStale();
    }

    const baseAgent = await this.getRawAgentById(baseAgentId, { skipReload: true });
    if (!baseAgent || baseAgent.deletedAt) {
      console.warn(
        `⚠️ [AgentManagement] Agent ${agent.id} references missing base agent: ${baseAgentId}`
      );
      return agent;
    }

    if (normalizeBaseAgentId(baseAgent.baseAgentId)) {
      console.warn(
        `⚠️ [AgentManagement] Agent ${agent.id} inherits from ${baseAgentId}, but nested inheritance is not allowed`
      );
      return agent;
    }

    return this.mergeInheritedAgentConfig(baseAgent, agent);
  }

  // Get all agents (excludes hidden agents by default)
  async getAllAgents(includeHidden: boolean = false): Promise<AgentConfig[]> {
    await this.ensureNonRootSystemAgentsUpToDateIfStale();
    // Merge defaults with user-specific overrides; prefer overrides when IDs collide
    const agentMap = new Map<string, AgentConfig>();
    if (process.env.AGLIT_AGENT_DEBUG === '1') {
      console.debug(
        `📋 [AgentManagement] getAllAgents called - DefaultAgentService.getAllAgents() count: ${DefaultAgentService.getAllAgents().length}, userCreatedAgents count: ${this.userCreatedAgents.size}`
      );
    }
    DefaultAgentService.getAllAgents().forEach(agent => {
      agentMap.set(agent.id, agent);
    });
    Array.from(this.userCreatedAgents.values()).forEach(agent => {
      if (agent.deletedAt) {
        agentMap.delete(agent.id);
      } else {
        agentMap.set(agent.id, agent);
      }
    });

    const managedOriginToAgentId = new Map<string, string>();
    for (const [agentId, agent] of agentMap.entries()) {
      const managedOriginKey = getManagedOriginKeyFromAgent(agent);
      if (managedOriginKey) {
        managedOriginToAgentId.set(managedOriginKey, agentId);
      }
    }

    const managedSnapshot = await this.getManagedSnapshotSafely('getAllAgents');
    for (const managedAgent of managedSnapshot.agents) {
      const managedConfig = managedAgent.agent;
      if (!managedConfig || typeof managedConfig.id !== 'string') {
        continue;
      }

      const originKey = getManagedOriginKeyFromManagedEntry(managedAgent);
      if (originKey) {
        const existingAgentId = managedOriginToAgentId.get(originKey);
        if (existingAgentId) {
          const existingAgent = agentMap.get(existingAgentId);
          if (existingAgent) {
            if (existingAgentId !== managedConfig.id) {
              agentMap.delete(existingAgentId);
            }
            agentMap.set(
              managedConfig.id,
              mergeManagedAgentWithPersistedState(managedConfig, existingAgent)
            );
            managedOriginToAgentId.set(originKey, managedConfig.id);
          }
          continue;
        }
      }

      const existingById = agentMap.get(managedConfig.id);
      if (existingById) {
        agentMap.set(
          managedConfig.id,
          mergeManagedAgentWithPersistedState(managedConfig, existingById)
        );
        if (originKey) {
          managedOriginToAgentId.set(originKey, managedConfig.id);
        }
        continue;
      }

      agentMap.set(managedConfig.id, managedConfig);
      if (originKey) {
        managedOriginToAgentId.set(originKey, managedConfig.id);
      }
    }

    const canonicalRoot = this.resolveRootAgent(this.userCreatedAgents.get(ROOT_AGENT_ID));
    if (canonicalRoot) agentMap.set(ROOT_AGENT_ID, canonicalRoot);
    const mergedAgents = Array.from(agentMap.values()).filter(agent => !agent.deletedAt);
    if (process.env.AGLIT_AGENT_DEBUG === '1') {
      console.debug(`📋 [AgentManagement] After merge: ${mergedAgents.length} total agents`);
    }

    const normalizedMergedAgents = mergedAgents.map((agent: AgentConfig) =>
      this.normalizeAgentToolContext(agent)
    );
    const normalizedMergedAgentMap = new Map<string, AgentConfig>();
    normalizedMergedAgents.forEach(agent => {
      normalizedMergedAgentMap.set(agent.id, agent);
    });

    const resolvedMergedAgents = normalizedMergedAgents.map(agent =>
      this.resolveAgentInheritanceFromMap(agent, normalizedMergedAgentMap)
    );

    // Filter out hidden agents unless explicitly requested
    const filteredAgents = includeHidden
      ? resolvedMergedAgents
      : resolvedMergedAgents.filter(agent => !agent.hidden);
    if (process.env.AGLIT_AGENT_DEBUG === '1') {
      console.debug(
        `📋 [AgentManagement] After filtering (includeHidden=${includeHidden}): ${filteredAgents.length} visible agents`
      );
    }

    const rootAgentIndex = filteredAgents.findIndex(
      (agent: AgentConfig) => agent.id === ROOT_AGENT_ID
    );
    if (rootAgentIndex > 0) {
      const [rootAgent] = filteredAgents.splice(rootAgentIndex, 1);
      filteredAgents.unshift(rootAgent);
    }

    const hydratedAgents = await Promise.all(
      filteredAgents.map(agent => this.hydrateRootAgentTools(agent))
    );
    return hydratedAgents.map(agent => this.ensureAlwaysEnabledTools(agent));
  }

  // Get agent data (includes hidden agents)
  async getAgent(
    agentId: string,
    options?: { skipReload?: boolean; skipProviderHydration?: boolean }
  ): Promise<AgentConfig | null> {
    await this.ensureRootAgentUpToDateIfStale();

    // Check short-lived cache first to avoid redundant hydration
    const now = Date.now();
    const cache = resolvedAgentCache;
    const useCache = !options?.skipProviderHydration;
    const cached = useCache ? cache.get(agentId) : undefined;
    if (cached && now - cached.cachedAt < AGENT_CONFIG_CACHE_TTL_MS) {
      return cached.config;
    }

    const rawAgent = await this.getRawAgentById(agentId, { skipReload: true });
    if (rawAgent) {
      const inherited = await this.resolveAgentInheritance(rawAgent);
      const hydrated = await this.applyReasonRequirementToSystemPrompt(
        await this.hydrateRootAgentTools(inherited, {
          skipProviderHydration: options?.skipProviderHydration,
        })
      );
      const result = this.ensureAlwaysEnabledTools(hydrated);
      if (useCache && cache === resolvedAgentCache) {
        cache.set(agentId, { config: result, cachedAt: now });
      }
      return result;
    }

    if (!options?.skipReload) {
      await this.reloadAgentsFromDiskIfStale(`getAgent:${agentId}`);
      return this.getAgent(agentId, {
        skipReload: true,
        skipProviderHydration: options?.skipProviderHydration,
      });
    }

    return null;
  }

  async getManagedAgentForWorkspace(
    workspaceId: string,
    agentId: string,
    options?: { skipProviderHydration?: boolean }
  ): Promise<AgentConfig | null> {
    const managed = await getManagedWorkspaceAgent(this.storageManager, workspaceId, agentId);
    if (!managed) {
      return null;
    }
    const inherited = await this.resolveAgentInheritance(managed);
    const hydrated = await this.applyReasonRequirementToSystemPrompt(
      await this.hydrateRootAgentTools(inherited, {
        skipProviderHydration: options?.skipProviderHydration,
      })
    );
    const result = this.ensureAlwaysEnabledTools(hydrated);
    // Workspace-scoped resolution must not populate the unscoped agent cache.
    return result;
  }

  registerEphemeralAgent(agentConfig: AgentConfig, options?: { ttlMs?: number }): AgentConfig {
    const normalized: AgentConfig = {
      ...agentConfig,
      toolIds: this.ensureAlwaysEnabledToolIds(
        Array.isArray(agentConfig.toolIds) ? (agentConfig.toolIds as ToolId[]) : []
      ),
      toolIdToAgentSpecificToolContext: agentConfig.toolIdToAgentSpecificToolContext || {},
    };

    const ttl = options?.ttlMs && options.ttlMs > 0 ? options.ttlMs : undefined;
    const expiresAt = ttl ? Date.now() + ttl : undefined;

    this.ephemeralAgents.set(normalized.id, { agent: normalized, expiresAt });
    verboseLog('📦 [AgentManagement] Registered ephemeral agent', {
      agentId: normalized.id,
      ttlMs: ttl || null,
    });
    return normalized;
  }

  unregisterEphemeralAgent(agentId: string): boolean {
    const removed = this.ephemeralAgents.delete(agentId);
    if (removed) {
      verboseLog('🧹 [AgentManagement] Removed ephemeral agent', { agentId });
    }
    return removed;
  }

  private getEphemeralAgent(agentId: string): AgentConfig | undefined {
    const entry = this.ephemeralAgents.get(agentId);
    if (!entry) {
      return undefined;
    }

    if (entry.expiresAt && entry.expiresAt <= Date.now()) {
      this.ephemeralAgents.delete(agentId);
      verboseLog('⌛ [AgentManagement] Ephemeral agent expired', { agentId });
      return undefined;
    }

    return entry.agent;
  }

  // Get agent by specific version
  async getAgentByVersion(agentId: string, version: string | number): Promise<AgentConfig | null> {
    if (agentId === ROOT_AGENT_ID) return this.getAgent(agentId);
    const versionHistory = this.agentVersions.get(agentId);
    if (!versionHistory) {
      // Fallback to current agent if no version history
      return this.getAgent(agentId);
    }

    // Handle 'latest' version
    if (version === 'latest') {
      return this.getLatestAgentVersion(agentId);
    }

    // Convert string version to number if needed
    const versionNum = typeof version === 'string' ? parseInt(version, 10) : version;
    if (isNaN(versionNum)) {
      console.warn(`Invalid version format: ${version}`);
      return this.getLatestAgentVersion(agentId);
    }

    // Find specific version
    const agentVersion = versionHistory.versions.find(v => v.version === versionNum);
    if (agentVersion) {
      const agent = {
        ...agentVersion,
        toolIdToAgentSpecificToolContext: agentVersion.toolIdToAgentSpecificToolContext || {},
      };
      const inherited = await this.resolveAgentInheritance(agent);
      const hydrated = await this.hydrateRootAgentTools(inherited);
      return this.ensureAlwaysEnabledTools(hydrated);
    }

    // Fallback to latest version if specific version not found
    console.warn(`⚠️ Version ${version} not found for agent ${agentId}, falling back to latest`);
    return this.getLatestAgentVersion(agentId);
  }

  // Get latest version of an agent
  private async getLatestAgentVersion(agentId: string): Promise<AgentConfig | null> {
    const versionHistory = this.agentVersions.get(agentId);
    if (!versionHistory || versionHistory.versions.length === 0) {
      // Fallback to current agent configuration
      return this.getAgent(agentId);
    }

    // Get the most recent version
    const latestVersion = versionHistory.versions[versionHistory.versions.length - 1];
    const agent = {
      ...latestVersion,
      toolIdToAgentSpecificToolContext: latestVersion.toolIdToAgentSpecificToolContext || {},
    };
    const inherited = await this.resolveAgentInheritance(agent);
    const hydrated = await this.hydrateRootAgentTools(inherited);
    return this.ensureAlwaysEnabledTools(hydrated);
  }

  private async hydrateRootAgentTools(
    agent: AgentConfig,
    options?: { skipProviderHydration?: boolean }
  ): Promise<AgentConfig> {
    const agentWithProvider = options?.skipProviderHydration
      ? agent
      : await this.ensureAgentProvider(agent);
    const agentWithDefaults = await this.applySystemModel(agentWithProvider);
    if (agentWithDefaults.id !== ROOT_AGENT_ID) {
      return agentWithDefaults;
    }

    // If root agent has explicit toolIds configured, respect them instead of
    // injecting all first-party tools. This allows the root agent to use
    // meta-tools (list, get, execute, finalize) for dynamic tool discovery.
    const existingToolIds = agentWithDefaults.toolIds;
    if (Array.isArray(existingToolIds)) {
      return agentWithDefaults;
    }

    // Legacy behavior: if toolIds is empty, hydrate with all first-party tools
    const provider = this.toolsProviderService;
    if (!provider) {
      return agentWithDefaults;
    }

    try {
      const tools = await provider.getAllProviderTools();
      if (!Array.isArray(tools) || tools.length === 0) {
        return agentWithDefaults;
      }

      // Tools that are internal/debug-only and should not be exposed to the LLM
      const HIDDEN_FROM_LLM_TOOLS = new Set<string>([]);

      const firstPartyTools = tools.filter(tool => {
        const providerType =
          typeof tool.providerType === 'string' ? tool.providerType.toLowerCase() : '';
        if (providerType !== 'p1') return false;
        // Filter out remote-MCP-only tools (they should not be in agent toolIds)
        const schema = getToolSchema(tool.id);
        if (schema?.isRemoteMCPOnly) return false;
        // Filter out internal/debug tools that should be hidden from the LLM
        if (HIDDEN_FROM_LLM_TOOLS.has(tool.id)) return false;
        return true;
      });

      const toolIds = Array.from(new Set(firstPartyTools.map(tool => tool.id as ToolId))).sort();

      return {
        ...agentWithDefaults,
        toolIds,
      };
    } catch (error) {
      console.warn('[AgentManagement] Failed to hydrate root-agent tool list:', error);
      return agentWithDefaults;
    }
  }

  private ensureAlwaysEnabledTools(agent: AgentConfig): AgentConfig {
    const sourceToolIds = Array.isArray(agent.toolIds) ? [...agent.toolIds] : [];
    const toolIds = this.ensureAlwaysEnabledToolIds(sourceToolIds);
    const canonicalAgentName = resolveCanonicalAgentName(agent.id, agent.name);
    let changed = false;
    if (toolIds.length !== sourceToolIds.length || toolIds.some((id, index) => id !== sourceToolIds[index])) {
      changed = true;
    }
    if (canonicalAgentName && canonicalAgentName !== agent.name) {
      changed = true;
    }

    for (const toolId of ALWAYS_ENABLED_TOOL_IDS) {
      if (!toolIds.includes(toolId as ToolId)) {
        toolIds.push(toolId as ToolId);
        changed = true;
      }
    }

    if (!changed) {
      return agent;
    }

    return {
      ...agent,
      ...(canonicalAgentName ? { name: canonicalAgentName } : {}),
      toolIds,
    };
  }

  private ensureAlwaysEnabledToolIds(toolIds?: ToolId[] | null): ToolId[] {
    const normalized = Array.isArray(toolIds)
      ? [...new Set(toolIds.map(toolId => (getToolSchema(toolId)?.replacementToolId ?? toolId) as ToolId))]
          .filter(toolId => !DISABLED_AGENT_TOOL_IDS.has(toolId) && !getToolSchema(toolId)?.isRetired)
      : [];
    for (const toolId of ALWAYS_ENABLED_TOOL_IDS) {
      if (!normalized.includes(toolId as ToolId)) {
        normalized.push(toolId as ToolId);
      }
    }
    return normalized;
  }

  private async purgeSystemAgentVersionsFromHistory(): Promise<void> {
    let removed = false;
    for (const [agentId, history] of this.agentVersions.entries()) {
      if (!history || history.versions.length === 0) {
        continue;
      }
      const latestVersion =
        history.versions[history.versions.length - 1] ?? DefaultAgentService.getAgentById(agentId);
      if (this.isSystemAgent(latestVersion) || this.isSystemAgentId(agentId)) {
        this.agentVersions.delete(agentId);
        removed = true;
      }
    }

    if (removed) {
      try {
        await this.saveVersionsToDisk();
      } catch (error) {
        console.warn('[AgentManagement] Failed to persist version history purge:', error);
      }
    }
  }

  private async ensureAgentProvider(agent: AgentConfig): Promise<AgentConfig> {
    if (!agent) {
      return agent;
    }

    const providerValue =
      typeof agent.providerSettings?.chatProvider === 'string' &&
      agent.providerSettings.chatProvider.length > 0
        ? agent.providerSettings.chatProvider
        : undefined;

    if (providerValue) {
      // If user selected a provider, let it override the stored agent provider
      if (providerValue !== agent.providerSettings?.chatProvider) {
        return {
          ...agent,
          providerSettings: {
            ...(agent.providerSettings ?? {}),
            chatProvider: providerValue,
          },
        };
      }
      return agent;
    }

    if (!this.userInformationService) {
      return agent;
    }

    try {
      const resolved = await this.userInformationService.getDefaultProvider();
      if (!resolved || resolved === providerValue) {
        return agent;
      }
      return {
        ...agent,
        providerSettings: {
          ...(agent.providerSettings ?? {}),
          chatProvider: resolved,
        },
      };
    } catch (error) {
      console.warn(
        '⚠️ [AgentManagement] Failed to resolve default provider, falling back to stored value:',
        error instanceof Error ? error.message : error
      );
      return agent;
    }
  }

  // Resolve version string to actual version
  resolveVersion(agentId: string, requestedVersion?: string): string {
    const versionHistory = this.agentVersions.get(agentId);

    if (!requestedVersion || requestedVersion === 'latest') {
      return String(versionHistory?.currentVersion || 'latest');
    }

    // Convert to number for comparison
    const versionNum = parseInt(requestedVersion, 10);
    if (!isNaN(versionNum)) {
      // Check if specific version exists
      if (versionHistory && versionHistory.versions.some(v => v.version === versionNum)) {
        return requestedVersion;
      }
    }

    // Fallback to latest
    console.warn(
      `⚠️ Version ${requestedVersion} not found for agent ${agentId}, resolving to latest`
    );
    return String(versionHistory?.currentVersion || 'latest');
  }

  // Create a new agent configuration
  /**
   * Normalize agent name to create a valid ID
   * Rules:
   * - Convert to lowercase
   * - Replace spaces with underscores
   * - Remove all non-alphanumeric characters except underscores and hyphens
   * - Replace multiple consecutive underscores/hyphens with single underscore
   */
  private normalizeNameToId(name: string): string {
    return name
      .toLowerCase()
      .replace(/\s+/g, '_') // Replace spaces with underscores
      .replace(/[^a-z0-9_-]/g, '') // Remove non-alphanumeric except _ and -
      .replace(/[-_]+/g, '_') // Replace multiple _/- with single _
      .replace(/^_+|_+$/g, ''); // Remove leading/trailing underscores
  }

  /**
   * Generate a unique agent ID from the name
   * If the base ID exists, append a number (e.g. my_agent_2, my_agent_3)
   */
  private async generateUniqueIdFromName(name: string): Promise<string> {
    const baseId = this.normalizeNameToId(name);
    const allAgents = await this.getAllAgents(true); // Include hidden agents
    const existingIds = new Set(allAgents.map(a => a.id));

    // If base ID is unique, use it
    if (!existingIds.has(baseId)) {
      return baseId;
    }

    // Otherwise, append a number to make it unique
    let counter = 2;
    let candidateId = `${baseId}_${counter}`;
    while (existingIds.has(candidateId)) {
      counter++;
      candidateId = `${baseId}_${counter}`;
    }

    return candidateId;
  }

  /**
   * Generate a unique agent name if there are duplicates
   * If the name exists, append "Copy" and a number (e.g. "My Agent Copy", "My Agent Copy 2")
   */
  private async generateUniqueName(name: string, ignoreCodeManagedRootName = false): Promise<string> {
    const allAgents = await this.getAllAgents(true); // Include hidden agents
    const existingNames = new Set(allAgents.filter(a => !ignoreCodeManagedRootName || a.id !== ROOT_AGENT_ID).map(a => a.name?.toLowerCase()));

    // If name is unique, use it
    if (!existingNames.has(name.toLowerCase())) {
      return name;
    }

    // Try "Name Copy" first
    let candidateName = `${name} Copy`;
    if (!existingNames.has(candidateName.toLowerCase())) {
      return candidateName;
    }

    // Otherwise, append a number to make it unique
    let counter = 2;
    candidateName = `${name} Copy ${counter}`;
    while (existingNames.has(candidateName.toLowerCase())) {
      counter++;
      candidateName = `${name} Copy ${counter}`;
    }

    return candidateName;
  }

  async createAgent(agentConfig: Omit<AgentConfig, 'id'> & { id?: string }, options?: { ignoreCodeManagedRootName?: boolean }): Promise<AgentConfig> {
    if (agentConfig.providerSettings?.chatProvider !== undefined || agentConfig.providerSettings?.chatModel !== undefined)
      await assertCustomerModelSelection(agentConfig.providerSettings?.chatProvider, agentConfig.providerSettings?.chatModel);
    if (agentConfig.id === ROOT_AGENT_ID) {
      throw new Error('The root agent is code-managed; use its supported settings update instead.');
    }
    // Validate required name field
    if (!agentConfig.name) {
      throw new Error('Agent name is required');
    }

    // Generate unique name if there are duplicates
    const uniqueName = await this.generateUniqueName(agentConfig.name, options?.ignoreCodeManagedRootName);

    // Generate ID from name if not provided
    const agentId = agentConfig.id || (await this.generateUniqueIdFromName(uniqueName));
    const now = new Date().toISOString();
    const version = this.generateVersion(agentId);
    const normalizedAssets = this.normalizeAgentAssets(agentConfig.assets);

    const normalizedToolIds = this.ensureAlwaysEnabledToolIds(
      Array.isArray(agentConfig.toolIds) ? (agentConfig.toolIds as ToolId[]) : []
    );

    // Apply default voice settings for new agents
    // These can be overridden by explicit providerSettings in agentConfig
    const defaultProviderSettings = {
      ttsVoice: CARTESIA_VOICE_AGENT_VOICE_IDS.feminine,
    };
    const mergedProviderSettings = {
      ...defaultProviderSettings,
      ...(agentConfig.providerSettings || {}),
    };

    const newAgent: AgentConfig = {
      ...agentConfig,
      id: agentId,
      name: uniqueName,
      toolIds: normalizedToolIds,
      toolIdToAgentSpecificToolContext: agentConfig.toolIdToAgentSpecificToolContext || {},
      providerSettings: mergedProviderSettings,
      assets: normalizedAssets,
      version,
      createdAt: now,
      updatedAt: now,
    };

    // Validate the agent configuration
    const validationResult = await this.validateAgentConfig(newAgent);
    if (!validationResult.isValid) {
      throw new Error(`Agent validation failed: ${validationResult.errors.join(', ')}`);
    }

    const sanitizedAgent: AgentConfig = {
      ...newAgent,
      deletedAt: undefined,
    };

    // Save to user-created agents map (overwriting any tombstone)
    this.userCreatedAgents.set(agentId, sanitizedAgent);
    verboseLog('🔧 [AGENT-MANAGEMENT] Created agent:', { agentId, name: newAgent.name, version });

    // Create first version
    const agentVersion = this.createVersionFromAgent(newAgent, 'Initial agent creation');
    await this.addAgentVersion(agentId, agentVersion);

    // Persist to storage
    await this.saveAgentsToDisk();

    return newAgent;
  }

  // Update an existing agent configuration
  async updateAgent(agentId: string, updates: Partial<AgentConfig>, options?: { ignoreCodeManagedRootName?: boolean }): Promise<AgentConfig> {
    if (await isManagedAgentId(this.storageManager, agentId)) {
      throw new Error(
        `Agent "${agentId}" is managed by an Aglit pointer reference and is read-only. Open the Aglits page to update the source reference.`
      );
    }

    const existingAgent = await this.getRawAgentById(agentId);
    if (!existingAgent) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    if (updates.providerSettings?.chatProvider !== undefined || updates.providerSettings?.chatModel !== undefined)
      await assertCustomerModelSelection(updates.providerSettings?.chatProvider ?? existingAgent.providerSettings?.chatProvider,
        updates.providerSettings?.chatModel ?? existingAgent.providerSettings?.chatModel);

    // Prevent editing of default agents, except for remote access configuration
    const allowedDefaultOverrideFields = [
      'remoteMcpEnabled',
      'remotePublicChatEnabled',
      'remotePublicChatDomain',
      'remotePublicChatUrl',
      'remoteAccessPublicKey',
      'publicationStatus',
      'provider',
      'model',
      'startDirectory',
      'toolTimeoutSeconds',
      'prewarmOnStartup',
      'enableAutopilotByDefault',
      'riskInstructions',
      'examplePhrases',
      'introductionPhrases',
      'facts',
    ];

    // Only root-agent has update restrictions - all other agents are fully modifiable
    if (this.isRootAgent(agentId)) {
      const updateKeys = Object.keys(updates);
      const hasDisallowedUpdates = updateKeys.some(
        key => !allowedDefaultOverrideFields.includes(key)
      );

      if (hasDisallowedUpdates) {
        const disallowedKeys = updateKeys.filter(
          key => !allowedDefaultOverrideFields.includes(key)
        );
        throw new Error(
          `Cannot modify root-agent fields: ${disallowedKeys.join(', ')}. ` +
            `Allowed fields: ${allowedDefaultOverrideFields.join(', ')}`
        );
      }
    }

    // Generate unique name if there are duplicates and name is being updated
    if (updates.name && updates.name.toLowerCase() !== existingAgent.name?.toLowerCase()) {
      const allAgents = await this.getAllAgents(true); // Include hidden agents
      const duplicateName = allAgents.find(
        a => a.id !== agentId && (!options?.ignoreCodeManagedRootName || a.id !== ROOT_AGENT_ID) && a.name?.toLowerCase() === updates.name?.toLowerCase()
      );

      if (duplicateName) {
        updates.name = await this.generateUniqueName(updates.name, options?.ignoreCodeManagedRootName);
      }
    }

    const previousVersion = existingAgent.version;
    const newVersion = this.generateVersion(agentId);
    const now = new Date().toISOString();
    const normalizedAssets =
      updates.assets !== undefined
        ? this.normalizeAgentAssets(updates.assets)
        : this.normalizeAgentAssets(existingAgent.assets);

    // Apply updates while preserving the ID and updating version info
    const normalizedToolIds = this.ensureAlwaysEnabledToolIds(
      Array.isArray(updates.toolIds)
        ? (updates.toolIds as ToolId[])
        : (existingAgent.toolIds as ToolId[] | undefined)
    );

    // For root-agent, use packaged defaults for specific providerSettings fields (voice, avatar, etc.)
    // This ensures agent updates (like remote access changes) don't lose user customizations
    let baseAgent = existingAgent;
    if (this.isRootAgent(agentId)) {
      const defaultRootAgent = DefaultAgentService.getAgentById(ROOT_AGENT_ID);
      if (defaultRootAgent) {
        const existingProviderSettings = existingAgent.providerSettings || {};
        const defaultProviderSettings = defaultRootAgent.providerSettings || {};

        // Start with existing user settings, then override with packaged-only fields
        const mergedProviderSettings = {
          ...existingProviderSettings, // Preserve all user customizations
        };

        // Apply packaged defaults for fields that shouldn't be user-overridden
        for (const field of ROOT_AGENT_PACKAGED_PROVIDER_FIELDS) {
          if (field in defaultProviderSettings) {
            (mergedProviderSettings as Record<string, unknown>)[field] = (
              defaultProviderSettings as Record<string, unknown>
            )[field];
          }
        }
        // Remove system-inherited fields so root-agent uses system settings instead
        for (const field of ROOT_AGENT_SYSTEM_INHERITED_FIELDS) {
          delete (mergedProviderSettings as Record<string, unknown>)[field];
        }

        baseAgent = {
          ...existingAgent,
          version: defaultRootAgent.version, // Always use packaged version
          providerSettings: mergedProviderSettings,
        };
      }
    }

    const updatedAgent: AgentConfig = {
      ...baseAgent,
      ...updates,
      id: agentId, // Always preserve the original ID
      version: this.isRootAgent(agentId) ? baseAgent.version : newVersion,
      updatedAt: now,
      toolIds: normalizedToolIds,
      toolIdToAgentSpecificToolContext:
        updates.toolIdToAgentSpecificToolContext ??
        existingAgent.toolIdToAgentSpecificToolContext ??
        {},
      assets: normalizedAssets,
    };

    // For root-agent, ensure system-inherited fields are removed from providerSettings
    // This must happen AFTER the merge since updates.providerSettings could re-add them
    if (this.isRootAgent(agentId) && updatedAgent.providerSettings) {
      const cleanedProviderSettings = { ...updatedAgent.providerSettings };
      for (const field of ROOT_AGENT_SYSTEM_INHERITED_FIELDS) {
        delete (cleanedProviderSettings as Record<string, unknown>)[field];
      }
      updatedAgent.providerSettings =
        Object.keys(cleanedProviderSettings).length > 0 ? cleanedProviderSettings : undefined;
    }

    // Skip validation for remote access only updates on default agents
    const remoteAccessOnlyFields = [
      'remoteMcpEnabled',
      'remotePublicChatEnabled',
      'remotePublicChatDomain',
      'remotePublicChatUrl',
      'remoteAccessPublicKey',
      'publicationStatus',
    ];

    const isRemoteAccessOnlyUpdate =
      existingAgent.isDefault &&
      Object.keys(updates).every(key => remoteAccessOnlyFields.includes(key));

    if (!isRemoteAccessOnlyUpdate) {
      // Validate the updated configuration
      const validationResult = await this.validateAgentConfig(updatedAgent);
      if (!validationResult.isValid) {
        throw new Error(`Agent update validation failed: ${validationResult.errors.join(', ')}`);
      }
    }

    // Always persist the updated agent (validation already passed above)
    const normalizedAgent: AgentConfig = {
      ...updatedAgent,
      deletedAt: undefined,
    };

    this.userCreatedAgents.set(agentId, normalizedAgent);

    // Create a new version (skip for root-agent to avoid clutter)
    if (!this.isRootAgent(agentId)) {
      const changelog = `Updated ${Object.keys(updates).join(', ')}`;
      const agentVersion = this.createVersionFromAgent(normalizedAgent, changelog, previousVersion);
      await this.addAgentVersion(agentId, agentVersion);
    }

    // Persist to storage
    await this.saveAgentsToDisk();
    resolvedAgentCache.delete(agentId);
    verboseLog(`🔧 [AGENT-MANAGEMENT] Agent ${agentId} updated and persisted to disk`);
    verboseLog('🔧 [AGENT-MANAGEMENT] Updated agent:', {
      agentId,
      updates: Object.keys(updates),
      newVersion,
    });

    return updatedAgent;
  }

  // Delete an agent configuration
  async deleteAgent(agentId: string): Promise<boolean> {
    if (await isManagedAgentId(this.storageManager, agentId)) {
      throw new Error(
        `Agent "${agentId}" is managed by an Aglit pointer reference and cannot be deleted locally.`
      );
    }

    // root-agent cannot be deleted
    if (this.isRootAgent(agentId)) {
      throw new Error('Cannot delete root-agent');
    }

    const defaultAgent = this.getDefaultAgent(agentId);
    if (defaultAgent) {
      const now = new Date().toISOString();
      const existingOverride = this.userCreatedAgents.get(agentId);
      const tombstone: AgentConfig = {
        ...(existingOverride || {}),
        id: agentId,
        name: existingOverride?.name || defaultAgent.name || agentId,
        isDefault: true,
        categories: defaultAgent.categories,
        deletedAt: now,
        updatedAt: now,
        toolIds: existingOverride?.toolIds || defaultAgent.toolIds || [],
        toolIdToAgentSpecificToolContext:
          existingOverride?.toolIdToAgentSpecificToolContext ||
          defaultAgent.toolIdToAgentSpecificToolContext,
        securityConfig: existingOverride?.securityConfig || defaultAgent.securityConfig,
        shortDescription: existingOverride?.shortDescription || defaultAgent.shortDescription,
        systemPrompt: existingOverride?.systemPrompt || defaultAgent.systemPrompt,
        assets: this.normalizeAgentAssets(existingOverride?.assets || defaultAgent.assets),
      };

      this.userCreatedAgents.set(agentId, tombstone);
      resolvedAgentCache.delete(agentId);
      verboseLog('🗑️ [AGENT-MANAGEMENT] Soft-deleted default agent:', {
        agentId,
        timestamp: now,
      });
      await this.saveAgentsToDisk();
      return true;
    }

    const existingAgent = this.userCreatedAgents.get(agentId);
    if (existingAgent) {
      const now = new Date().toISOString();
      const tombstonedAgent: AgentConfig = {
        ...existingAgent,
        deletedAt: now,
        updatedAt: now,
      };
      this.userCreatedAgents.set(agentId, tombstonedAgent);
      resolvedAgentCache.delete(agentId);
      verboseLog('🗑️ [AGENT-MANAGEMENT] Soft-deleted agent:', { agentId, timestamp: now });
      await this.saveAgentsToDisk();
      return true;
    }

    throw new Error(`Cannot delete agent: ${agentId} not found`);
  }

  // Validate agent configuration
  private async validateAgentConfig(agentConfig: AgentConfig): Promise<{
    isValid: boolean;
    errors: string[];
    warnings: string[];
  }> {
    const errors: string[] = [];
    const warnings: string[] = [];

    // Basic required fields validation
    if (!agentConfig.id || agentConfig.id.trim() === '') {
      errors.push('Agent ID is required');
    }

    if (!agentConfig.name || agentConfig.name.trim() === '') {
      errors.push('Agent name is required');
    }

    const baseAgentId = normalizeBaseAgentId(agentConfig.baseAgentId);
    if (agentConfig.baseAgentId !== undefined && !baseAgentId) {
      errors.push('baseAgentId must be a non-empty string when provided');
    } else if (baseAgentId === agentConfig.id) {
      errors.push('baseAgentId cannot reference the same agent');
    }

    if (
      agentConfig.extendedSystemPrompt !== undefined &&
      typeof agentConfig.extendedSystemPrompt !== 'string'
    ) {
      errors.push('extendedSystemPrompt must be a string');
    }

    let resolvedBaseAgentForValidation: AgentConfig | null = null;
    if (baseAgentId) {
      resolvedBaseAgentForValidation = await this.getRawAgentById(baseAgentId, {
        skipReload: true,
      });
      if (!resolvedBaseAgentForValidation) {
        errors.push(`baseAgentId references a missing agent: ${baseAgentId}`);
      } else if (normalizeBaseAgentId(resolvedBaseAgentForValidation.baseAgentId)) {
        errors.push(
          'Base inheritance only supports one level. Base agent cannot also define baseAgentId.'
        );
      }
    }

    const hasSystemPrompt =
      typeof agentConfig.systemPrompt === 'string' && agentConfig.systemPrompt.trim() !== '';
    const hasExtendedSystemPrompt =
      typeof agentConfig.extendedSystemPrompt === 'string' &&
      agentConfig.extendedSystemPrompt.trim() !== '';

    if (!hasSystemPrompt && !hasExtendedSystemPrompt && !baseAgentId) {
      errors.push('Agent description is required');
    }

    if (agentConfig.toolIds !== undefined && !Array.isArray(agentConfig.toolIds)) {
      errors.push('toolIds must be an array');
    } else if (
      !baseAgentId &&
      Array.isArray(agentConfig.toolIds) &&
      agentConfig.toolIds.length === 0
    ) {
      warnings.push('Agent has no tools configured');
    }

    // Validate tool IDs exist in registry and auto-remove invalid ones
    if (Array.isArray(agentConfig.toolIds)) {
      const toolsProviderService = this.requireToolsProviderService();
      const invalidToolIds: ToolId[] = [];
      const validToolIds: ToolId[] = [];

      for (const toolId of agentConfig.toolIds) {
        const tool = await toolsProviderService.getTool(toolId);
        if (!tool) {
          invalidToolIds.push(toolId);
        } else {
          validToolIds.push(toolId);
        }
      }

      if (invalidToolIds.length > 0) {
        console.warn(
          `⚠️ [AGENT-VALIDATION] Removing invalid tool IDs from agent ${agentConfig.id || 'unknown'}:`,
          invalidToolIds.join(', ')
        );
        // Auto-fix by removing invalid tools
        agentConfig.toolIds = validToolIds;
        warnings.push(`Removed invalid tool IDs: ${invalidToolIds.join(', ')}`);
      }
    }

    const normalizedAssets = this.normalizeAgentAssets(agentConfig.assets);
    if (
      Array.isArray(agentConfig.assets) &&
      normalizedAssets.length !== agentConfig.assets.length
    ) {
      warnings.push('Removed invalid or duplicate asset entries');
    }
    agentConfig.assets = normalizedAssets;

    if (agentConfig.startDirectory !== undefined) {
      if (typeof agentConfig.startDirectory !== 'string') {
        errors.push('startDirectory must be a string');
      } else if (agentConfig.startDirectory.trim() === '') {
        warnings.push('startDirectory is empty and will be ignored');
      } else {
        const startDir = agentConfig.startDirectory.trim();
        const homeDir = require('os').homedir();

        // Security validation: warn about sensitive directory usage
        if (startDir === homeDir) {
          warnings.push(
            'startDirectory set to home directory - this may expose personal files. Consider using a project-specific directory instead.'
          );
        } else if (
          startDir.startsWith(homeDir + '/') &&
          !startDir.startsWith(PathManager.getUserDataPath()) &&
          !startDir.includes('/Projects/')
        ) {
          warnings.push(
            'startDirectory points to a subdirectory of home directory - ensure this is intentional and necessary.'
          );
        }

        // Check for root or system directories
        const systemPaths = ['/', '/bin', '/usr', '/System', '/Library', '/Applications'];
        if (
          systemPaths.some(sysPath => startDir === sysPath || startDir.startsWith(sysPath + '/'))
        ) {
          warnings.push(
            'startDirectory points to a system directory - this may have security implications.'
          );
        }
      }
    }

    if (agentConfig.toolTimeoutSeconds !== undefined) {
      if (agentConfig.toolTimeoutSeconds === null) {
        // Null means "inherit defaults" – leave as-is
      } else if (
        typeof agentConfig.toolTimeoutSeconds !== 'number' ||
        Number.isNaN(agentConfig.toolTimeoutSeconds)
      ) {
        errors.push('toolTimeoutSeconds must be a number');
      } else {
        const normalizedTimeout = Math.round(agentConfig.toolTimeoutSeconds);
        if (
          normalizedTimeout < MIN_TOOL_TIMEOUT_SECONDS ||
          normalizedTimeout > MAX_TOOL_TIMEOUT_SECONDS
        ) {
          errors.push(
            `toolTimeoutSeconds must be between ${MIN_TOOL_TIMEOUT_SECONDS} and ${MAX_TOOL_TIMEOUT_SECONDS}`
          );
        } else {
          agentConfig.toolTimeoutSeconds = normalizedTimeout;
        }
      }
    }

    if (
      agentConfig.enableAutopilotByDefault !== undefined &&
      typeof agentConfig.enableAutopilotByDefault !== 'boolean'
    ) {
      errors.push('enableAutopilotByDefault must be a boolean');
    }

    if (
      agentConfig.riskInstructions !== undefined &&
      typeof agentConfig.riskInstructions !== 'string'
    ) {
      errors.push('riskInstructions must be a string');
    }

    const effectiveToolIdsForContextValidation = new Set<string>([
      ...(Array.isArray(agentConfig.toolIds) ? agentConfig.toolIds : []),
      ...(Array.isArray(resolvedBaseAgentForValidation?.toolIds)
        ? (resolvedBaseAgentForValidation?.toolIds as string[])
        : []),
    ]);

    // Validate toolIdToAgentSpecificToolContext configuration
    if (agentConfig.toolIdToAgentSpecificToolContext) {
      for (const [toolId, toolContext] of Object.entries(
        agentConfig.toolIdToAgentSpecificToolContext
      )) {
        if (toolId !== '__default__' && !effectiveToolIdsForContextValidation.has(toolId)) {
          warnings.push(
            `toolIdToAgentSpecificToolContext contains tool '${toolId}' not in toolIds`
          );
        }

        if (toolContext) {
          // Validate custom description
          if (toolContext.customDescription && typeof toolContext.customDescription !== 'string') {
            errors.push(
              `toolIdToAgentSpecificToolContext.${toolId}.customDescription must be string`
            );
          }

          // Validate auto-execute setting
          if (toolContext.isReadOnly !== undefined) {
            const isBoolean = typeof toolContext.isReadOnly === 'boolean';
            const isStringList =
              Array.isArray(toolContext.isReadOnly) &&
              toolContext.isReadOnly.every(value => typeof value === 'string');
            if (!isBoolean && !isStringList) {
              errors.push(
                `toolIdToAgentSpecificToolContext.${toolId}.isReadOnly must be boolean or string[]`
              );
            }
          }

          // Validate security settings
          if (toolContext.securitySettings && typeof toolContext.securitySettings !== 'object') {
            errors.push(
              `toolIdToAgentSpecificToolContext.${toolId}.securitySettings must be object`
            );
          }

          if (toolContext.sampleUtterances !== undefined) {
            const isStringList =
              Array.isArray(toolContext.sampleUtterances) &&
              toolContext.sampleUtterances.every(value => typeof value === 'string');
            const isConfigList =
              Array.isArray(toolContext.sampleUtterances) &&
              toolContext.sampleUtterances.every(
                value =>
                  value &&
                  typeof value === 'object' &&
                  typeof (value as { utterance?: unknown }).utterance === 'string'
              );
            if (!isStringList && !isConfigList) {
              errors.push(
                `toolIdToAgentSpecificToolContext.${toolId}.sampleUtterances must be string[] or SampleUtteranceConfig[]`
              );
            }
          }

          const rawAllowedActions = (toolContext as Record<string, unknown>).allowedActions;
          if (rawAllowedActions !== undefined) {
            if (
              !Array.isArray(rawAllowedActions) ||
              !rawAllowedActions.every(value => typeof value === 'string')
            ) {
              errors.push(
                `toolIdToAgentSpecificToolContext.${toolId}.allowedActions must be string[]`
              );
            } else {
              const normalizedAllowedActions = normalizeAllowedActions(rawAllowedActions);
              if (normalizedAllowedActions === null) {
                errors.push(
                  `toolIdToAgentSpecificToolContext.${toolId}.allowedActions must be string[]`
                );
              } else if (normalizedAllowedActions.length !== rawAllowedActions.length) {
                warnings.push(
                  `toolIdToAgentSpecificToolContext.${toolId}.allowedActions has duplicates or empty values`
                );
              }
            }
          }
        }
      }
    }

    verboseLog('🔧 [AGENT-MANAGEMENT] Validated agent config:', {
      agentId: agentConfig.id,
      isValid: errors.length === 0,
      errorCount: errors.length,
      warningCount: warnings.length,
    });

    return {
      isValid: errors.length === 0,
      errors,
      warnings,
    };
  }

  async executeAgentTool(req: Request, res: Response) {
    if (req.body?.method === 'employee/tasks') {
      const request = getAuthenticatedEmployeeTaskDiscovery(req);
      if (!request)
        return res.status(403).json({ error: 'Authenticated employee discovery scope required' });
      try {
        const { readEmployeeTaskDiscovery } = await import('../devices/employee-task-discovery');
        return res
          .setHeader('Cache-Control', 'no-store')
          .json({ discovery: await readEmployeeTaskDiscovery(request) });
      } catch {
        return res.status(503).json({ error: 'Employee task discovery unavailable' });
      }
    }
    if (req.body?.method === 'employee/capacity') {
      const scope = getAuthenticatedEmployeeCapacity(req);
      if (!scope)
        return res.status(403).json({ error: 'Authenticated employee capacity scope required' });
      try {
        const { readEmployeeCapacity } = await import('../devices/employee-capacity');
        return res
          .setHeader('Cache-Control', 'no-store')
          .json({ capacity: await readEmployeeCapacity(scope) });
      } catch {
        return res.status(503).json({ error: 'Employee capacity unavailable' });
      }
    }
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
    const agentId =
      getEffectiveScopedToolExecutionAgentId(req.params?.agentId, req.body) ?? req.params?.agentId;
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
        requestSessionId = this.inferSessionIdFromToolArgs(args);
      }
      requestSessionPathHint =
        typeof _meta.sessionPath === 'string' && _meta.sessionPath.trim().length > 0
          ? _meta.sessionPath.trim()
          : undefined;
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
      // console.log(`🔑 [AgentManagementService] Tool execution session context:`, {
      //   toolName: rawToolName,
      //   extractedSessionId: requestSessionId,
      //   sources: {
      //     conversationSessionId: sessionIdFromConversationMeta,
      //     metaSessionId: sessionIdFromMeta,
      //     paramsContextSessionId: sessionIdFromParamsContext,
      //     bodyContextSessionId: sessionIdFromBodyContext,
      //   },
      //   agentId,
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

      // Handle versioned agent lookup
      const requestedVersion = _meta.agentVersion;
      let agentConfig = requestedVersion
        ? await this.getAgentByVersion(agentId, String(requestedVersion))
        : await this.getAgent(agentId);

      if (!agentConfig) {
        console.warn(
          `⚠️ [AgentManagementService] Agent not found in cache: ${agentId}. Reloading from disk.`
        );
        await this.reloadAgentsFromDiskIfStale(`executeAgentTool:${agentId}`);
        agentConfig = requestedVersion
          ? await this.getAgentByVersion(agentId, String(requestedVersion))
          : await this.getAgent(agentId);
      }

      if (!agentConfig && requestSessionId) {
        const agentRecoverySessionPath =
          requestSessionPathHint ||
          resolveSessionPath(this.storageManager, {
            sessionId: requestSessionId,
            agentId,
          });
        const sessionConfig = readSessionConfig(agentRecoverySessionPath);
        const workspaceId =
          typeof sessionConfig?.workspaceId === 'string' ? sessionConfig.workspaceId.trim() : '';
        if (workspaceId) {
          const managedAgent = await getManagedWorkspaceAgent(
            this.storageManager,
            workspaceId,
            agentId
          );
          if (managedAgent) {
            const inherited = await this.resolveAgentInheritance(managedAgent);
            agentConfig = this.ensureAlwaysEnabledTools(
              await this.applyReasonRequirementToSystemPrompt(
                await this.hydrateRootAgentTools(inherited)
              )
            );
          }
        }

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
              if (snapshot.id === agentId && !snapshot.deletedAt) {
                const inherited = await this.resolveAgentInheritance(snapshot);
                agentConfig = this.ensureAlwaysEnabledTools(
                  await this.applyReasonRequirementToSystemPrompt(
                    await this.hydrateRootAgentTools(inherited)
                  )
                );
              }
            } catch (error) {
              console.warn(
                `⚠️ [AgentManagementService] Session agent snapshot recovery failed for ${agentId}:`,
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
            agentConfig = this.ensureAlwaysEnabledTools({
              id: agentId,
              name:
                typeof sessionConfig?.agentName === 'string' &&
                sessionConfig.agentName.trim().length > 0
                  ? sessionConfig.agentName.trim()
                  : agentId,
              systemPrompt: '',
              toolIds: sessionToolIds as ToolId[],
              toolIdToAgentSpecificToolContext: {},
              providerSettings: sessionConfig?.providerSettings,
              version: sessionConfig?.agentVersion ?? undefined,
            } as AgentConfig);
          }
        }
      }

      if (!agentConfig && agentId !== ROOT_AGENT_ID) {
        try {
          const refreshedManagedSnapshot = await getManagedResourcesSnapshot(this.storageManager, {
            bustCache: true,
          });
          const managedAgent = refreshedManagedSnapshot.agents.find(entry =>
            managedAgentMatchesLookupId(entry, agentId)
          );
          if (managedAgent) {
            const inherited = await this.resolveAgentInheritance(managedAgent.agent);
            agentConfig = this.ensureAlwaysEnabledTools(
              await this.applyReasonRequirementToSystemPrompt(
                await this.hydrateRootAgentTools(inherited)
              )
            );
          }
        } catch (error) {
          console.warn(
            `⚠️ [AgentManagementService] Managed-agent cache refresh failed for ${agentId}:`,
            error instanceof Error ? error.message : error
          );
        }
      }

      if (!agentConfig) {
        const versionInfo = requestedVersion ? ` version ${requestedVersion}` : '';
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32001,
            message: `Agent${versionInfo} not found`,
          },
        };
        res.status(404).json(errorResponse);
        return;
      }

      const toolsProviderService = this.requireToolsProviderService();
      const agenttoolIds = Array.isArray(agentConfig.toolIds) ? agentConfig.toolIds : [];
      const sessionToolIds =
        requestSessionId && requestSessionId.trim().length > 0
          ? (() => {
              const sessionPath = path.join(
                PathManager.getUserDataPath(),
                'agents',
                agentId,
                'sessions',
                requestSessionId.trim()
              );
              return readSessionConfig(sessionPath)?.toolIds ?? [];
            })()
          : [];

      // Resolve the tool name to get the actual tool
      tool = await toolsProviderService.findTool(toolName);

      if (!tool) {
        console.warn(`[AgentManagementService] Tool not found: ${toolName} (agent=${agentId})`, {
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
          ? inferCustomToolIdFromBrowserTarget(args, agentId, requestSessionId)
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
      // Resource scope, generated inputs, action restrictions and approvals below
      // remain authoritative; retired execution never re-enters a legacy provider.
      if (getToolSchema(stableId)?.isRetired) {
        res.status(410).json({ jsonrpc: '2.0', id: req.body.id || null,
          error: { code: -32003, message: `Tool is retired: ${stableId}` } });
        return;
      }

      // Role comes from the loaded agent configuration, never request arguments.
      const historyScopeError = scopeManagerChatHistory({
        role: agentConfig.orgRole,
        agentId,
        toolId: stableId,
        args,
      });
      if (historyScopeError) {
        res.status(403).json({
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: { code: -32003, message: historyScopeError },
        });
        return;
      }

      // The authenticated session scopes assets; normalize legacy focus fields
      // before enforcing the current generated browser action schema.
      if (stableId === 'p1_browser' && hasApprovedParentCustomTool) {
        normalizeCustomBrowserToolInput(args);
      }

      const generatedInputValidation = stableId.startsWith('p1_')
        ? validateGeneratedToolInput(stableId, args, {
            authenticatedEmployeeDelegation: Boolean(getAuthenticatedEmployeeTaskDelegation(req)),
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
        await forwardTerminalRequestToOwner(req, res, this.storageManager, {
          agentId,
          sessionId: requestSessionId,
          toolId: stableId,
          args,
        })
      )
        return;

      // A terminal owner has accepted the authenticated, schema-validated
      // request. Inform its forwarding runtime before approval can hold the
      // final response open; this does not approve or execute the tool.
      if (stableId === 'p1_terminal') res.writeContinue?.();

      const { override: toolContextOverride, defaultOverride: defaultToolContextOverride } =
        this.resolveToolContextOverrides(agentConfig, tool, toolName);
      requestToolContext =
        this.mergeToolContexts(
          requestToolContext,
          defaultToolContextOverride,
          toolContextOverride
        ) || {};

      const allowedActions = this.resolveAllowedActionsForTool(agentConfig, tool, toolName);
      if (allowedActions !== null) {
        const requestedOperation = this.getToolOperation(args)?.toLowerCase();
        if (!requestedOperation) {
          const errorResponse = {
            jsonrpc: '2.0',
            id: req.body.id || null,
            error: {
              code: -32602,
              message: `Tool action is required for ${toolName} because allowedActions is configured for this agent`,
              data: {
                allowedActions,
              },
            },
          };
          res.status(400).json(errorResponse);
          return;
        }

        if (!allowedActions.includes(requestedOperation)) {
          const errorResponse = {
            jsonrpc: '2.0',
            id: req.body.id || null,
            error: {
              code: -32003,
              message: `Action "${requestedOperation}" is not allowed for tool ${toolName} on agent ${agentId}`,
              data: {
                allowedActions,
                requestedAction: requestedOperation,
              },
            },
          };
          res.status(403).json(errorResponse);
          return;
        }
      }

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

      normalizedToolReason = sanitizeToolReasonText(this.extractToolReason(args)) ?? null;
      normalizedToolRiskScore = this.extractToolRiskScore(args);
      const passwordToolRequested =
        normalizeToolIdentifier(toolName || tool.id || tool.name || '').toLowerCase() ===
        'p1_passwords';
      const passwordAction = this.getToolOperation(args)?.toLowerCase() || 'get';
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

      const reasonRequirement = this.resolveToolReasonRequirement(agentConfig, tool, toolName);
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
      const forceDesktopApprovalsForExecuteTools = this.isExecuteToolsWrapperAction({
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
          ? resolveSessionPath(this.storageManager, { sessionId: requestSessionId, agentId })
          : null);
      const consumerMode = consumerToolApprovalMode(
        approvalSessionPath ? readSessionConfig(approvalSessionPath)?.toolApprovalMode : null
      );
      if (consumerMode) enableDesktopApprovals = true;
      const toolApprovalMode =
        consumerMode ??
        (this.systemSettingsService
          ? await this.systemSettingsService.getToolApprovalMode()
          : 'all');
      const autoApproveSessionScopedFileRead = this.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: toolName || tool.id || tool.name || '',
        args,
        agentId,
        requestSessionId,
      });
      // Check both static agent config AND dynamic args for approval requirement
      const staticRequiresApproval = autoApproveSessionScopedFileRead
        ? false
        : this.toolRequiresApproval(agentConfig, tool, toolName, toolApprovalMode, args, {
            agentId,
            requestSessionId,
          });
      const operation = this.getToolOperation(args)?.toLowerCase();
      const neverRequiresApproval =
        autoApproveSessionScopedFileRead ||
        this.isNeverApprovalToolAction(
          toolName || tool.id || tool.name || '',
          operation,
          Boolean(consumerMode)
        ) ||
        (Boolean(consumerMode) &&
          this.isConsumerExecuteToolsApprovalExempt({
            toolName,
            args,
            agentId,
            requestSessionId,
          }));
      const intelligentPolicyRequiresApproval =
        toolApprovalMode === 'intelligent'
          ? this.resolveIntelligentApprovalPolicyRequiresApproval({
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
              readOnly: this.resolveAutoExecuteSetting(tool?.isReadOnly, operation) === true ||
                this.isCustomInvokeReadOnlyAction(args),
              riskScore: normalizedToolRiskScore,
              sensitive: intelligentPolicyRequiresApproval === true,
              policyRequiresApproval: intelligentPolicyRequiresApproval,
            })
          : !neverRequiresApproval && (staticRequiresApproval || dynamicRequiresApproval);
      if (consumerMode) {
        const schemaReadOnly = this.resolveAutoExecuteSetting(tool?.isReadOnly, operation) === true;
        const actionPolicy = this.resolveIntelligentApprovalPolicyRequiresApproval({
          tool,
          requestedToolName: toolName || tool.id || tool.name || '',
          args,
        });
        requiresApproval =
          !neverRequiresApproval &&
          consumerToolRequiresApproval({
            mode: consumerMode,
            readOnly: schemaReadOnly || this.isCustomInvokeReadOnlyAction(args),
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
        sessionPath = resolveSessionPath(this.storageManager, {
          sessionId: requestSessionId,
          agentId,
        });
      }

      if (persistToolExecutionRequested && requestSessionId && sessionPath) {
        await this.ensureSessionArtifactsForTool(
          agentConfig,
          agentId,
          requestSessionId,
          sessionPath
        );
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
      effectiveContext.agentId = agentId;
      if (requestSessionId) {
        effectiveContext.sessionId = requestSessionId;
      }
      (params as any).context = effectiveContext;
      if (requestSessionId) {
        (requestToolContext as any).sessionId = requestSessionId;
      }
      (requestToolContext as any).agentId = agentId;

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
        this.shouldHideToolExecutionFromConversation(_meta, toolName, args, sessionPath);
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
      const readActions: Record<string, readonly string[]> = {
        p1_file: ['view', 'search_paths', 'search_content'],
        p1_task: [
          'get',
          'list',
          'get_run',
          'list_runs',
          'get_active_count',
          'list_pending_approvals',
        ],
        p1_employee: ['list_pending_approvals'],
        p1_terminal: ['view', 'list', 'snapshot'],
        p1_system: ['get_chat_config'],
        p1_iphone: ['status', 'list'],
      };
      const isIndependentlyApprovedRead =
        !requiresApproval && readActions[toolName]?.includes(normalizedToolAction) === true;
      if (forceDesktopApprovalsForExecuteTools && !executeToolsChildCall) {
        args = await this.enrichExecuteToolsBatchPreviewArgs({
          agentId,
          sessionId: requestSessionId,
          agentConfig,
          toolApprovalMode,
          args,
          includePreview: true,
        });
        const toolsProvider = this.requireToolsProviderService();
        args = await this.hydrateMissingExecuteToolsChildPreviews({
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

      // Hard gate automation tool calls while an approval is already pending for the session.
      // This keeps the run loop paused until the user resolves the pending approval.
      if (
        requestSessionId &&
        !userInitiated &&
        (!hiddenToolCallRequested || Boolean(consumerMode)) &&
        !isApprovalResolverTool &&
        !sessionAutoApprove &&
        !neverRequiresApproval &&
        !executeToolsChildCall &&
        !isIndependentlyApprovedRead
      ) {
        const sessionPendingApprovals =
          this.toolApprovalService.listPendingApprovalsForSession(requestSessionId);
        if (sessionPendingApprovals.length > 0) {
          const sortedPendingApprovals = [...sessionPendingApprovals].sort((a, b) => {
            const requestedAtA = Date.parse(a.requestedAt || '');
            const requestedAtB = Date.parse(b.requestedAt || '');
            const safeA = Number.isFinite(requestedAtA) ? requestedAtA : 0;
            const safeB = Number.isFinite(requestedAtB) ? requestedAtB : 0;
            return safeB - safeA;
          });
          const latestPendingApproval = sortedPendingApprovals[0];

          // An unrelated tool call cannot decide older approvals. Reconciliation
          // retains their original evidence; only the normal decision path may resolve them.
          const pendingApprovalId = latestPendingApproval?.id ?? null;
          const pendingApprovalLabel =
            latestPendingApproval?.presentation?.displayName ||
            latestPendingApproval?.toolName ||
            'another tool';
          let dependencyApprovalResolved = false;
          if (pendingApprovalId) {
            verboseLog(
              '⏸️ [AgentManagementService] Blocking tool call until pending approval resolves:',
              {
                sessionId: requestSessionId,
                toolName,
                pendingApprovalId,
              }
            );
            // This request does not own the approval. A disconnected caller must
            // release its dependency waiter, without resolving the user's approval
            // or executing the abandoned tool when that approval later changes.
            const dependencyAbort = new AbortController();
            const onDependencyDisconnect = () => dependencyAbort.abort();
            req.once?.('aborted', onDependencyDisconnect);
            res.once?.('close', onDependencyDisconnect);
            if (req.aborted || res.destroyed) dependencyAbort.abort();
            let resolution;
            try {
              resolution = await this.toolApprovalService.waitForApprovalResolution(
                pendingApprovalId,
                {
                  pollIntervalMs: 500,
                  pollerKind: 'dependency_waiter',
                  abortSignal: dependencyAbort.signal,
                }
              );
              if (dependencyAbort.signal.aborted) {
                console.info(
                  '[AgentManagementService] Released disconnected approval dependency waiter',
                  {
                    sessionId: requestSessionId,
                    toolName,
                    pendingApprovalId,
                  }
                );
                return;
              }
            } finally {
              req.removeListener?.('aborted', onDependencyDisconnect);
              res.removeListener?.('close', onDependencyDisconnect);
            }

            const resolutionStatus =
              resolution.status === 'approved'
                ? 'approved'
                : resolution.status === 'rejected'
                  ? 'rejected'
                  : 'aborted';
            const rejectionReason = resolution.entry?.message?.trim();
            if (resolution.status === 'approved') {
              dependencyApprovalResolved = true;
              verboseLog(
                '✅ [AgentManagementService] Pending approval resolved; continuing blocked tool call',
                {
                  sessionId: requestSessionId,
                  toolName,
                  pendingApprovalId,
                }
              );
            } else {
              const resolutionText =
                resolution.status === 'rejected'
                  ? rejectionReason
                    ? `PENDING_APPROVAL_REJECTED: approval ${pendingApprovalId} was rejected (${rejectionReason}).`
                    : `PENDING_APPROVAL_REJECTED: approval ${pendingApprovalId} was rejected.`
                  : `PENDING_APPROVAL_ABORTED: approval ${pendingApprovalId} was aborted.`;
              const resolutionResult: CallToolResult = {
                content: [{ type: 'text', text: resolutionText }],
                isError: true,
                _meta: {
                  approvalRequired: true,
                  approvalStatus: resolutionStatus,
                  pendingApprovalId,
                  pendingApprovalCount: 1,
                  result: {
                    status: resolutionStatus,
                    pendingApprovalId,
                  },
                },
              };
              const resolutionResponse: JSONRPCResponse = {
                jsonrpc: '2.0',
                id: req.body.id || null,
                result: resolutionResult,
              };
              res.status(200).json(resolutionResponse);
              return;
            }
          }
          if (dependencyApprovalResolved) {
            verboseLog(
              '▶️ [AgentManagementService] Prior approval resolved; proceeding with blocked tool call',
              {
                sessionId: requestSessionId,
                toolName,
                pendingApprovalId,
              }
            );
          } else {
            const pendingResult: CallToolResult = {
              content: [
                {
                  type: 'text',
                  text: pendingApprovalId
                    ? `PENDING_APPROVAL: ${pendingApprovalLabel} is awaiting user approval. Resolve approval ${pendingApprovalId} before running additional tools.`
                    : `PENDING_APPROVAL: ${pendingApprovalLabel} is awaiting user approval. Resolve the pending approval before running additional tools.`,
                },
              ],
              isError: false,
              _meta: {
                approvalRequired: true,
                approvalStatus: 'pending',
                pendingApprovalId: pendingApprovalId ?? undefined,
                pendingApprovalCount: sessionPendingApprovals.length,
                result: {
                  status: 'pending_approval',
                  pendingApprovalId: pendingApprovalId ?? undefined,
                  pendingApprovalCount: sessionPendingApprovals.length,
                },
              },
            };
            const pendingResponse: JSONRPCResponse = {
              jsonrpc: '2.0',
              id: req.body.id || null,
              result: pendingResult,
            };
            res.status(200).json(pendingResponse);
            return;
          }
        }
      }
      // Delegation authenticates who may operate the employee task; it must not
      // authorize consequential tool actions on the requester's behalf. Explicit
      // high-risk approval requests still publish a native approval card and wait.
      const requiresRuntimeApproval = shouldRequireRuntimeToolApproval({
        credentialConsumption,
        consumerApprovalMode: consumerMode ?? undefined,
        authenticatedEmployeeTaskDelegation: Boolean(getAuthenticatedEmployeeTaskDelegation(req)),
        requiresApproval,
        enforceActionPolicy: toolApprovalMode === 'intelligent',
        enableDesktopApprovals,
        sessionAutoApprove,
        userInitiated,
        hiddenToolCallRequested: hiddenToolCallRequested && !consumerMode,
        executeToolsChildCall,
      });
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
            const toolsProvider = this.requireToolsProviderService();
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
        const toolPresentation = await this.applySchemaActionPresentation({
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
        const autoGeneratedApprovalRequest = this.isExecuteToolsWrapperAction({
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
        const streamIdentityHints = await this.resolvePendingApprovalStreamIdentity({
          agentId,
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
                agentId,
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
              ? '⚠️ [AgentManagementService] Ignoring invalid optional approval image'
              : '⚠️ [AgentManagementService] Approval image recommended but omitted',
            {
              toolName,
              resolvedToolId,
              agentId,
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
        verboseLog('🔐 [AgentManagementService] Tool approval prompt prepared', {
          toolName,
          resolvedToolId,
          agentId,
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
            const toolsProvider = this.requireToolsProviderService();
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
        argsWithPreview = await this.enrichPendingApprovalPreviewArgs({
          agentId,
          sessionId: requestSessionId,
          resolvedToolId,
          args,
          previewArgs: argsWithPreview,
        });
        pendingToolPreviewPayload = await this.enrichPendingApprovalPreviewPayload({
          agentId,
          sessionId: requestSessionId,
          resolvedToolId,
          args,
          previewPayload: pendingToolPreviewPayload,
        });
        if (args.sensitive_text === true) {
          argsWithPreview = sanitizeToolResponseForStorage(argsWithPreview);
        }
        const isSensitiveApproval = args.sensitive_text === true;
        const pendingEntry: PendingApprovalEntry = {
          // Persist ownership with the initial pending record, before notification can expose it.
          executionOwnerPid: process.pid,
          id: effectiveRequestedToolExecutionId ?? crypto.randomUUID(),
          agentId,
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
          : this.formatApprovalNotificationToolArgs(resolvedToolId, argsWithPreview);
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
                  (await this.getLiveStreamController()?.getLatestVisualFrameForIdentity({
                    agentId,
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
                agentId,
                sessionId: requestSessionId,
                sessionPath,
              });
            } catch (error) {
              verboseLog(
                '⚠️ [AgentManagementService] Could not resolve approval notification frame:',
                error
              );
            }
          }
          return createApprovalNotificationPreview({
            agentId,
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
        await this.logPendingApproval(
          agentId,
          toolName,
          argsWithPreview,
          pendingEntry,
          sessionPath
        );

        this.toolApprovalService.registerPendingApproval(pendingEntry);
        // Install the execution-owner waiter before publishing the approval card or awaiting
        // preview/notification work. A fast approval can otherwise consume the entry during
        // those awaits; the original MCP request then observes a missing entry as "aborted"
        // even though the approved tool already executed in the approval handler.
        const approvalResolutionPromise = this.toolApprovalService.waitForApprovalResolution(
          pendingEntry.id,
          {
            pollIntervalMs: 500,
            // No timeout - approvals wait indefinitely until user responds
          }
        );

        if (requestSessionId) {
          const pendingToolStartTimestamp = new Date().toISOString();
          const pendingStartMetadata: Record<string, unknown> = {
            provider: 'mcp',
            agentId,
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
          emitEventToSession(requestSessionId, pendingToolStartEvent);
          pendingToolStartEmitted = true;
          await this.annotateLiveStreamToolStart({
            agentId,
            sessionId: requestSessionId,
            toolName,
            resolvedToolId,
            args: argsWithPreview,
            toolExecutionId: pendingEntry.id,
            toolDisplayName,
            baseMetadata: pendingStartMetadata,
          });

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
                '[AgentManagementService] Failed to reactivate task for pending approval:',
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
              `🔕 [AgentManagementService] Skipping push notification - agent mode enabled:`,
              {
                toolName,
                toolDisplayName,
                sessionPath,
              }
            );
          } else {
            console.log(`🔔 [AgentManagementService] Tool approval notification:`, {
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
              await this.sendToolApprovalPushNotification(
                agentId,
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
              console.warn('[AgentManagementService] Approval notification delivery failed:', error);
            });
          }
        }

        verboseLog('⏸️ [AgentManagementService] Tool execution paused pending approval:', {
          toolName,
          agentId,
          sessionId: requestSessionId,
          toolExecutionId: pendingEntry.id,
        });

        // Poll for approval resolution instead of returning 202 immediately
        verboseLog('⏳ [AgentManagementService] Polling for approval resolution (non-stream):', {
          toolExecutionId: pendingEntry.id,
          toolName,
        });

        const approvalResult = await approvalResolutionPromise;

        if (approvalResult.status === 'rejected') {
          approvalStatusForMetadata = 'rejected';
          verboseLog('❌ [AgentManagementService] Approval rejected (non-stream):', {
            toolExecutionId: pendingEntry.id,
          });
          const rejectionReason = approvalResult.entry?.message?.trim();
          const rejectionResult = buildApprovalRejectionFollowUpResult(rejectionReason);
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
          verboseLog('🛑 [AgentManagementService] Approval polling aborted (non-stream):', {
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

        // Another generation may already have completed this exact execution. Return its
        // durable result to the original MCP caller instead of performing the action twice.
        if (approvalResult.entry?.resolvedResult) {
          res.status(200).json({
            jsonrpc: '2.0',
            id: req.body.id || null,
            result: approvalResult.entry.resolvedResult,
          });
          return;
        }

        // Approved! Emit resolved event and fall through to execute the tool
        verboseLog('✅ [AgentManagementService] Approval granted, executing tool (non-stream):', {
          toolExecutionId: pendingEntry.id,
          toolName,
        });

        // Fall through to execute the tool below (don't return)
        pendingToolExecutionIdFromApproval = pendingEntry.id;
        if (
          this.isExecuteToolsWrapperAction({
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
        this.resolveAutoExecuteSetting(tool?.isReadOnly, operation) === true;
      const configuredToolTimeoutMs = this.resolveToolTimeoutMillis(agentConfig, toolName, args);
      const toolTimeoutMs = awaitUiReadResult
        ? Math.min(configuredToolTimeoutMs ?? 25_000, 25_000)
        : configuredToolTimeoutMs;
      const toolTimeoutSeconds =
        toolTimeoutMs === null ? null : Math.max(1, Math.round(toolTimeoutMs / 1000));
      const timeoutLabel = toolTimeoutSeconds === null ? '∞' : `${toolTimeoutSeconds}s`;
      verboseLog(
        `🔧 [AgentManagementService] Starting tool execution: ${toolName} (timeout: ${timeoutLabel})`
      );

      toolExecutionIdForNonStreaming =
        pendingToolExecutionIdFromApproval ??
        effectiveRequestedToolExecutionId ??
        crypto.randomUUID();
      toolStartTimeMs = Date.now();
      const preExecMs = toolStartTimeMs - executeStart;
      // Log ALL tool timings to file for debugging (async to not block)
      const perfLog = `[${new Date().toISOString()}] ${toolName}: preExec=${preExecMs}ms\n`;
      appendToolPerformanceLog(perfLog);
      const toolExecutionId = toolExecutionIdForNonStreaming;
      const toolStartIso = new Date(toolStartTimeMs).toISOString();
      const hideToolExecutionFromConversation = this.shouldHideToolExecutionFromConversation(
        _meta,
        toolName,
        args,
        sessionPath
      );
      const persistToolExecution = persistToolExecutionRequested;
      persistToolExecutionForNonStreaming = persistToolExecution;
      const shouldAutoResumeAfterDirectToolExecution =
        !getAuthenticatedEmployeeTaskDelegation(req) &&
        this.shouldAutoResumeDirectToolSession({
          meta: _meta,
          sessionId: requestSessionId,
          toolName,
          toolArgs: args,
          hasProviderOwner: getActiveProviderInvocations(true, 'runtime').some(
            invocation =>
              invocation.sessionId === requestSessionId && invocation.agentId === agentId
          ),
        });

      const toolSource = _meta?.source === 'user' ? 'user' : 'automation';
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
      const toolPresentation = await this.applySchemaActionPresentation({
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
        agentId,
        sessionId: requestSessionId ?? null,
        isExecuting: true,
        source: toolSource,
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
          data: args.sensitive_text === true ? sanitizeToolResponseForStorage(data) : data,
        });
        // Don't warn for 'hidden' sessions - this is expected behavior
        if (!emitted && requestSessionId !== 'hidden') {
          console.warn(
            `⚠️ [AgentManagementService] Failed to emit ${eventType} event to session:`,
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
        await this.annotateLiveStreamToolStart({
          agentId,
          sessionId: requestSessionId,
          toolName,
          resolvedToolId: resolvedToolIdForMetadata,
          args,
          toolExecutionId,
          toolDisplayName,
          baseMetadata,
        });
      }

      // Write initial tool-use file with isExecuting: true
      if (sessionPath && persistToolExecution) {
        await this.logToolExecutionStart(agentId, toolName, args, sessionPath, {
          toolExecutionId,
          timestamp: toolStartIso,
          displayName: toolDisplayName,
          metadata: toolMetadataForLogs,
        });
      }

      const runDeferredSuccessHandling = async (deferredResult: CallToolResult): Promise<void> => {
        verboseLog(`✅ [AgentManagementService] Deferred tool execution completed: ${toolName}`);

        if (requestedChatTitle && sessionPath && requestSessionId) {
          void updateSessionTitle(sessionPath, requestedChatTitle).then(appliedTitle => {
            if (appliedTitle) {
              setSessionTitle(requestSessionId!, appliedTitle);
              void container
                .resolve(TaskService)
                .syncChatSessionTaskMetadata(requestSessionId!, { title: appliedTitle })
                .catch(error => {
                  console.warn('[AgentManagementService] Failed to sync chat task title:', error);
                });
              emitEventToSession(requestSessionId!, {
                type: 'session_title_updated',
                title: appliedTitle,
                timestamp: new Date().toISOString(),
              });
            }
          });
        }

        const resultMeta =
          deferredResult && typeof deferredResult === 'object' && (deferredResult as any)._meta;
        const resolvedDisplayName =
          resultMeta && typeof resultMeta.displayName === 'string' && resultMeta.displayName.trim()
            ? resultMeta.displayName.trim()
            : toolDisplayName;

        // Persist the terminal tool result before publishing completion or starting a provider
        // continuation. Approval owners can outlive the provider process that requested the tool;
        // resuming from an event that raced this write reconstructs the stale PENDING_EXECUTION
        // state and makes a completed approval appear permanently stuck.
        let approvalResultPersisted = false;
        if (sessionPath && persistToolExecution) {
          const logStart = Date.now();
          await this.logToolExecution(agentId, toolName, args, deferredResult, sessionPath, {
            toolExecutionId,
            displayName: toolDisplayName,
            metadata: toolMetadataForLogs,
          })
            .then(() => {
              approvalResultPersisted = true;
            })
            .catch(error => {
              console.warn('⚠️ [AgentManagementService] Failed to log tool execution:', error);
            });
          const logMs = Date.now() - logStart;
          if (logMs > 250) {
            console.log(
              `[ToolLatency] tool_log session=${requestSessionId ?? 'unknown'} tool=${toolName} durationMs=${logMs}`
            );
          }
        }

        const toolDurationMs = Date.now() - toolStartTimeMs;
        console.log(
          `[ToolLatency] tool_complete session=${requestSessionId ?? 'unknown'} tool=${toolName} durationMs=${toolDurationMs} toolExecutionId=${toolExecutionId}`
        );
        emitToolEvent('tool_complete', {
          id: toolExecutionId,
          toolName,
          displayName: resolvedDisplayName,
          arguments: args,
          result: deferredResult,
          isError: deferredResult?.isError === true,
          timestamp: new Date().toISOString(),
          metadata: {
            ...baseMetadata,
            displayName: resolvedDisplayName,
            isExecuting: false,
            durationMs: toolDurationMs,
          },
        });

        if (persistToolExecution) {
          verboseLog(`🔄 [AgentManagementService] Syncing remote snapshots for: ${toolName}`);
          const snapshotSyncStart = Date.now();
          void this.syncRemoteSnapshotsAfterTool(
            agentId,
            requestSessionId,
            toolName,
            deferredResult
          )
            .then(() => {
              const syncMs = Date.now() - snapshotSyncStart;
              if (syncMs > 250) {
                console.log(
                  `[ToolLatency] remote_snapshot_sync session=${requestSessionId ?? 'unknown'} tool=${toolName} durationMs=${syncMs}`
                );
              }
              verboseLog(`✅ [AgentManagementService] Remote snapshots synced for: ${toolName}`);
            })
            .catch(() => {
              // syncRemoteSnapshotsAfterTool already logs failures
            });
        }

        if (persistToolExecution && deferredResult?.isError && this.agentLearningService) {
          const deferredErrorMessage = (() => {
            const contentArray = Array.isArray(deferredResult.content)
              ? deferredResult.content
              : [];
            const textBlock = contentArray.find(
              item => item && typeof item === 'object' && (item as any).type === 'text'
            ) as { text?: string } | undefined;
            return textBlock?.text?.trim() || 'Tool execution failed';
          })();
          void this.agentLearningService.handleToolFailure({
            agentId,
            sessionId: requestSessionId,
            toolId: tool?.id || toolName,
            toolName,
            toolDisplayName: toolDisplayName,
            toolDescription: tool?.description,
            toolArgs: args.sensitive_text === true ? sanitizeToolResponseForStorage(args) : args,
            errorMessage: deferredErrorMessage,
            toolReason: normalizedToolReason,
          });
        }

        if (
          (shouldAutoResumeAfterDirectToolExecution ||
            (pendingToolExecutionIdFromApproval && approvalResultPersisted)) &&
          requestSessionId &&
          sessionPath &&
          !this.isSessionProviderActive(requestSessionId)
        ) {
          void this.resumeAfterDeferredToolCompletion({
            agentId,
            sessionId: requestSessionId,
            sessionPath,
            toolName,
            toolResult: deferredResult,
          });
        }
      };

      const runDeferredErrorHandling = async (deferredError: unknown): Promise<void> => {
        let approvalResultPersisted = false;
        console.error('Execute tool error (deferred):', deferredError);
        const deferredErrorMessage =
          deferredError instanceof Error ? deferredError.message : 'Failed to execute tool';

        if (persistToolExecution && this.agentLearningService && tool) {
          void this.agentLearningService.handleToolFailure({
            agentId,
            sessionId: requestSessionId,
            toolId: tool.id || toolName,
            toolName,
            toolDisplayName: toolDisplayName,
            toolDescription: tool.description,
            toolArgs: args.sensitive_text === true ? sanitizeToolResponseForStorage(args) : args,
            errorMessage: deferredErrorMessage,
            toolReason: normalizedToolReason,
          });
        }

        if (requestSessionId) {
          const errorMetadata: Record<string, unknown> = {
            provider: 'mcp',
            agentId,
            sessionId: requestSessionId,
            toolExecutionId,
            isExecuting: false,
          };

          const errorPayload = {
            id: toolExecutionId,
            toolName,
            displayName: toolDisplayName,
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

          emitToolEvent('tool_complete', errorPayload);
          emitToolEvent('tool_error', {
            ...errorPayload,
            error: deferredErrorMessage,
          });
        }

        if (sessionPath && persistToolExecution) {
          const errorResult = {
            isError: true,
            content: [
              {
                type: 'text',
                text: deferredErrorMessage,
              },
            ],
          };
          await this.logToolExecution(agentId, toolName, args, errorResult, sessionPath, {
            toolExecutionId,
            message: deferredErrorMessage,
            displayName: toolDisplayName,
            metadata: toolMetadataForLogs,
          })
            .then(() => {
              approvalResultPersisted = true;
            })
            .catch(logError => {
              console.warn(
                '⚠️ [AgentManagementService] Failed to log errored tool execution:',
                logError
              );
            });
        }

        if (
          (shouldAutoResumeAfterDirectToolExecution ||
            (pendingToolExecutionIdFromApproval && approvalResultPersisted)) &&
          requestSessionId &&
          sessionPath &&
          !this.isSessionProviderActive(requestSessionId)
        ) {
          void this.resumeAfterDeferredToolCompletion({
            agentId,
            sessionId: requestSessionId,
            sessionPath,
            toolName,
            toolResult: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: deferredErrorMessage,
                },
              ],
            },
          });
        }
      };

      // Reject before allocating a timer: a stopped request never enters the
      // execution cleanup below.
      if (!isStoppedSessionResumeControl) {
        this.throwIfSessionStopped(
          requestSessionId,
          'Tool execution cancelled due to session stop'
        );
      }
      let timeoutHandle: NodeJS.Timeout | null = null;
      let timeoutPromise: Promise<CallToolResult> | null = null;
      let cancellationController: AbortController | null = null;
      if (toolTimeoutMs !== null) {
        timeoutPromise = new Promise<CallToolResult>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            const errorMessage = `Tool execution timed out after ${timeoutLabel}`;
            console.error(
              `⏱️  [AgentManagementService] Tool timeout: ${toolName} (${timeoutLabel})`
            );
            cancellationController?.abort(new ToolExecutionCancelledError(errorMessage));
            reject(new Error(errorMessage));
          }, toolTimeoutMs);
        });
      }

      cancellationController = this.registerActiveToolExecution(
        requestSessionId,
        toolExecutionId,
        toolName,
        args
      );
      const abortSignal = cancellationController?.signal;
      let abortListener: (() => void) | null = null;
      const cancellationPromise =
        abortSignal !== undefined
          ? new Promise<CallToolResult>((_, reject) => {
              abortListener = () => {
                abortSignal.removeEventListener('abort', abortListener!);
                const abortReason =
                  abortSignal.reason instanceof Error
                    ? abortSignal.reason
                    : new ToolExecutionCancelledError('Tool execution cancelled');
                reject(abortReason);
              };
              abortSignal.addEventListener('abort', abortListener);
            })
          : null;

      const executeToolPromise = (async (): Promise<CallToolResult> => {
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
        if (this.systemSettingsService) {
          try {
            const settings = await this.systemSettingsService.getSettings();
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
        const requestScopedModelProxyToken =
          typeof req.headers['x-aglit-model-proxy-token'] === 'string' &&
          req.headers['x-aglit-model-proxy-token'].trim().length > 0
            ? req.headers['x-aglit-model-proxy-token'].trim()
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
        const executionContext = {
          // Only the native approval resolution above may authorize credential consumption.
          approvedExecution: approvalStatusForMetadata === 'approved',
          employeeTaskDelegation: getAuthenticatedEmployeeTaskDelegation(req),
          id: toolExecutionId ?? crypto.randomUUID(),
          persistExecution: persistToolExecutionRequested,
          agentId,
          toolContext: requestToolContext,
          sessionId: requestSessionId,
          taskId: cachedSessionConfig?.taskId,
          userId:
            typeof (req as any).remoteUser?.id === 'string'
              ? (req as any).remoteUser.id
              : undefined,
          isRemoteSession: Boolean((req as any).remoteSession),
          publicApiAccessToken: requestScopedModelProxyToken ?? requestScopedUserToken,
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
            localSdkOperator: isAuthenticatedLocalSdkRequest(req),
            remoteAuth: authenticatedSenderEmail
              ? { userEmail: authenticatedSenderEmail }
              : undefined,
            userInitiated,
          },
          source: typeof _meta?.source === 'string' ? _meta.source : undefined,
        };
        if (resolvedChatProvider === 'aglit' || toolName === 'p1_chat' || toolName === 'p1_task') {
          appendAglitProxyDebugLog('agent_management_execute_tool', {
            toolName,
            agentId,
            requestSessionId,
            resolvedChatProvider,
            hasModelProxyToken: Boolean(requestScopedModelProxyToken),
            hasUserToken: Boolean(requestScopedUserToken),
            hasPublicApiAccessToken:
              typeof executionContext.publicApiAccessToken === 'string' &&
              executionContext.publicApiAccessToken.length > 0,
          });
        }
        // console.log(`🛠️  [AgentManagementService] Executing tool with context:`, {
        //   toolName,
        //   contextAgentId: executionContext.agentId,
        //   contextSessionId: executionContext.sessionId,
        // });
        // Strip internal flags from args before passing to the tool
        const cleanedArgs = { ...args };
        delete cleanedArgs.__userInitiated;
        delete cleanedArgs.__customToolInvokeReadOnly;
        delete cleanedArgs.x_aglit_ai_set_chat_title;
        delete cleanedArgs.x_aglit_ai_tool_approval_image;
        const executionPromise = toolsProviderService.executeTool(
          toolName, // Use toolName which is the full tool ID
          cleanedArgs,
          executionContext
        );
        const racePromises: Array<Promise<CallToolResult>> = [executionPromise];
        if (timeoutPromise) {
          racePromises.push(timeoutPromise);
        }
        if (cancellationPromise) {
          racePromises.push(cancellationPromise);
        }
        const executionResult =
          racePromises.length > 1 ? await Promise.race(racePromises) : await executionPromise;
        const execMs = Date.now() - toolStartTimeMs;
        // Log tool execution time to file (async to not block)
        appendToolPerformanceLog(
          `[${new Date().toISOString()}] ${toolName}: exec=${execMs}ms, total=${Date.now() - executeStart}ms\n`
        );
        return executionResult;
      })().finally(() => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
          timeoutHandle = null;
        }
        if (abortListener && abortSignal) {
          abortSignal.removeEventListener('abort', abortListener);
        }
        this.unregisterActiveToolExecution(requestSessionId, toolExecutionId);
      });

      const responseSoftTimeoutMs = awaitUiReadResult
        ? null
        : this.resolveToolResponseSoftTimeoutMillis(toolName, args, {
            userInitiated,
            source: typeof _meta?.source === 'string' ? _meta.source : null,
          });
      let responseSoftTimeoutHandle: NodeJS.Timeout | null = null;
      let deferredRecoveryHandle: NodeJS.Timeout | null = null;
      let deferredRecoverySeconds: number | null = null;
      if (responseSoftTimeoutMs !== null) {
        const responseSoftTimeoutPromise = new Promise<'soft_timeout'>(resolve => {
          responseSoftTimeoutHandle = setTimeout(
            () => resolve('soft_timeout'),
            responseSoftTimeoutMs
          );
        });

        const softTimeoutOutcome = await Promise.race([
          executeToolPromise.then(
            () => 'completed' as const,
            () => 'completed' as const
          ),
          responseSoftTimeoutPromise,
        ]);

        if (softTimeoutOutcome === 'soft_timeout') {
          const softTimeoutSeconds = Math.max(1, Math.round(responseSoftTimeoutMs / 1000));
          const pendingToolUseFilePath = this.toolExecutionFileMap.get(toolExecutionId) ?? null;
          const pendingSessionAssetPath = this.buildToolUseSessionAssetPath(
            agentId,
            requestSessionId,
            sessionPath,
            pendingToolUseFilePath
          );

          console.warn(
            `⏳ [AgentManagementService] Tool response soft-timeout: ${toolName} (${softTimeoutSeconds}s), execution continues in background`
          );
          await stampDeferredToolSoftTimeout({
            toolUseFilePath: pendingToolUseFilePath,
            toolExecutionId,
            timeoutMs: responseSoftTimeoutMs,
          });

          const deferredRecoveryMs = this.resolveDeferredToolRecoveryTimeoutMillis(
            toolName,
            args,
            toolTimeoutMs,
            responseSoftTimeoutMs
          );
          if (deferredRecoveryMs !== null && cancellationController && requestSessionId) {
            const recoverySessionId = requestSessionId;
            deferredRecoverySeconds = Math.max(1, Math.round(deferredRecoveryMs / 1000));
            deferredRecoveryHandle = setTimeout(() => {
              if (!this.activeToolExecutions.get(recoverySessionId)?.has(toolExecutionId)) {
                return;
              }
              const reason = `Deferred tool execution exceeded recovery timeout (${deferredRecoverySeconds}s)`;
              console.warn(
                `⛑️ [AgentManagementService] Auto-cancelling deferred tool execution: ${toolName} (${toolExecutionId}) after ${deferredRecoverySeconds}s`
              );
              try {
                cancellationController.abort(new ToolExecutionCancelledError(reason));
              } catch (abortError) {
                console.warn(
                  '⚠️ [AgentManagementService] Failed to auto-cancel deferred tool execution:',
                  abortError
                );
              }
            }, deferredRecoveryMs);
          }

          const clearDeferredRecoveryHandle = () => {
            if (deferredRecoveryHandle) {
              clearTimeout(deferredRecoveryHandle);
              deferredRecoveryHandle = null;
            }
          };

          void executeToolPromise
            .then(async deferredResult => {
              await runDeferredSuccessHandling(deferredResult);
            })
            .catch(async deferredError => {
              await runDeferredErrorHandling(deferredError);
            })
            .finally(clearDeferredRecoveryHandle);

          const pendingReceipt = buildDeferredPendingReceipt({
            toolExecutionId,
            toolName,
            timeoutMs: responseSoftTimeoutMs,
            recoveryTimeoutMs:
              deferredRecoveryHandle && deferredRecoverySeconds !== null
                ? deferredRecoverySeconds * 1000
                : null,
            sessionAssetPath: pendingSessionAssetPath,
          });

          const timeoutResult: CallToolResult = {
            content: [{ type: 'text', text: JSON.stringify(pendingReceipt) }],
            isError: false,
            _meta: {
              executionId: toolExecutionId,
              deferred: true,
              timedOut: true,
              timeoutMs: responseSoftTimeoutMs,
              isExecuting: true,
              ...(pendingSessionAssetPath
                ? { toolUseSessionAssetPath: pendingSessionAssetPath }
                : {}),
            },
          };

          const timeoutResponse: JSONRPCResponse = {
            jsonrpc: '2.0',
            id: req.body.id || null,
            result: timeoutResult,
          };
          res.status(200).json(timeoutResponse);
          return;
        }
      }

      if (responseSoftTimeoutHandle) {
        clearTimeout(responseSoftTimeoutHandle);
        responseSoftTimeoutHandle = null;
      }

      const result = await executeToolPromise;
      verboseLog(`✅ [AgentManagementService] Tool execution completed: ${toolName}`);

      // Apply chat title if requested via x_aglit_ai_set_chat_title
      if (requestedChatTitle && sessionPath && requestSessionId) {
        void updateSessionTitle(sessionPath, requestedChatTitle).then(appliedTitle => {
          if (appliedTitle) {
            setSessionTitle(requestSessionId!, appliedTitle);
            void container
              .resolve(TaskService)
              .syncChatSessionTaskMetadata(requestSessionId!, { title: appliedTitle })
              .catch(error => {
                console.warn('[AgentManagementService] Failed to sync chat task title:', error);
              });
            emitEventToSession(requestSessionId!, {
              type: 'session_title_updated',
              title: appliedTitle,
              timestamp: new Date().toISOString(),
            });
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
        verboseLog(`🔄 [AgentManagementService] Syncing remote snapshots for: ${toolName}`);
        const snapshotSyncStart = Date.now();
        void this.syncRemoteSnapshotsAfterTool(agentId, requestSessionId, toolName, result)
          .then(() => {
            const syncMs = Date.now() - snapshotSyncStart;
            if (syncMs > 250) {
              console.log(
                `[ToolLatency] remote_snapshot_sync session=${requestSessionId ?? 'unknown'} tool=${toolName} durationMs=${syncMs}`
              );
            }
            verboseLog(`✅ [AgentManagementService] Remote snapshots synced for: ${toolName}`);
          })
          .catch(() => {
            // syncRemoteSnapshotsAfterTool already logs failures
          });
      }

      // Result should already be in MCP format
      const mcpResult: CallToolResult = result;

      if (persistToolExecution && mcpResult?.isError && this.agentLearningService) {
        const errorMessage = (() => {
          const contentArray = Array.isArray(mcpResult.content) ? mcpResult.content : [];
          const textBlock = contentArray.find(
            item => item && typeof item === 'object' && (item as any).type === 'text'
          ) as { text?: string } | undefined;
          return textBlock?.text?.trim() || 'Tool execution failed';
        })();
        void this.agentLearningService.handleToolFailure({
          agentId,
          sessionId: requestSessionId,
          toolId: tool?.id || toolName,
          toolName,
          toolDisplayName: toolDisplayName,
          toolDescription: tool?.description,
          toolArgs: args.sensitive_text === true ? sanitizeToolResponseForStorage(args) : args,
          errorMessage,
          toolReason: normalizedToolReason,
        });
      }

      verboseLog(`🔍 [AgentManagementService] Tool execution logging:`, {
        toolName,
        hasMeta: !!_meta,
        requestSessionId,
        sessionPath,
        willLog: !!sessionPath && persistToolExecution,
      });
      let approvalResultPersisted = false;
      if (sessionPath && persistToolExecution) {
        const logStart = Date.now();
        const toolLogPromise = this.logToolExecution(
          agentId,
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
            approvalResultPersisted = true;
            const logMs = Date.now() - logStart;
            if (logMs > 250) {
              console.log(
                `[ToolLatency] tool_log session=${requestSessionId ?? 'unknown'} tool=${toolName} durationMs=${logMs}`
              );
            }
          })
          .catch(error => {
            console.warn('⚠️ [AgentManagementService] Failed to log tool execution:', error);
          });
        if (pendingToolExecutionIdFromApproval) {
          // Recovery must reconstruct the completed call, never its old approval record.
          await toolLogPromise;
        }
      } else if (persistToolExecution) {
        console.warn(
          '⚠️ [AgentManagementService] Missing session path for tool logging (non-streaming).',
          {
            agentId,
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

      res.json(response);
      if (
        pendingToolExecutionIdFromApproval &&
        approvalResultPersisted &&
        requestSessionId &&
        sessionPath &&
        !this.isSessionProviderActive(requestSessionId)
      ) {
        // The MCP waiter can outlive the provider that requested approval. Its response
        // no longer wakes that provider; recover the original chat through the shared queue.
        await this.resumeAfterDeferredToolCompletion({
          agentId,
          sessionId: requestSessionId,
          sessionPath,
          toolName,
          toolResult: mcpResult,
        }).catch(error => {
          console.warn('[AgentManagementService] Failed to recover approved tool owner:', error);
        });
      }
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

      if (persistToolExecutionForNonStreaming && this.agentLearningService && tool) {
        void this.agentLearningService.handleToolFailure({
          agentId,
          sessionId: requestSessionId,
          toolId: tool.id || toolName,
          toolName,
          toolDisplayName: toolDisplayNameForError,
          toolDescription: tool.description,
          toolArgs: args.sensitive_text === true ? sanitizeToolResponseForStorage(args) : args,
          errorMessage,
          toolReason: normalizedToolReason,
        });
      }

      const toolExecutionId = toolExecutionIdForNonStreaming;
      if (
        persistToolExecutionForNonStreaming &&
        requestSessionId &&
        toolExecutionId &&
        emitToolEventFn
      ) {
        const errorMetadata: Record<string, unknown> = {
          provider: 'mcp',
          agentId,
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

      let approvalErrorPersisted = false;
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
        await this.logToolExecution(agentId, toolName, args, errorResult, sessionPath, {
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
          .then(() => {
            approvalErrorPersisted = true;
          })
          .catch(logError => {
            console.warn(
              '⚠️ [AgentManagementService] Failed to log errored tool execution:',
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
      if (
        pendingToolExecutionIdFromApproval &&
        approvalErrorPersisted &&
        requestSessionId &&
        sessionPath &&
        !this.isSessionProviderActive(requestSessionId)
      ) {
        await this.resumeAfterDeferredToolCompletion({
          agentId,
          sessionId: requestSessionId,
          sessionPath,
          toolName,
          toolResult: { isError: true, content: [{ type: 'text', text: errorMessage }] },
        }).catch(recoveryError => {
          console.warn(
            '[AgentManagementService] Failed to recover approved tool owner:',
            recoveryError
          );
        });
      }
    }
  }

  /** Internal provider result observer: records what already executed, never executes a tool. */
  async recordProviderNativeToolResult(params: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    executionId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    result: CallToolResult;
    metadata: Record<string, unknown>;
  }): Promise<void> {
    const executionId = `codex-native-${crypto.createHash('sha256')
      .update(`${params.sessionId}:${params.executionId}`).digest('hex')}`;
    await this.logToolExecution(params.agentId, params.toolName, params.arguments,
      params.result, params.sessionPath, {
        toolExecutionId: executionId,
        displayName: String(params.metadata.displayName),
        metadata: params.metadata,
        throwOnError: true,
      });
    emitEventToSession(params.sessionId, {
      type: 'tool_complete', provider: 'codex', data: {
        id: executionId, toolName: params.toolName,
        arguments: params.arguments, result: params.result,
        timestamp: new Date().toISOString(), metadata: params.metadata,
      },
    });
  }

  async recordRemoteMcpToolExecution(params: {
    agentId: string;
    sessionId: string;
    toolName: string;
    args: Record<string, any>;
    result: CallToolResult;
  }): Promise<void> {
    const { agentId, sessionId, toolName, args, result } = params;

    if (!agentId || !sessionId) {
      return;
    }

    try {
      const sessionPath = resolveSessionPath(this.storageManager, { sessionId });

      if (!sessionPath || !fs.existsSync(sessionPath)) {
        console.warn(
          `⚠️ [AgentManagementService] Remote MCP session path missing; skipping log for ${toolName}`
        );
        return;
      }

      // Look up tool for display name
      const toolsProviderService = this.requireToolsProviderService();
      const tool = await toolsProviderService.findTool(toolName);
      let toolDisplayName = normalizeOptionalString(tool?.displayName) ?? toolName;
      let resolvedToolId = normalizeOptionalString(tool?.id) ?? toolName;
      let toolAppIcon =
        normalizeOptionalString(tool?.appIcon) ??
        resolveWebsiteFaviconUrl(normalizeOptionalString(tool?.website));

      const toolPresentation = await this.applySchemaActionPresentation({
        toolName,
        args,
        displayName: toolDisplayName,
        resolvedToolId,
        appIcon: toolAppIcon,
      });
      toolDisplayName = toolPresentation.displayName;
      resolvedToolId = toolPresentation.resolvedToolId;
      toolAppIcon = toolPresentation.appIcon;

      await this.logToolExecution(agentId, toolName, args, result, sessionPath, {
        toolExecutionId: `remote-mcp-${crypto.randomUUID()}`,
        displayName: toolDisplayName,
        metadata: {
          resolvedToolId,
          ...(toolPresentation.actionLabel ? { actionLabel: toolPresentation.actionLabel } : {}),
          ...(toolPresentation.appId ? { appId: toolPresentation.appId } : {}),
          ...(toolPresentation.desktopAppleBundleId
            ? { desktopAppleBundleId: toolPresentation.desktopAppleBundleId }
            : {}),
          ...(toolAppIcon ? { appIcon: toolAppIcon } : {}),
        },
      });
    } catch (error) {
      console.warn(
        `⚠️ [AgentManagementService] Failed to log remote MCP tool execution for ${toolName}:`,
        error
      );
    }
  }

  private async ensureSessionArtifactsForTool(
    agentConfig: AgentConfig,
    agentId: string,
    sessionId: string,
    sessionPath: string
  ): Promise<void> {
    // Fast path: if we already initialized this session in this process, skip all file I/O
    const cacheKey = `${agentId}:${sessionId}`;
    if (this.initializedSessions.has(cacheKey)) {
      return;
    }

    try {
      let ensuredPath = sessionPath;
      if (!fs.existsSync(sessionPath)) {
        try {
          const manager =
            this.sessionManager ??
            (container.isRegistered(SessionManager) ? container.resolve(SessionManager) : null);
          if (manager) {
            ensuredPath = await manager.initializeSession({
              agentId,
              sessionId,
              agentName: agentConfig.name,
              agentDescription: agentConfig.description,
              tools: agentConfig.toolIds ?? [],
            });
          } else {
            await fs.promises.mkdir(sessionPath, { recursive: true });
          }
        } catch (error) {
          console.warn(
            `⚠️ [AgentManagementService] Failed to initialize session folder for ${sessionId}:`,
            error
          );
          await fs.promises.mkdir(sessionPath, { recursive: true });
        }
      }

      await this.writeSessionConfigForToolSession(ensuredPath, agentConfig);
      await this.ensureSessionTimelinePath(ensuredPath);
      // Mark as initialized so subsequent tool calls skip all this file I/O
      this.initializedSessions.add(cacheKey);
    } catch (error) {
      console.warn(
        `⚠️ [AgentManagementService] Failed to ensure session artifacts for ${sessionId}:`,
        error
      );
    }
  }

  private async writeSessionConfigForToolSession(
    sessionPath: string,
    agentConfig: AgentConfig
  ): Promise<void> {
    try {
      let systemChatProvider: string | undefined;
      let systemChatModel: string | null | undefined;
      let systemVisionProvider: string | undefined;
      let systemVisionModel: string | null | undefined;
      if (this.systemSettingsService) {
        try {
          const settings = await this.systemSettingsService.getSettings();
          systemChatProvider =
            typeof settings.providerSettings?.chatProvider === 'string'
              ? settings.providerSettings.chatProvider
              : undefined;
          systemChatModel =
            typeof settings.providerSettings?.chatModel === 'string' ||
            settings.providerSettings?.chatModel === null
              ? (settings.providerSettings?.chatModel as string | null | undefined)
              : undefined;
          systemVisionProvider =
            typeof settings.providerSettings?.visionProvider === 'string'
              ? settings.providerSettings.visionProvider
              : undefined;
          systemVisionModel =
            typeof settings.providerSettings?.visionModel === 'string' ||
            settings.providerSettings?.visionModel === null
              ? (settings.providerSettings?.visionModel as string | null | undefined)
              : undefined;
        } catch {
          systemChatProvider = undefined;
          systemChatModel = undefined;
          systemVisionProvider = undefined;
          systemVisionModel = undefined;
        }
      }

      const configPath = path.join(sessionPath, 'session-config.json');
      let existing: Record<string, unknown> | null = null;
      if (fs.existsSync(configPath)) {
        try {
          const raw = await fs.promises.readFile(configPath, 'utf-8');
          existing = JSON.parse(raw);
        } catch (error) {
          console.warn(
            '⚠️ [AgentManagementService] Failed to parse existing session-config.json:',
            error
          );
        }
      }

      const timestamp = new Date().toISOString();
      const existingProviderSettings =
        existing?.providerSettings && typeof existing.providerSettings === 'object'
          ? (existing.providerSettings as Record<string, unknown>)
          : {};
      const resolvedChatProvider =
        (existingProviderSettings.chatProvider as string | undefined) ||
        agentConfig.providerSettings?.chatProvider ||
        systemChatProvider ||
        'aglit';
      const resolvedChatModel =
        (existingProviderSettings.chatModel as string | undefined) ||
        agentConfig.providerSettings?.chatModel ||
        systemChatModel ||
        null;
      const resolvedProviderSource =
        typeof existing?.providerSource === 'string'
          ? existing.providerSource
          : agentConfig.providerSettings?.chatProvider
            ? 'agent'
            : 'system';
      const resolvedVisionProviderSource =
        typeof existing?.visionProviderSource === 'string'
          ? existing.visionProviderSource
          : agentConfig.providerSettings?.visionProvider
            ? 'agent'
            : 'system';
      const snapshotToolIds = resolveSessionToolSnapshot(
        agentConfig,
        existing ?? {},
        ALWAYS_ENABLED_TOOL_IDS
      );
      const snapshotProfiles =
        existing?.profiles && typeof existing.profiles === 'object'
          ? existing.profiles
          : agentConfig.securityConfig
            ? {
                browserProfileId: agentConfig.securityConfig.browserProfileId,
                desktopAppProfileId: agentConfig.securityConfig.desktopAppProfileId,
              }
            : undefined;
      let securitySnapshot: SessionSecuritySnapshot | undefined;
      if (existing?.securitySnapshot && typeof existing.securitySnapshot === 'object') {
        securitySnapshot = existing.securitySnapshot as SessionSecuritySnapshot;
      } else if (agentConfig.securityConfig) {
        const browserProfileId = agentConfig.securityConfig.browserProfileId;
        const desktopAppProfileId = agentConfig.securityConfig.desktopAppProfileId;
        try {
          const browserProfileService = container.resolve(BrowserProfileService);
          const desktopProfileService = container.resolve(DesktopAppProfileService);
          const [browserProfile, desktopProfile] = await Promise.all([
            browserProfileId ? browserProfileService.getProfile(browserProfileId) : null,
            desktopAppProfileId ? desktopProfileService.getProfile(desktopAppProfileId) : null,
          ]);
          securitySnapshot = {
            ...(browserProfile
              ? {
                  browserProfile: {
                    id: browserProfile.id,
                    name: browserProfile.name,
                    description: browserProfile.description,
                    allowedOrigins: browserProfile.settings?.securitySettings?.allowedOrigins,
                  },
                }
              : browserProfileId
                ? { browserProfile: { id: browserProfileId } }
                : {}),
            ...(desktopProfile
              ? {
                  desktopAppProfile: {
                    id: desktopProfile.id,
                    name: desktopProfile.name,
                    description: desktopProfile.description,
                    allowedAppIds: desktopProfile.settings?.securitySettings?.allowedAppIds,
                  },
                }
              : desktopAppProfileId
                ? { desktopAppProfile: { id: desktopAppProfileId } }
                : {}),
          };
        } catch (error) {
          securitySnapshot = {
            ...(browserProfileId ? { browserProfile: { id: browserProfileId } } : {}),
            ...(desktopAppProfileId ? { desktopAppProfile: { id: desktopAppProfileId } } : {}),
          };
        }
      }

      const nextConfig: Record<string, unknown> = {
        ...(existing ?? {}),
        providerSettings: {
          ...(existingProviderSettings ?? {}),
          chatProvider: resolvedChatProvider,
          chatModel: resolvedChatModel,
          ttsProvider:
            (existingProviderSettings.ttsProvider as string | undefined) ||
            agentConfig.providerSettings?.ttsProvider ||
            DEFAULT_TTS_PROVIDER,
          ttsModel:
            (existingProviderSettings.ttsModel as string | undefined) ||
            agentConfig.providerSettings?.ttsModel ||
            DEFAULT_TTS_MODEL,
          ttsVoice:
            (existingProviderSettings.ttsVoice as string | undefined) ||
            agentConfig.providerSettings?.ttsVoice ||
            DEFAULT_TTS_VOICE,
          visionProvider:
            (existingProviderSettings.visionProvider as string | undefined) ??
            agentConfig.providerSettings?.visionProvider ??
            systemVisionProvider ??
            null,
          visionModel:
            (existingProviderSettings.visionModel as string | undefined) ??
            agentConfig.providerSettings?.visionModel ??
            systemVisionModel ??
            null,
        },
        providerSource: resolvedProviderSource,
        visionProviderSource: resolvedVisionProviderSource,
        ...(snapshotToolIds.length > 0 ? { toolIds: snapshotToolIds } : {}),
        ...(snapshotProfiles ? { profiles: snapshotProfiles } : {}),
        ...(securitySnapshot ? { securitySnapshot } : {}),
        ...(typeof agentConfig.version === 'number' ? { agentVersion: agentConfig.version } : {}),
        // Legacy fields are intentionally omitted to avoid flattening
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
      };
      nextConfig.agentFilePath = await persistSessionAgentSnapshot(sessionPath, agentConfig);

      await writeSessionConfigFile(configPath, nextConfig);
    } catch (error) {
      console.warn(
        '⚠️ [AgentManagementService] Failed to persist session-config.json for on-demand session:',
        error
      );
    }
  }

  private async ensureSessionTimelinePath(sessionPath: string): Promise<void> {
    try {
      await fs.promises.mkdir(sessionPath, { recursive: true });
      ensureSessionTimeline(sessionPath);
    } catch (error) {
      console.warn(
        '⚠️ [AgentManagementService] Failed to create session timeline for on-demand session:',
        error
      );
    }
  }

  private registerActiveToolExecution(
    sessionId: string | undefined,
    toolExecutionId: string | null,
    _toolName?: string,
    _toolArgs?: Record<string, any> | null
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

  private unregisterActiveToolExecution(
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
  private isToolExecutionActive(toolExecutionId: string): boolean {
    for (const sessionMap of this.activeToolExecutions.values()) {
      if (sessionMap.has(toolExecutionId)) {
        return true;
      }
    }
    return false;
  }

  private async hasToolExecutionIdInSessionHistory(
    sessionPath: string | undefined,
    toolExecutionId: string
  ): Promise<boolean> {
    if (!sessionPath || !toolExecutionId) {
      return false;
    }
    const toolUseDir = path.join(sessionPath, 'tool-use');
    try {
      const fileNames = await fs.promises.readdir(toolUseDir);
      const suffix = `_${toolExecutionId}.json`;
      return fileNames.some(fileName => fileName.endsWith(suffix));
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return false;
      }
      console.warn(
        '⚠️ [AgentManagementService] Failed to inspect tool-use history for execution id collision:',
        error
      );
      return false;
    }
  }

  private async resolveRequestedToolExecutionId(params: {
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
    const inActiveStartMap = this.toolExecutionFileMap.has(requestedId);
    const inPendingApprovals = Boolean(this.toolApprovalService.getPendingApproval(requestedId));
    const inSessionHistory = await this.hasToolExecutionIdInSessionHistory(
      params.sessionPath,
      requestedId
    );
    if (!inActiveExecutionMap && !inActiveStartMap && !inPendingApprovals && !inSessionHistory) {
      return requestedId;
    }

    const isExecuteToolsWrapper = this.isExecuteToolsWrapperAction({
      toolName: params.toolName,
      resolvedToolId: params.resolvedToolId ?? params.toolName,
      args: params.args,
    });
    if (!isExecuteToolsWrapper) {
      throw new DuplicateToolExecutionIdError(requestedId);
    }

    const remappedId = crypto.randomUUID();
    console.warn('⚠️ [AgentManagementService] Remapping duplicate execute_tools execution id', {
      requestedId,
      remappedId,
      toolName: params.toolName,
      sessionId: params.requestSessionId ?? null,
      reason: {
        inActiveExecutionMap,
        inActiveStartMap,
        inPendingApprovals,
        inSessionHistory,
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
        console.warn('⚠️ [AgentManagementService] Failed to abort tool execution:', error);
      }
    }
    if (sessionMap.size === 0) {
      this.activeToolExecutions.delete(sessionId);
    }
    return cancelled;
  }

  private throwIfSessionStopped(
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
  private addToolExecutionIdToResult(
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

  private ensureToolReasonInResult(result: CallToolResult, reason: string | null): CallToolResult {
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
  private addAutopilotToResult(result: CallToolResult, isAutopilot: boolean): CallToolResult {
    const metaRecord =
      result._meta && typeof result._meta === 'object'
        ? ({ ...(result._meta as Record<string, unknown>) } as Record<string, unknown>)
        : ({} as Record<string, unknown>);
    metaRecord['x_aglit_ai_autopilot'] = isAutopilot;
    return { ...result, _meta: metaRecord };
  }

  private buildToolValidationErrorResult(params: {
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

  private describeCustomToolTarget(customToolName: string): string | null {
    const normalized = customToolName
      .trim()
      .replace(/^custom_web_/i, '')
      .replace(/^custom_/i, '')
      .replace(/[_-]+/g, ' ')
      .trim();
    if (!normalized) {
      return null;
    }

    return normalized
      .split(/\s+/)
      .map(token => {
        if (token.length <= 3) {
          return token.toUpperCase();
        }
        return token.charAt(0).toUpperCase() + token.slice(1);
      })
      .join(' ');
  }

  private validateSheetsImageRequestBeforeApproval(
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

  private async validateCustomToolInvocationBeforeApproval(
    args: Record<string, any>,
    toolsProviderService: ToolsProviderService
  ): Promise<CallToolResult | null> {
    const action = typeof args.action === 'string' ? args.action.trim() : '';
    const providedTopLevelParameters = Object.keys(args);

    if (!action) {
      return this.buildToolValidationErrorResult({
        code: 'SCHEMA_VALIDATION_FAILED',
        error: 'Schema validation failed: missing required parameter(s): action',
        missingParameters: ['action'],
        requiredParameters: ['action'],
        providedParameters: providedTopLevelParameters,
        toolId: 'p1_custom',
      });
    }

    if (action !== 'invoke' && action !== 'get_schema') {
      return null;
    }

    const customToolName =
      typeof args.x_aglit_tool_name === 'string' ? args.x_aglit_tool_name.trim() : '';
    if (!customToolName) {
      return this.buildToolValidationErrorResult({
        code: 'SCHEMA_VALIDATION_FAILED',
        error: 'Schema validation failed: missing required parameter(s): x_aglit_tool_name',
        missingParameters: ['x_aglit_tool_name'],
        requiredParameters: ['x_aglit_tool_name'],
        providedParameters: providedTopLevelParameters,
        toolId: 'p1_custom',
      });
    }

    const resolvedCustomTool = await toolsProviderService.findTool(customToolName);
    const resolvedLocalCustomTool =
      resolvedCustomTool || typeof this.localToolsProviderService?.findCustomTool !== 'function'
        ? null
        : await this.localToolsProviderService.findCustomTool(customToolName);
    const isResolvedCustomTool = Boolean(
      resolvedCustomTool &&
      (resolvedCustomTool.providerType === 'local' ||
        resolvedCustomTool.providerId === 'local' ||
        resolvedCustomTool.id.startsWith('custom_'))
    );
    const hasResolvedLocalCustomTool = Boolean(resolvedLocalCustomTool);
    if (!isResolvedCustomTool && !hasResolvedLocalCustomTool) {
      const targetLabel = this.describeCustomToolTarget(customToolName);
      const nextStepHint = targetLabel
        ? `Custom tool "${customToolName}" is unavailable. Continue with p1_codex_browser for the same ${targetLabel} flow. Read its native API documentation before acting.`
        : `Custom tool "${customToolName}" is unavailable. Continue with p1_codex_browser web control for the same task. Read its native API documentation before acting.`;
      return this.buildToolValidationErrorResult({
        code: 'INVALID_TOOL_REFERENCE',
        error: `Invalid custom tool reference: ${customToolName}`,
        providedParameters: providedTopLevelParameters,
        toolId: 'p1_custom',
        invalidParameter: 'x_aglit_tool_name',
        fallbackToolId: 'p1_codex_browser',
        fallbackReason: 'custom_tool_unavailable',
        nextStepHint,
      });
    }

    if (action !== 'invoke') {
      return null;
    }

    const resolvedCustomToolReference = resolvedCustomTool ?? {
      id: resolvedLocalCustomTool!.id,
      inputSchema: resolvedLocalCustomTool!.tool?.inputSchema,
      isReadOnly: resolvedLocalCustomTool!.tool?.isReadOnly,
    };

    const payload =
      args.payload && typeof args.payload === 'object' && !Array.isArray(args.payload)
        ? (args.payload as Record<string, unknown>)
        : {};
    const payloadAction =
      typeof payload.action === 'string' ? payload.action.trim().toLowerCase() : undefined;
    const sheetsValidationFailure = this.validateSheetsImageRequestBeforeApproval(
      resolvedCustomToolReference.id,
      payload
    );
    if (sheetsValidationFailure) {
      return sheetsValidationFailure;
    }
    const customInvokeReadOnly = this.resolveAutoExecuteSetting(
      resolvedCustomToolReference.isReadOnly,
      payloadAction
    );
    const customInvokeApprovalPolicy = this.resolveInputSchemaActionApprovalPolicy(
      resolvedCustomToolReference.inputSchema,
      payload
    );
    delete args.__customToolInvokeReadOnly;
    delete args.__customToolApprovalPolicy;
    this.customInvokeApprovalHints.set(args, {
      readOnly: customInvokeReadOnly === true,
      approvalPolicy: customInvokeApprovalPolicy,
    });

    const requiredFields = getRequiredSchemaFields(resolvedCustomToolReference.inputSchema);
    if (requiredFields.length === 0) {
      return null;
    }

    const missingRequiredFields = requiredFields.filter(field =>
      isMissingRequiredValue(payload[field])
    );
    if (missingRequiredFields.length === 0) {
      return null;
    }

    return this.buildToolValidationErrorResult({
      code: 'SCHEMA_VALIDATION_FAILED',
      error: `Schema validation failed: missing required parameter(s): ${missingRequiredFields.join(', ')}`,
      missingParameters: missingRequiredFields,
      requiredParameters: requiredFields,
      providedParameters: Object.keys(payload),
      toolId: resolvedCustomToolReference.id,
    });
  }

  /**
   * Check if desktop approval flow should be used.
   * Defaults to false (approvals bypassed) - SDK/API calls execute immediately.
   * Returns true when provider explicitly opts in via _meta.useDesktopApprovals.
   */
  private useDesktopApprovals(meta: Record<string, any> | undefined): boolean {
    if (!meta) {
      return false;
    }

    // Explicit opt-in to desktop approval flow
    return meta.useDesktopApprovals === true;
  }

  private getToolOperation(args: Record<string, any> | undefined): string | undefined {
    if (!args) {
      return undefined;
    }
    const rawAction = typeof args.action === 'string' ? args.action.trim() : undefined;
    if (rawAction === 'desktop_session' && typeof args.desktop_action === 'string') {
      const normalized = args.desktop_action.trim();
      return normalized.length > 0 ? normalized : undefined;
    }
    const rawOperation = args.operation ?? args.action;
    if (typeof rawOperation !== 'string') {
      return undefined;
    }
    const normalized = rawOperation.trim();
    return normalized.length > 0 ? normalized : undefined;
  }

  private resolveToolContextOverrides(
    agentConfig: AgentConfig,
    tool: ProviderTool,
    requestedToolName: string
  ): {
    override: AgentToolContext | undefined;
    defaultOverride: AgentToolContext | undefined;
  } {
    const contexts: Record<string, AgentToolContext | undefined> =
      agentConfig.toolIdToAgentSpecificToolContext || {};
    const override = contexts[tool.id] || contexts[tool.name || ''] || contexts[requestedToolName];
    const defaultOverride = contexts.__default__;
    return { override, defaultOverride };
  }

  private mergeToolContexts(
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

  private resolveAllowedActionsForTool(
    agentConfig: AgentConfig,
    tool: ProviderTool,
    requestedToolName: string
  ): string[] | null {
    const { override, defaultOverride } = this.resolveToolContextOverrides(
      agentConfig,
      tool,
      requestedToolName
    );
    const allowedActions = resolveAllowedActionsFromToolContexts(
      override as Partial<AgentToolContext> | undefined,
      defaultOverride as Partial<AgentToolContext> | undefined
    );
    const normalizedToolId = normalizeToolIdentifier(
      requestedToolName || tool.id || tool.name || ''
    );
    return applyAlwaysAllowedActionsForTool(normalizedToolId, allowedActions);
  }

  private resolveAutoExecuteSetting(setting: unknown, operation?: string): boolean | undefined {
    if (typeof setting === 'boolean') {
      return setting;
    }
    if (Array.isArray(setting)) {
      if (!operation) {
        return false;
      }
      return setting.includes(operation);
    }
    return undefined;
  }

  private async enrichPendingApprovalPreviewArgs(params: {
    agentId: string;
    sessionId?: string;
    resolvedToolId: string;
    args: Record<string, any>;
    previewArgs: Record<string, any>;
  }): Promise<Record<string, any>> {
    const { agentId, sessionId, resolvedToolId, args, previewArgs } = params;
    if (resolvedToolId !== 'p1_file' || args.action !== 'view' || !sessionId) {
      return previewArgs;
    }

    const rawFilePath = typeof args.file_path === 'string' ? args.file_path.trim() : '';
    if (!rawFilePath || !path.isAbsolute(rawFilePath) || !fs.existsSync(rawFilePath)) {
      return previewArgs;
    }

    let stats: fs.Stats;
    try {
      stats = fs.statSync(rawFilePath);
    } catch {
      return previewArgs;
    }
    if (!stats.isFile()) {
      return previewArgs;
    }

    const nextPreviewArgs = { ...previewArgs };

    if (typeof nextPreviewArgs.sessionReadPath !== 'string' || !nextPreviewArgs.sessionReadPath) {
      try {
        const sessionRead = await ensureSessionReadLink({
          sourcePath: rawFilePath,
          agentId,
          sessionId,
        });
        nextPreviewArgs.sessionReadPath = sessionRead.sessionReadPath;
      } catch {
        // Best-effort only; keep fallback path rendering if the mirror cannot be created.
      }
    }

    const mimeType = inferMimeTypeFromPath(rawFilePath).toLowerCase();
    const isImageFile = mimeType.startsWith('image/');
    if (!isImageFile) {
      return nextPreviewArgs;
    }

    if (typeof nextPreviewArgs.sessionAssetUri !== 'string' || !nextPreviewArgs.sessionAssetUri) {
      try {
        const previewAsset = await persistFilePreviewAsset({
          sourcePath: rawFilePath,
          agentId,
          sessionId,
          subdirectory: 'file-previews',
        });
        nextPreviewArgs.sessionAssetUri = previewAsset.sessionAssetUri;
        if (typeof nextPreviewArgs.imagePath !== 'string' || !nextPreviewArgs.imagePath) {
          nextPreviewArgs.imagePath = previewAsset.sessionAssetUri;
        }
      } catch {
        // Fall back to the session read link or host-file proxy if preview persistence fails.
      }
    }

    return nextPreviewArgs;
  }

  private async enrichPendingApprovalPreviewPayload(params: {
    agentId: string;
    sessionId?: string;
    resolvedToolId: string;
    args: Record<string, any>;
    previewPayload: Record<string, unknown> | null;
  }): Promise<Record<string, unknown> | null> {
    return params.previewPayload;
  }

  private isExecuteToolsWrapperAction(params: {
    toolName?: string | null;
    resolvedToolId?: string | null;
    args?: Record<string, any>;
  }): boolean {
    const normalizedToolId = normalizeToolIdentifier(
      params.resolvedToolId ?? params.toolName ?? ''
    ).toLowerCase();
    if (normalizedToolId !== 'p1_system') {
      return false;
    }
    const operation = this.getToolOperation(params.args)?.toLowerCase();
    return operation === 'execute_tools';
  }

  private doesToolInputSchemaSupportAction(inputSchema: unknown, action: string | null): boolean {
    const normalizedAction = normalizeOptionalString(action)?.toLowerCase();
    if (!normalizedAction) {
      return true;
    }

    const supportsFromSchema = (schema: Record<string, unknown>): boolean => {
      const properties = isRecord(schema.properties) ? schema.properties : null;
      const actionSchema =
        properties && isRecord(properties.action)
          ? (properties.action as Record<string, unknown>)
          : null;
      if (!actionSchema) {
        return true;
      }

      const actionConst =
        typeof actionSchema.const === 'string' ? actionSchema.const.trim().toLowerCase() : '';
      if (actionConst) {
        return actionConst === normalizedAction;
      }

      const actionEnum = Array.isArray(actionSchema.enum)
        ? actionSchema.enum.filter(
            (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
          )
        : [];
      if (actionEnum.length > 0) {
        return actionEnum.some(entry => entry.trim().toLowerCase() === normalizedAction);
      }

      return true;
    };

    if (!isRecord(inputSchema)) {
      return true;
    }

    if (Array.isArray(inputSchema.oneOf) && inputSchema.oneOf.length > 0) {
      return inputSchema.oneOf.some(
        variant => isRecord(variant) && supportsFromSchema(variant as Record<string, unknown>)
      );
    }

    return supportsFromSchema(inputSchema);
  }

  private async resolveMcpProviderPrefixTool(params: {
    toolsProvider: ToolsProviderService;
    requestedToolName: string;
    args?: Record<string, any>;
  }): Promise<ProviderTool | null> {
    const normalizedRequested = normalizeOptionalString(params.requestedToolName)?.toLowerCase();
    if (!normalizedRequested || !normalizedRequested.startsWith('mcp__')) {
      return null;
    }

    const segments = normalizedRequested.split('__').filter(Boolean);
    if (segments.length !== 2) {
      return null;
    }

    let allTools: ProviderTool[] = [];
    try {
      allTools = await params.toolsProvider.getAllProviderTools();
    } catch {
      return null;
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
      return null;
    }

    const requestedAction = normalizeOptionalString(params.args?.action);
    if (requestedAction) {
      const actionCandidates = candidates.filter(candidate =>
        this.doesToolInputSchemaSupportAction(candidate.inputSchema, requestedAction)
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

    return null;
  }

  private async enrichExecuteToolsBatchPreviewArgs(params: {
    agentId: string;
    sessionId?: string;
    agentConfig: AgentConfig;
    toolApprovalMode: ToolApprovalMode;
    args: Record<string, any>;
    includePreview?: boolean;
  }): Promise<Record<string, any>> {
    const {
      agentId,
      sessionId,
      agentConfig,
      toolApprovalMode,
      args,
      includePreview = true,
    } = params;
    const rawCalls = Array.isArray(args.calls) ? args.calls : null;
    if (!rawCalls || rawCalls.length === 0) {
      return args;
    }

    const toolsProvider = this.requireToolsProviderService();
    const enrichedCalls = await Promise.all(
      rawCalls.map(async rawCall => {
        if (!rawCall || typeof rawCall !== 'object' || Array.isArray(rawCall)) {
          return rawCall;
        }

        const toolRecord = rawCall as Record<string, any>;
        const argumentsRecord =
          toolRecord.arguments && typeof toolRecord.arguments === 'object'
            ? { ...(toolRecord.arguments as Record<string, any>) }
            : {};
        const effectiveToolName = normalizeOptionalString(toolRecord.name);
        if (!effectiveToolName) {
          return rawCall;
        }

        const requestedToolExecutionId =
          normalizeOptionalString(toolRecord.callId) ?? crypto.randomUUID();

        const effectiveReason =
          normalizeOptionalString(toolRecord.x_aglit_ai_tool_reason) ??
          normalizeOptionalString(argumentsRecord.x_aglit_ai_tool_reason);
        const effectiveApprovalRequest =
          normalizeOptionalString(toolRecord.x_aglit_ai_approval_request) ??
          normalizeOptionalString(toolRecord.x_aglit_approval_request) ??
          normalizeOptionalString(argumentsRecord.x_aglit_ai_approval_request) ??
          normalizeOptionalString(argumentsRecord.x_aglit_approval_request);

        let childResolvedToolId = effectiveToolName;
        let childDisplayName = effectiveToolName;
        let childAppIcon: string | null = null;
        let childWebsite: string | null = null;
        let childTool: ProviderTool | null = null;
        const normalizedEffectiveToolId = normalizeToolIdentifier(effectiveToolName);
        customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:start', {
          effectiveToolName,
          normalizedEffectiveToolId,
          includePreview,
        });

        try {
          childTool = (await toolsProvider.findTool(effectiveToolName)) ?? null;
          childResolvedToolId =
            normalizeOptionalString(childTool?.name) ??
            normalizeOptionalString(childTool?.id) ??
            effectiveToolName;
          childDisplayName = normalizeOptionalString(childTool?.displayName) ?? childResolvedToolId;
          childWebsite = normalizeOptionalString(childTool?.website);
          childAppIcon =
            normalizeOptionalString(childTool?.appIcon) ?? resolveWebsiteFaviconUrl(childWebsite);
        } catch {
          childTool = null;
          childResolvedToolId = effectiveToolName;
          childDisplayName = effectiveToolName;
        }

        if (!childTool) {
          const providerPrefixTool = await this.resolveMcpProviderPrefixTool({
            toolsProvider,
            requestedToolName: effectiveToolName,
            args: argumentsRecord,
          });
          if (providerPrefixTool) {
            childTool = providerPrefixTool;
            childResolvedToolId =
              normalizeOptionalString(providerPrefixTool.name) ??
              normalizeOptionalString(providerPrefixTool.id) ??
              childResolvedToolId;
            childDisplayName =
              normalizeOptionalString(providerPrefixTool.displayName) ??
              normalizeOptionalString(providerPrefixTool.name) ??
              childDisplayName;
            childWebsite = normalizeOptionalString(providerPrefixTool.website) ?? childWebsite;
            childAppIcon =
              normalizeOptionalString(providerPrefixTool.appIcon) ??
              resolveWebsiteFaviconUrl(childWebsite) ??
              childAppIcon;
          }
        }

        const canonicalToolCandidates = Array.from(
          new Set(
            [normalizedEffectiveToolId, normalizeToolIdentifier(childResolvedToolId)]
              .map(value => normalizeOptionalString(value))
              .filter((value): value is string => Boolean(value))
          )
        );
        for (const canonicalCandidate of canonicalToolCandidates) {
          try {
            const canonicalTool = (await toolsProvider.findTool(canonicalCandidate)) ?? null;
            if (!canonicalTool) {
              continue;
            }
            childResolvedToolId =
              normalizeOptionalString(canonicalTool.name) ??
              normalizeOptionalString(canonicalTool.id) ??
              canonicalCandidate;
            childDisplayName =
              normalizeOptionalString(canonicalTool.displayName) ??
              normalizeOptionalString(canonicalTool.name) ??
              childDisplayName;
            childWebsite = normalizeOptionalString(canonicalTool.website) ?? childWebsite;
            childAppIcon =
              normalizeOptionalString(canonicalTool.appIcon) ??
              resolveWebsiteFaviconUrl(childWebsite) ??
              childAppIcon;
            break;
          } catch {
            // Canonical tool resolution is best-effort only.
          }
        }
        if (!childTool) {
          const childReadOnly = this.resolveSchemaReadOnlyActions(childResolvedToolId);
          childTool = {
            id: childResolvedToolId,
            name: childResolvedToolId,
            ...(childReadOnly !== undefined ? { isReadOnly: childReadOnly } : {}),
          } as ProviderTool;
        }

        const childPresentation = await this.applySchemaActionPresentation({
          toolName: childResolvedToolId,
          args: argumentsRecord,
          displayName: childDisplayName,
          resolvedToolId: childResolvedToolId,
          appIcon: childAppIcon,
        });
        childResolvedToolId = childPresentation.resolvedToolId;
        childDisplayName = childPresentation.displayName;
        childAppIcon = childPresentation.appIcon;
        customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:resolved', {
          effectiveToolName,
          childResolvedToolId,
          childDisplayName,
          action: typeof argumentsRecord.action === 'string' ? argumentsRecord.action : '(missing)',
        });
        const childAppId =
          childPresentation.appId ?? childPresentation.desktopAppleBundleId ?? null;
        const childApprovalRequest = buildApprovalRequest({
          provided: effectiveApprovalRequest,
          displayName: childDisplayName,
          toolReason: effectiveReason,
        });
        const childRequiresApproval = this.toolRequiresApproval(
          agentConfig,
          childTool,
          childResolvedToolId,
          toolApprovalMode,
          argumentsRecord,
          {
            agentId: agentConfig.id,
            requestSessionId: sessionId,
          }
        );

        let childArguments = { ...argumentsRecord };
        let childPreviewPayload: Record<string, unknown> | null = null;
        if (
          includePreview &&
          !normalizeOptionalString(childArguments.x_aglit_ai_approval_request) &&
          childApprovalRequest
        ) {
          childArguments.x_aglit_ai_approval_request = childApprovalRequest;
        }
        if (includePreview && sessionId) {
          try {
            const previewToolCandidates = Array.from(
              new Set(
                [childResolvedToolId, normalizedEffectiveToolId]
                  .map(value => normalizeOptionalString(value))
                  .filter((value): value is string => Boolean(value))
              )
            );
            let previewMeta: Record<string, unknown> | null = null;
            customToolPreviewDebugLog(
              'enrichExecuteToolsBatchPreviewArgs child:preview-candidates',
              {
                effectiveToolName,
                childResolvedToolId,
                previewToolCandidates,
              }
            );
            for (const previewToolId of previewToolCandidates) {
              previewMeta = await toolsProvider.getToolPreview(
                previewToolId,
                childArguments,
                sessionId
              );
              if (previewMeta) {
                customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:preview-hit', {
                  effectiveToolName,
                  previewToolId,
                  previewKeys: Object.keys(previewMeta),
                });
                break;
              }
            }
            if (previewMeta) {
              const { previewPayload, argsPatch } = splitToolPreviewPayloadMeta(previewMeta);
              if (previewPayload) {
                childPreviewPayload = previewPayload;
              }
              if (argsPatch) {
                childArguments = { ...childArguments, ...argsPatch };
              }
            }
            if (!previewMeta) {
              customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:preview-miss', {
                effectiveToolName,
                childResolvedToolId,
              });
            }
          } catch {
            // Child preview metadata is best-effort only.
            customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:preview-error', {
              effectiveToolName,
              childResolvedToolId,
            });
          }
        }
        if (includePreview) {
          childArguments = await this.enrichPendingApprovalPreviewArgs({
            agentId,
            sessionId,
            resolvedToolId: childResolvedToolId,
            args: argumentsRecord,
            previewArgs: childArguments,
          });
          childPreviewPayload = await this.enrichPendingApprovalPreviewPayload({
            agentId,
            sessionId,
            resolvedToolId: childResolvedToolId,
            args: argumentsRecord,
            previewPayload: childPreviewPayload,
          });
        }

        const topLevelFields = Object.fromEntries(
          Object.entries(toolRecord).filter(
            ([key]) =>
              key !== 'arguments' &&
              key !== 'name' &&
              key !== 'callId' &&
              key !== 'toolName' &&
              key !== 'parameters' &&
              key !== 'toolExecutionId' &&
              key !== 'tool_execution_id'
          )
        );
        customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:final', {
          effectiveToolName,
          childResolvedToolId,
          hasPreview: Boolean(childPreviewPayload),
          childArgumentKeys: Object.keys(childArguments).slice(0, 20),
        });

        return {
          ...topLevelFields,
          name: effectiveToolName,
          arguments: childArguments,
          callId: requestedToolExecutionId,
          displayName: childDisplayName,
          resolvedToolId: childResolvedToolId,
          appIcon: childAppIcon,
          actionLabel: childPresentation.actionLabel ?? null,
          requiresApproval: childRequiresApproval,
          ...(childPreviewPayload ? { previewPayload: childPreviewPayload } : {}),
          ...(childAppId ? { appId: childAppId } : {}),
          ...(childWebsite ? { website: childWebsite } : {}),
          ...(includePreview && childApprovalRequest
            ? { x_aglit_ai_approval_request: childApprovalRequest }
            : {}),
        };
      })
    );

    return {
      ...args,
      calls: enrichedCalls,
    };
  }

  private async hydrateMissingExecuteToolsChildPreviews(params: {
    args: Record<string, any>;
    sessionId?: string;
    toolsProvider: ToolsProviderService;
  }): Promise<Record<string, any>> {
    const { args, sessionId, toolsProvider } = params;
    const rawCalls = Array.isArray(args.calls) ? args.calls : null;
    if (!rawCalls || rawCalls.length === 0) {
      return args;
    }

    let changed = false;
    const hydratedCalls = await Promise.all(
      rawCalls.map(async rawCall => {
        if (!isRecord(rawCall)) {
          return rawCall;
        }
        if (isRecord(rawCall.previewPayload) || isRecord(rawCall.preview)) {
          return rawCall;
        }

        const callRecord = rawCall as Record<string, any>;
        const callArguments = isRecord(callRecord.arguments)
          ? ({ ...callRecord.arguments } as Record<string, any>)
          : null;
        if (!callArguments) {
          return rawCall;
        }

        const toolCandidates = Array.from(
          new Set(
            [
              normalizeOptionalString(callRecord.resolvedToolId),
              normalizeOptionalString(callRecord.name),
              normalizeToolIdentifier(normalizeOptionalString(callRecord.resolvedToolId) ?? ''),
              normalizeToolIdentifier(normalizeOptionalString(callRecord.name) ?? ''),
            ].filter((value): value is string => Boolean(value))
          )
        );
        if (toolCandidates.length === 0) {
          return rawCall;
        }

        let previewMeta: Record<string, unknown> | null = null;
        for (const candidateToolId of toolCandidates) {
          previewMeta = await toolsProvider.getToolPreview(
            candidateToolId,
            callArguments,
            sessionId
          );
          if (previewMeta) {
            break;
          }
        }

        if (!previewMeta) {
          const normalizedCandidate = normalizeToolIdentifier(toolCandidates[0] ?? '');
          if (
            normalizedCandidate.includes('chatgpt') ||
            normalizedCandidate.includes('grok')
          ) {
            console.warn('[ToolApprovalPreview] Missing execute_tools child preview', {
              sessionId: sessionId ?? null,
              toolCandidates,
              action: typeof callArguments.action === 'string' ? callArguments.action : '(missing)',
              argumentKeys: Object.keys(callArguments).slice(0, 20),
            });
          }
          return rawCall;
        }

        const { previewPayload, argsPatch } = splitToolPreviewPayloadMeta(previewMeta);
        if (!previewPayload && !argsPatch) {
          return rawCall;
        }
        changed = true;

        return {
          ...callRecord,
          ...(argsPatch ? { arguments: { ...callArguments, ...argsPatch } } : {}),
          ...(previewPayload ? { previewPayload } : {}),
        };
      })
    );

    if (!changed) {
      return args;
    }
    return {
      ...args,
      calls: hydratedCalls,
    };
  }

  private isCustomInvokeReadOnlyAction(args?: Record<string, any>): boolean {
    return Boolean(args && this.customInvokeApprovalHints.get(args)?.readOnly);
  }

  private resolveInputSchemaActionApprovalPolicy(
    inputSchema: unknown,
    args?: Record<string, any>
  ): IntelligentApprovalPolicy | null {
    if (!isRecord(inputSchema) || !args || typeof args !== 'object') {
      return null;
    }
    return (
      getActionPresentationFromInputSchema(inputSchema, args, process.platform)?.approvalPolicy ??
      null
    );
  }

  private resolveToolActionApprovalPolicy(
    tool: ProviderTool,
    requestedToolName: string,
    args?: Record<string, any>
  ): IntelligentApprovalPolicy | null {
    const wrapperPolicy = args ? this.customInvokeApprovalHints.get(args)?.approvalPolicy : null;
    if (wrapperPolicy) {
      return wrapperPolicy;
    }

    const payload =
      requestedToolName === 'p1_custom' &&
      args?.payload &&
      typeof args.payload === 'object' &&
      !Array.isArray(args.payload)
        ? (args.payload as Record<string, any>)
        : args;
    return this.resolveInputSchemaActionApprovalPolicy((tool as any)?.inputSchema, payload);
  }

  private containsSensitiveApprovalMutation(value: unknown): boolean {
    if (!value || typeof value !== 'object') {
      return false;
    }

    if (Array.isArray(value)) {
      return value.some(entry => this.containsSensitiveApprovalMutation(entry));
    }

    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (
        normalizedKey.includes('delete') ||
        normalizedKey.includes('clear') ||
        normalizedKey.includes('share') ||
        normalizedKey.includes('permission') ||
        normalizedKey.includes('publish') ||
        normalizedKey.includes('send') ||
        normalizedKey.includes('security') ||
        normalizedKey.includes('credential') ||
        normalizedKey.includes('secret') ||
        normalizedKey.includes('protectedrange')
      ) {
        return true;
      }
      if (this.containsSensitiveApprovalMutation(nested)) {
        return true;
      }
    }

    return false;
  }

  private actionNameLooksSensitiveForApproval(args?: Record<string, any>): boolean {
    if (!args || typeof args !== 'object') {
      return false;
    }
    const payload =
      args.payload && typeof args.payload === 'object' && !Array.isArray(args.payload)
        ? (args.payload as Record<string, unknown>)
        : null;
    const candidates = [args.action, args.operation, payload?.action, payload?.operation];
    return candidates.some(candidate => {
      if (typeof candidate !== 'string') {
        return false;
      }
      const normalized = candidate.trim().toLowerCase();
      return (
        normalized.includes('share') ||
        normalized.includes('delete') ||
        normalized.includes('clear') ||
        normalized.includes('publish') ||
        normalized.includes('send') ||
        normalized.includes('permission') ||
        normalized.includes('security')
      );
    });
  }

  private resolveIntelligentApprovalPolicyRequiresApproval(params: {
    tool: ProviderTool;
    requestedToolName: string;
    args?: Record<string, any>;
  }): boolean | null {
    const approvalPolicy = this.resolveToolActionApprovalPolicy(
      params.tool,
      params.requestedToolName,
      params.args
    );
    if (approvalPolicy === 'sensitive') {
      return true;
    }
    if (approvalPolicy === 'read_only') {
      return false;
    }
    if (approvalPolicy === 'reversible') {
      return this.containsSensitiveApprovalMutation(params.args);
    }
    if (this.extractToolRiskScore(params.args) !== null) {
      return null;
    }
    if (this.actionNameLooksSensitiveForApproval(params.args)) {
      return true;
    }
    return null;
  }

  private isNeverApprovalToolAction(
    requestedToolName: string,
    operation?: string | null,
    consumerApproval = false
  ): boolean {
    const normalizedToolId = normalizeToolIdentifier(requestedToolName).toLowerCase();
    const normalizedOperation = (operation || '').toLowerCase();
    if (normalizedToolId === 'p1_passwords') {
      // Consumer sessions retain their configured credential approval policy.
      return !consumerApproval && (!normalizedOperation || normalizedOperation === 'get');
    }
    if (
      normalizedToolId === 'p1_custom' &&
      (normalizedOperation === 'describe' || normalizedOperation === 'get_schema')
    ) {
      return true;
    }
    if (normalizedToolId === 'p1_system' && normalizedOperation === 'execute_tools') {
      return false;
    }
    if (normalizedToolId === 'p1_system' || normalizedToolId.startsWith('p1_system_')) {
      const suffixOperation = normalizedToolId.startsWith('p1_system_')
        ? normalizedToolId.slice('p1_system_'.length)
        : '';
      const effectiveOperation = normalizedOperation || suffixOperation;
      if (NEVER_APPROVAL_SYSTEM_ACTIONS.has(effectiveOperation)) {
        return true;
      }
    }
    if (NEVER_APPROVAL_TOOL_IDS.has(normalizedToolId)) {
      return true;
    }
    if (normalizedToolId === 'p1_memory' && normalizedOperation === 'search') {
      return true;
    }
    return false;
  }

  private isConsumerExecuteToolsApprovalExempt(params: {
    toolName: string;
    args?: Record<string, any>;
    agentId: string;
    requestSessionId?: string;
  }): boolean {
    if (!this.isExecuteToolsWrapperAction({
      toolName: params.toolName,
      resolvedToolId: params.toolName,
      args: params.args ?? {},
    })) {
      return false;
    }
    const children = this.getExecuteToolsChildCalls(params.args);
    if (children.length === 0 || children.length !== params.args?.calls?.length) {
      return false;
    }
    return children.every(child =>
      this.isNeverApprovalToolAction(
        child.toolName,
        this.getToolOperation(child.parameters)?.toLowerCase(),
        true
      ) ||
      this.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: child.toolName,
        args: child.parameters,
        agentId: params.agentId,
        requestSessionId: params.requestSessionId,
      }) ||
      this.isConsumerExecuteToolsApprovalExempt({
        ...params,
        toolName: child.toolName,
        args: child.parameters,
      })
    );
  }

  private getExecuteToolsChildCalls(
    args?: Record<string, any>
  ): Array<{ toolName: string; parameters: Record<string, any> }> {
    const rawCalls = Array.isArray(args?.calls) ? args.calls : [];
    const childCalls: Array<{ toolName: string; parameters: Record<string, any> }> = [];

    for (const rawCall of rawCalls) {
      if (!rawCall || typeof rawCall !== 'object' || Array.isArray(rawCall)) {
        continue;
      }
      const rawRecord = rawCall as Record<string, unknown>;
      const toolName = normalizeOptionalString(rawRecord.name);
      if (!toolName) {
        continue;
      }
      const rawArguments = rawRecord.arguments;
      if (!rawArguments || typeof rawArguments !== 'object' || Array.isArray(rawArguments)) {
        continue;
      }
      const parameters = { ...rawArguments } as Record<string, any>;
      childCalls.push({ toolName, parameters });
    }

    return childCalls;
  }

  private inferSessionIdFromToolArgs(args?: Record<string, any>): string | undefined {
    if (!args || typeof args !== 'object') {
      return undefined;
    }

    const explicitSessionId = normalizeOptionalString(args.sessionId);
    if (explicitSessionId) {
      return explicitSessionId;
    }

    const candidatePathValues = [
      normalizeOptionalString(args.sessionReadPath),
      normalizeOptionalString(args.file_path),
      normalizeOptionalString(args.path),
    ].filter((value): value is string => Boolean(value));

    for (const candidatePath of candidatePathValues) {
      const parsed = extractAgentSessionFromPath(candidatePath);
      if (parsed?.sessionId) {
        return parsed.sessionId;
      }
    }

    const childCalls = this.getExecuteToolsChildCalls(args);
    for (const childCall of childCalls) {
      const inferred = this.inferSessionIdFromToolArgs(childCall.parameters);
      if (inferred) {
        return inferred;
      }
    }

    return undefined;
  }

  private shouldAutoApproveSessionScopedFileRead(params: {
    requestedToolName: string;
    args?: Record<string, any>;
    agentId: string;
    requestSessionId?: string;
  }): boolean {
    const normalizedToolId = normalizeToolIdentifier(params.requestedToolName).toLowerCase();
    const sessionScopedReadTools = new Set(['p1_file', 'p1_file_view', 'p1_file_search']);
    if (!sessionScopedReadTools.has(normalizedToolId)) {
      return false;
    }

    const operation = this.getToolOperation(params.args)?.toLowerCase();
    const isSessionScopedReadOperation =
      operation === 'view' ||
      operation === 'search' ||
      operation === 'search_paths' ||
      operation === 'search_content' ||
      (normalizedToolId === 'p1_file_view' && !operation) ||
      (normalizedToolId === 'p1_file_search' && !operation);
    if (!isSessionScopedReadOperation) {
      return false;
    }
    const requiresFileTarget =
      operation === 'view' || (normalizedToolId === 'p1_file_view' && !operation);

    const requestSessionId =
      params.requestSessionId || this.inferSessionIdFromToolArgs(params.args);
    if (!requestSessionId) {
      return false;
    }

    const expectedSessionPath = resolveSessionPath(this.storageManager, {
      sessionId: requestSessionId,
      agentId: params.agentId,
    });
    const absoluteSessionPath = path.resolve(expectedSessionPath);
    const approvedSessionRoots = new Set<string>([absoluteSessionPath]);
    try {
      approvedSessionRoots.add(fs.realpathSync.native(absoluteSessionPath));
    } catch {
      // Best effort only; session folder may not exist yet.
    }

    const candidatePaths = [
      normalizeOptionalString(params.args?.sessionReadPath),
      normalizeOptionalString(params.args?.file_path),
      normalizeOptionalString(params.args?.path),
    ].filter((value): value is string => Boolean(value));
    if (candidatePaths.length === 0) {
      return false;
    }

    for (const candidatePath of candidatePaths) {
      const resolvedCandidatePath = path.isAbsolute(candidatePath)
        ? path.resolve(candidatePath)
        : path.resolve(absoluteSessionPath, candidatePath);

      const parsedSessionPath = extractAgentSessionFromPath(resolvedCandidatePath);
      if (
        parsedSessionPath?.agentId === params.agentId &&
        parsedSessionPath.sessionId === requestSessionId
      ) {
        approvedSessionRoots.add(parsedSessionPath.sessionRoot);
        try {
          approvedSessionRoots.add(fs.realpathSync.native(parsedSessionPath.sessionRoot));
        } catch {
          // Best effort only.
        }
      }

      const normalizedCandidatePaths = new Set<string>([resolvedCandidatePath]);
      try {
        const stats = fs.statSync(resolvedCandidatePath);
        if (requiresFileTarget && !stats.isFile()) {
          continue;
        }
        if (!requiresFileTarget && !stats.isFile() && !stats.isDirectory()) {
          continue;
        }
        normalizedCandidatePaths.add(fs.realpathSync.native(resolvedCandidatePath));
      } catch {
        if (requiresFileTarget) {
          continue;
        }
        // Search operations may target session-relative paths that do not exist yet.
        // We still allow these as long as lexical containment checks keep them inside
        // the active session folder.
      }

      for (const sessionRoot of approvedSessionRoots) {
        for (const normalizedCandidatePath of normalizedCandidatePaths) {
          const relativePath = path.relative(sessionRoot, normalizedCandidatePath);
          if (!relativePath.startsWith('..') && !path.isAbsolute(relativePath)) {
            return true;
          }
        }
      }
    }

    return false;
  }

  private resolveSchemaReadOnlyActions(toolName: string): boolean | string[] | undefined {
    const schema = getToolSchema(toolName) as Record<string, unknown> | undefined;
    if (!schema || typeof schema !== 'object') {
      return undefined;
    }
    const schemaReadOnly = schema.isReadOnly;
    if (typeof schemaReadOnly === 'boolean') {
      return schemaReadOnly;
    }
    if (Array.isArray(schemaReadOnly)) {
      const normalized = schemaReadOnly.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0
      );
      if (normalized.length > 0) {
        return normalized;
      }
    }
    const schemaAutoExecute = (schema as any).x_aglit_ai_autoexecute;
    if (Array.isArray(schemaAutoExecute)) {
      const normalized = schemaAutoExecute.filter(
        (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
      );
      if (normalized.length > 0) {
        return normalized;
      }
    }
    return undefined;
  }

  private executeToolsChildrenRequireApproval(params: {
    agentConfig: AgentConfig;
    toolApprovalMode: ToolApprovalMode;
    args?: Record<string, any>;
    agentId: string;
    requestSessionId?: string;
  }): boolean {
    const childCalls = this.getExecuteToolsChildCalls(params.args);
    if (childCalls.length === 0) {
      return false;
    }

    // Run child schema preflight before wrapper approval gating.
    // If any child call is structurally invalid, let execute_tools run and return
    // its preflight_failed result directly rather than pausing for approval first.
    for (const [index, child] of childCalls.entries()) {
      const normalizedChildToolName = normalizeToolIdentifier(child.toolName);
      const candidateToolNames = Array.from(
        new Set(
          [child.toolName, normalizedChildToolName]
            .map(name => normalizeOptionalString(name))
            .filter((name): name is string => Boolean(name))
        )
      );
      const schemaToolName = candidateToolNames.find(candidate =>
        Boolean(getToolSchema(candidate)?.inputSchema)
      );
      if (!schemaToolName) {
        continue;
      }
      const validation = validateToolInputArgs(schemaToolName, child.parameters);
      if (!validation.ok) {
        console.warn(
          '⚠️ [AgentManagementService] execute_tools wrapper preflight failed before approval',
          {
            childIndex: index,
            childToolName: schemaToolName,
            error: validation.error,
          }
        );
        return false;
      }
    }

    for (const child of childCalls) {
      const childAutoApprovedSessionScopedRead = this.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: child.toolName,
        args: child.parameters,
        agentId: params.agentId,
        requestSessionId: params.requestSessionId,
      });
      if (childAutoApprovedSessionScopedRead) {
        continue;
      }
      const childReadOnly = this.resolveSchemaReadOnlyActions(child.toolName);
      const childTool = {
        id: child.toolName,
        name: child.toolName,
        ...(childReadOnly !== undefined ? { isReadOnly: childReadOnly } : {}),
      } as ProviderTool;
      if (
        this.toolRequiresApproval(
          params.agentConfig,
          childTool,
          child.toolName,
          params.toolApprovalMode,
          child.parameters,
          {
            agentId: params.agentId,
            requestSessionId: params.requestSessionId,
          }
        )
      ) {
        return true;
      }
    }

    return false;
  }

  public async executeToolsChildAllowedActions(params: {
    agentId: string;
    toolName: string;
  }): Promise<string[] | null> {
    const agentConfig = await this.getAgent(params.agentId);
    if (!agentConfig) {
      return null;
    }

    let tool: ProviderTool | null = null;
    try {
      const toolsProvider = this.requireToolsProviderService();
      tool = (await toolsProvider.findTool(params.toolName)) ?? null;
    } catch {
      tool = null;
    }

    if (!tool) {
      const schemaReadOnly = this.resolveSchemaReadOnlyActions(params.toolName);
      tool = {
        id: params.toolName,
        name: params.toolName,
        ...(schemaReadOnly !== undefined ? { isReadOnly: schemaReadOnly } : {}),
      } as ProviderTool;
    }

    return this.resolveAllowedActionsForTool(agentConfig, tool, params.toolName);
  }

  public async executeToolsChildRequiresApproval(params: {
    agentId: string;
    sessionId?: string;
    toolName: string;
    args?: Record<string, any>;
  }): Promise<boolean> {
    const { agentId, toolName } = params;
    const childArgs = params.args && typeof params.args === 'object' ? params.args : {};
    const childSessionPath = params.sessionId
      ? resolveSessionPath(this.storageManager, { sessionId: params.sessionId, agentId })
      : null;
    const consumerMode = consumerToolApprovalMode(
      childSessionPath ? readSessionConfig(childSessionPath)?.toolApprovalMode : null
    );

    const toolApprovalMode =
      consumerMode ??
      (this.systemSettingsService ? await this.systemSettingsService.getToolApprovalMode() : 'all');

    if (params.sessionId && !consumerMode && toolApprovalMode !== 'intelligent') {
      const inMemoryAutoApprove = getSessionAutoApproveTools(params.sessionId);
      if (inMemoryAutoApprove === true) {
        return false;
      }

      const sessionPath =
        this.storageManager && typeof this.storageManager.getFullFilePath === 'function'
          ? resolveSessionPath(this.storageManager, { sessionId: params.sessionId })
          : null;
      const sessionConfig = sessionPath ? readSessionConfig(sessionPath) : null;
      if (sessionConfig?.autoApproveTools === true) {
        return false;
      }
    }

    const agentConfig = await this.getAgent(agentId);
    if (!agentConfig) {
      return true;
    }


    let tool: ProviderTool | null = null;
    try {
      const toolsProvider = this.requireToolsProviderService();
      tool = (await toolsProvider.findTool(toolName)) ?? null;
    } catch {
      tool = null;
    }

    if (!tool) {
      const schemaReadOnly = this.resolveSchemaReadOnlyActions(toolName);
      tool = {
        id: toolName,
        name: toolName,
        ...(schemaReadOnly !== undefined ? { isReadOnly: schemaReadOnly } : {}),
      } as ProviderTool;
    }

    if (consumerMode) {
      if (
        this.isNeverApprovalToolAction(
          toolName,
          this.getToolOperation(childArgs)?.toLowerCase(),
          true
        ) ||
        this.shouldAutoApproveSessionScopedFileRead({
          requestedToolName: toolName,
          args: childArgs,
          agentId,
          requestSessionId: params.sessionId,
        }) ||
        this.isConsumerExecuteToolsApprovalExempt({
          toolName,
          args: childArgs,
          agentId,
          requestSessionId: params.sessionId,
        })
      ) {
        return false;
      }
      return consumerToolRequiresApproval({
        mode: consumerMode,
        readOnly:
          this.resolveAutoExecuteSetting(
            tool.isReadOnly,
            this.getToolOperation(childArgs)?.toLowerCase()
          ) === true || this.isCustomInvokeReadOnlyAction(childArgs),
        riskScore: this.extractToolRiskScore(childArgs),
        sensitive:
          this.resolveIntelligentApprovalPolicyRequiresApproval({
            tool,
            requestedToolName: toolName,
            args: childArgs,
          }) === true,
        policyRequiresApproval: this.resolveIntelligentApprovalPolicyRequiresApproval({
          tool,
          requestedToolName: toolName,
          args: childArgs,
        }),
      });
    }
    return this.toolRequiresApproval(agentConfig, tool, toolName, toolApprovalMode, childArgs, {
      agentId,
      requestSessionId: params.sessionId,
    });
  }

  private toolRequiresApproval(
    agentConfig: AgentConfig,
    tool: ProviderTool,
    requestedToolName: string,
    toolApprovalMode: ToolApprovalMode,
    args?: Record<string, any>,
    context?: {
      agentId?: string;
      requestSessionId?: string;
    }
  ): boolean {
    const operation = this.getToolOperation(args)?.toLowerCase();
    const normalizedToolId = normalizeToolIdentifier(
      requestedToolName || tool.id || tool.name || ''
    ).toLowerCase();
    // These tool actions are always safe control-plane/session actions and should never
    // be blocked behind approvals.
    if (this.isNeverApprovalToolAction(normalizedToolId, operation)) {
      return false;
    }
    // Check agent-specific and tool-specific auto-execute configuration FIRST
    // This ensures x_aglit_ai_autoexecute in schemas takes precedence over global approval mode
    const { override, defaultOverride } = this.resolveToolContextOverrides(
      agentConfig,
      tool,
      requestedToolName
    );

    // Explicit approval-free overrides take highest precedence. These are used for safe
    // control-plane tools and should remain quiet even when global approval modes change.
    if (override?.requires_approval === false) {
      return false;
    }
    if (defaultOverride?.requires_approval === false) {
      return false;
    }

    if (normalizedToolId === 'p1_system' && operation === 'execute_tools') {
      return this.executeToolsChildrenRequireApproval({
        agentConfig,
        toolApprovalMode,
        args,
        agentId: context?.agentId ?? agentConfig.id,
        requestSessionId: context?.requestSessionId,
      });
    }

    // Apply global approval mode next:
    // - "none" bypasses all approvals
    // - "all" forces approval for all tools (except explicit hardcoded and per-agent overrides above)
    if (toolApprovalMode === 'none') {
      return false;
    }

    if (toolApprovalMode === 'intelligent') {
      const intelligentPolicyRequiresApproval =
        this.resolveIntelligentApprovalPolicyRequiresApproval({
          tool,
          requestedToolName,
          args,
        });
      return consumerToolRequiresApproval({
        mode: 'intelligent',
        readOnly: this.resolveAutoExecuteSetting(tool.isReadOnly, operation) === true ||
          this.isCustomInvokeReadOnlyAction(args),
        riskScore: this.extractToolRiskScore(args),
        sensitive: intelligentPolicyRequiresApproval === true,
        policyRequiresApproval: intelligentPolicyRequiresApproval,
      });
    }

    // Explicit approval-required overrides still apply when no per-call intelligent
    // score is available, and in "all"/"read_only" compatibility modes.
    if (override?.requires_approval === true) {
      return true;
    }
    if (defaultOverride?.requires_approval === true) {
      return true;
    }

    if (toolApprovalMode === 'all') {
      return true;
    }

    const overrideAutoExecute = this.resolveAutoExecuteSetting(override?.isReadOnly, operation);
    const toolAutoExecute = this.resolveAutoExecuteSetting(tool?.isReadOnly, operation);

    if (this.isCustomInvokeReadOnlyAction(args)) {
      return false;
    }

    // Note: camera capture is treated like any other non-autoexecute action.
    // The remote permission dialog is separate from our tool approval layer.

    // For "read_only", schema-level auto-execute determines which operations can run without approval.
    if (overrideAutoExecute !== undefined) {
      return overrideAutoExecute === false;
    }

    if (toolAutoExecute !== undefined) {
      return toolAutoExecute === false;
    }

    // "read_only" fallback: require approval only when an operation is not marked read-only.
    return false;
  }

  private resolveToolReasonRequirement(
    agentConfig: AgentConfig,
    tool: ProviderTool,
    requestedToolName: string
  ): { required: boolean; hint?: string } {
    const { override, defaultOverride } = this.resolveToolContextOverrides(
      agentConfig,
      tool,
      requestedToolName
    );

    const coerce = (value: unknown): { required: boolean; hint?: string; explicit: boolean } => {
      if (value === undefined) {
        return { required: false, explicit: false };
      }
      if (value === true) {
        return { required: true, explicit: true };
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.length === 0) {
          return { required: false, explicit: true };
        }
        return { required: true, hint: trimmed, explicit: true };
      }
      if (value === false || value === null) {
        return { required: false, explicit: true };
      }
      return { required: false, explicit: true };
    };

    const overrideResult = coerce((override as any)?.reason);
    if (overrideResult.explicit) {
      return { required: overrideResult.required, hint: overrideResult.hint };
    }

    const defaultResult = coerce((defaultOverride as any)?.reason);
    if (defaultResult.explicit) {
      return { required: defaultResult.required, hint: defaultResult.hint };
    }

    if (agentConfig.id === ROOT_AGENT_ID) {
      return { required: true };
    }

    return { required: false };
  }

  private applyReasonRequirementToSystemPrompt(agent: AgentConfig): AgentConfig {
    const contexts: Record<string, AgentToolContext | undefined> =
      agent.toolIdToAgentSpecificToolContext || {};
    const requiresReason = Object.values(contexts).some(context => {
      const raw = (context as any)?.reason;
      return raw === true || (typeof raw === 'string' && raw.trim().length > 0);
    });

    if (!requiresReason) {
      return agent;
    }

    const instruction =
      'When calling any tool, include `x_aglit_ai_tool_reason` with a brief justification (e.g., "checking current page state", "clicking submit button").';

    if (typeof agent.systemPrompt === 'string' && agent.systemPrompt.includes('reason')) {
      return agent;
    }

    const systemPrompt = agent.systemPrompt
      ? `${agent.systemPrompt.trim()}\n\nCRITICAL: ${instruction}`
      : `CRITICAL: ${instruction}`;

    return { ...agent, systemPrompt };
  }

  async listAgents(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      // Get all available agents - return full agent configs including introductionPhrases, etc.
      const allAgents = await this.getAllAgents();

      // Return full agent data with userId added, but exclude systemPrompt (too large)
      const agents = allAgents.map(({ systemPrompt: _, ...agent }) => ({
        ...agent,
        userId,
      }));

      res.json({ agents });
    } catch (error) {
      console.error('List agents error:', error);
      res.status(500).json({ error: 'Failed to list agents' });
    }
  }

  /**
   * Log tool execution to filesystem for session history reconstruction
   */
  private async syncRemoteSnapshotsAfterTool(
    agentId: string,
    sessionId: string | undefined,
    toolName: string,
    result: CallToolResult | null | undefined
  ): Promise<void> {
    if (!sessionId || !result) {
      return;
    }

    const remoteAccess = this.remoteAccessService;
    if (!remoteAccess || typeof remoteAccess.updateStreamSnapshots !== 'function') {
      return;
    }

    try {
      const payloadData = {
        toolName,
        result,
        _meta: (result as any)?._meta,
        metadata: (result as any)?.metadata,
      };

      const context = resolveTerminalStreamContext(sessionId, payloadData);
      if (!context) {
        return;
      }

      const textOutput = extractTerminalText(payloadData);
      const deriveTerminalMessage = (raw: string | null | undefined): string => {
        if (!raw || typeof raw !== 'string') {
          return 'Terminal stream active';
        }

        const stripAnsi = (value: string): string =>
          value
            .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
            .replace(/\u001b\][^\u0007]*\u0007/g, '')
            .replace(/\u001b\][^\u001b]*\u001b\\/g, '')
            .replace(/\u001b[=<>]/g, '')
            .replace(/\u001b[@-Z\\-_]/g, '')
            .replace(/[\u0007\u0000]/g, '');

        const extractCodeBlock = (source: string, heading: RegExp): string | null => {
          const headingMatch = heading.exec(source);
          if (!headingMatch) {
            return null;
          }
          const afterHeading = source.slice(headingMatch.index + headingMatch[0].length);
          const codeMatch = afterHeading.match(/```([\s\S]*?)```/);
          if (!codeMatch) {
            return null;
          }
          return stripAnsi(codeMatch[1]).trim();
        };

        const currentBuffer = extractCodeBlock(
          raw,
          /\*\*Current Terminal Buffer(?: \(tail\))?\*\*\s*/i
        );
        if (currentBuffer && currentBuffer.length > 0) {
          return currentBuffer;
        }

        const outputBlock = extractCodeBlock(raw, /\*\*Output\*\*\s*/i);
        if (outputBlock && outputBlock.length > 0) {
          return outputBlock;
        }

        const sanitized = stripAnsi(raw).trim();
        return sanitized.length > 0 ? sanitized : 'Terminal stream active';
      };

      const message = deriveTerminalMessage(textOutput);

      const metadata =
        context.metadata && Object.keys(context.metadata).length > 0
          ? (context.metadata as Record<string, any>)
          : null;

      const now = Date.now();

      // Write terminal message to asset file
      let terminalPath: string | undefined;
      if (message && message.length > 0) {
        try {
          const backlogFilename = `${context.streamId}.ansi`;
          const backlogFullPath = this.storageManager.getFullFilePath(
            ['sessions', sessionId, 'terminal-assets', backlogFilename],
            { ensureParent: true }
          );
          const fsSync = require('fs');
          fsSync.writeFileSync(backlogFullPath, message, 'utf-8');
          terminalPath = `/session-assets/sessions/${sessionId}/terminal-assets/${backlogFilename}`;
        } catch (writeError) {
          console.warn(
            '⚠️ [AgentManagementService] Failed to write terminal asset file:',
            writeError instanceof Error ? writeError.message : writeError
          );
        }
      }

      const snapshot: PersistedStreamSnapshot = {
        streamId: context.streamId,
        sessionId,
        agentId,
        appId: 'terminal',
        appName: 'Terminal',
        windowId: context.streamId,
        windowName: context.title ?? 'Terminal',
        timestamp: now,
        updatedAt: now,
        frames: terminalPath
          ? [
              {
                type: 'terminal' as const,
                path: terminalPath,
                format: 'ansi' as const,
                timestamp: now,
              },
            ]
          : undefined,
      };

      const updates: StreamSnapshotUpdates = {
        sessionId,
        terminalSnapshots: {
          [context.streamId]: snapshot,
        },
      };

      await remoteAccess.updateStreamSnapshots(agentId, updates);
    } catch (error) {
      console.warn(
        '⚠️ [AgentManagementService] Failed to sync remote snapshots for tool result:',
        error instanceof Error ? error.message : error
      );
    }
  }

  private async logToolExecutionStart(
    agentId: string,
    toolName: string,
    args: any,
    sessionPath: string,
    options: {
      toolExecutionId: string;
      timestamp: string;
      displayName?: string;
      metadata?: Record<string, unknown>;
    }
  ): Promise<void> {
    try {
      if (!sessionPath) {
        return;
      }

      // Skip tool-use logging for hidden sessions to save disk space
      if (sessionPath.endsWith('/hidden') || sessionPath.includes('/hidden/')) {
        return;
      }

      const toolUseDir = path.join(sessionPath, 'tool-use');
      // Use async mkdir - creates if needed, no-op if exists
      await fs.promises.mkdir(toolUseDir, { recursive: true });

      const timestampForFile = options.timestamp.replace(/:/g, '-').replace(/\.\d+Z$/, 'Z');
      // Approval already created the original execution receipt. Keep its path
      // and decision metadata when transitioning to execution; a second file
      // makes exact-ID result readers ambiguous and can strand the waiting agent.
      const mappedPath = this.toolExecutionFileMap.get(options.toolExecutionId);
      const originalPath = (mappedPath && path.dirname(mappedPath) === toolUseDir ? mappedPath : null) ??
        await this.findExistingToolExecutionFilePath(sessionPath, options.toolExecutionId);
      const originalRecord = originalPath
        ? JSON.parse(await fs.promises.readFile(originalPath, 'utf8'))
        : null;
      if (originalRecord && originalRecord.request?.toolName !== toolName) {
        throw new Error('Original execution receipt belongs to a different tool.');
      }
      const toolFilePath = originalPath ?? path.join(toolUseDir, `${timestampForFile}_${options.toolExecutionId}.json`);
      const toolFileName = path.basename(toolFilePath);

      const metadata = {
        ...originalRecord?.metadata,
        provider: 'mcp',
        agentId: agentId,
        mode: 'one-shot',
        isExecuting: true,
        ...(options.metadata ?? {}),
        ...(options.displayName
          ? {
              displayName: options.displayName,
            }
          : {}),
        toolUseFileName: toolFileName,
        toolUseFilePath: toolFilePath,
      };

      const sanitizedArgs = sanitizeToolResponseForStorage(args);
      const toolFileData = {
        ...originalRecord,
        request: {
          toolName: toolName,
          arguments: sanitizedArgs,
        },
        response: null, // Will be filled in when execution completes
        isError: false,
        timestamp: options.timestamp,
        metadata,
      };

      await writeSessionConfigFile(toolFilePath, toolFileData as Record<string, unknown>);
      this.toolExecutionFileMap.set(options.toolExecutionId, toolFilePath);
      verboseLog(`📝 [AgentManagementService] Logged tool start to tool-use: ${toolFileName}`);

      const toolLogEntry = {
        role: 'tool',
        tool_name: toolName,
        tool_use_id: options.toolExecutionId,
        content: 'PENDING_EXECUTION',
        arguments: sanitizedArgs,
        is_error: false,
        timestamp: options.timestamp,
        metadata: {
          ...metadata,
          },
      };
      appendSessionTimelineEntry(sessionPath, toolLogEntry);
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to log tool start:', error);
    }
  }

  private async logToolExecution(
    agentId: string,
    toolName: string,
    args: any,
    result: any,
    sessionPath: string,
    options?: {
      toolExecutionId?: string;
      approvalStatus?: 'approved' | 'rejected';
      message?: string;
      displayName?: string;
      metadata?: Record<string, unknown>;
      throwOnError?: boolean;
    }
  ): Promise<void> {
    try {
      // Session path is required for logging
      if (!sessionPath) {
        console.warn('⚠️ [AgentManagementService] Cannot log tool execution: no session path');
        return;
      }

      // Extract result content
      const resultForStorage = sanitizeToolResponseForStorage(result ?? null);
      const argsForStorage = sanitizeToolResponseForStorage(args);
      let resultContent = '';
      if (resultForStorage?.structuredContent) {
        // MCP content can be only a summary; preserve the canonical business output
        // so ordinary chat history reads do not require the full tool-use artifact.
        resultContent = JSON.stringify(resultForStorage.structuredContent);
      } else if (Array.isArray(resultForStorage?.content)) {
        resultContent = resultForStorage.content
          .map((item: any) => item?.text || item?.url || JSON.stringify(item))
          .join('\n');
      } else if (Array.isArray(resultForStorage)) {
        resultContent = resultForStorage
          .map((item: any) => item?.text || item?.url || JSON.stringify(item))
          .join('\n');
      } else if (typeof resultForStorage === 'string') {
        resultContent = resultForStorage;
      } else if (
        resultForStorage &&
        typeof resultForStorage === 'object' &&
        typeof resultForStorage.content === 'string'
      ) {
        resultContent = resultForStorage.content;
      } else {
        resultContent = JSON.stringify(resultForStorage, null, 2);
      }

      // Create a timeline entry matching the historical chat log shape.
      const toolUseId =
        options?.toolExecutionId ||
        `mcp-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`;
      const timestampIso = new Date().toISOString();

      // Skip tool-use file logging for hidden sessions to save disk space
      const isHiddenSession = sessionPath.endsWith('/hidden') || sessionPath.includes('/hidden/');
      if (isHiddenSession) {
        return;
      }

      const toolUseDir = path.join(sessionPath, 'tool-use');
      // Use async mkdir - creates if needed, no-op if exists
      await fs.promises.mkdir(toolUseDir, { recursive: true });

      let toolFilePath = '';
      let toolFileName = '';
      let existingStartData: any | null = null;

      if (options?.toolExecutionId) {
        const existingPath = this.toolExecutionFileMap.get(options.toolExecutionId);
        if (existingPath && path.dirname(existingPath) === toolUseDir) {
          try {
            // Check if file exists and read it in one async call
            const existingRaw = await fs.promises.readFile(existingPath, 'utf-8');
            toolFilePath = existingPath;
            toolFileName = path.basename(existingPath);
            existingStartData = JSON.parse(existingRaw);
          } catch (readError: any) {
            if (readError?.code !== 'ENOENT') {
              console.warn(
                '⚠️ [AgentManagementService] Failed to read existing tool start record:',
                readError
              );
            }
            existingStartData = null;
          }
          this.toolExecutionFileMap.delete(options.toolExecutionId);
        }

        if (!toolFilePath) {
          const recoveredPath = await this.findExistingToolExecutionFilePath(
            sessionPath,
            options.toolExecutionId
          );
          if (recoveredPath) {
            try {
              const existingRaw = await fs.promises.readFile(recoveredPath, 'utf-8');
              toolFilePath = recoveredPath;
              toolFileName = path.basename(recoveredPath);
              existingStartData = JSON.parse(existingRaw);
            } catch (readError: any) {
              if (readError?.code !== 'ENOENT') {
                console.warn(
                  '⚠️ [AgentManagementService] Failed to recover existing tool start record:',
                  readError
                );
              }
              existingStartData = null;
            }
          }
        }
      }

      if (!toolFilePath) {
        const timestampForFile = timestampIso.replace(/:/g, '-').replace(/\.\d+Z$/, 'Z');
        toolFileName = `${timestampForFile}_${toolUseId}.json`;
        toolFilePath = path.join(toolUseDir, toolFileName);
      }

      const resultAudioPath =
        typeof resultForStorage?._meta?.result?.audioPath === 'string'
          ? resultForStorage._meta.result.audioPath
          : typeof resultForStorage?.audioPath === 'string'
            ? resultForStorage.audioPath
            : null;
      const toolResponseMeta =
        resultForStorage &&
        typeof resultForStorage === 'object' &&
        resultForStorage._meta &&
        typeof resultForStorage._meta === 'object'
          ? (resultForStorage._meta as Record<string, unknown>)
          : null;
      const parentSessionId = path.basename(sessionPath);
      const childSessionId =
        toolName === 'p1_chat' &&
        args?.action === 'send_message' &&
        typeof toolResponseMeta?.sessionId === 'string' &&
        toolResponseMeta.sessionId.trim().length > 0
          ? toolResponseMeta.sessionId.trim()
          : null;
      const childAgentId =
        childSessionId &&
        typeof toolResponseMeta?.agentId === 'string' &&
        toolResponseMeta.agentId.trim().length > 0
          ? toolResponseMeta.agentId.trim()
          : null;
      const subsessionMetadata =
        childSessionId && childAgentId && childSessionId !== parentSessionId
          ? {
              childSessionId,
              childAgentId,
              parentSessionId,
              parentAgentId: agentId,
              parentToolExecutionId: toolUseId,
              spawnedSubsession: {
                parentSessionId,
                parentAgentId: agentId,
                parentToolExecutionId: toolUseId,
                childSessionId,
                childAgentId,
              },
            }
          : {};
      // Keep full response metadata in the audit artifact. The text-only timeline
      // retains only the bounded assignment presentation needed without full-tool reads.
      const metadata = {
        provider: 'mcp',
        agentId: agentId,
        mode: 'one-shot',
        isExecuting: false,
        ...(options?.metadata ?? {}),
        ...projectTaskAssignmentPresentation(toolResponseMeta),
        ...(toolResponseMeta?.waitingForUserResolved === true
          ? { waitingForUserResolved: true }
          : {}),
        ...subsessionMetadata,
        ...(resultAudioPath ? { audioPath: resultAudioPath } : {}),
        ...(options?.approvalStatus ? { approvalStatus: options.approvalStatus } : {}),
        ...(options?.message ? { message: options.message } : {}),
        ...(options?.displayName
          ? {
              displayName: options.displayName,
            }
          : {}),
        toolUseFileName: toolFileName,
        toolUseFilePath: toolFilePath,
      };

      const toolLogEntry = {
        role: 'tool',
        tool_name: toolName,
        tool_use_id: toolUseId,
        content: resultContent,
        arguments: argsForStorage,
        is_error: resultForStorage?.isError || false,
        timestamp: timestampIso,
        metadata,
      };

      appendSessionTimelineEntry(sessionPath, toolLogEntry);
      verboseLog(`📝 [AgentManagementService] Logged MCP tool to session timeline: ${toolName}`);

      const mergedMetadata = {
        ...(existingStartData?.metadata ?? {}),
        ...toolLogEntry.metadata,
        isExecuting: false,
        completedAt: timestampIso,
      };
      delete (mergedMetadata as Record<string, unknown>).pendingApproval;
      delete (mergedMetadata as Record<string, unknown>).isPendingApproval;
      (mergedMetadata as Record<string, unknown>).status = resultForStorage?.isError
        ? 'error'
        : 'completed';

      // Delivering a clarification completes this tool call, not the user's
      // pending interaction. Keep its original decision record resolvable.
      const pendingInteraction = this.toolApprovalService.getPendingApproval(toolUseId);
      const retainsPendingInteraction = pendingInteraction?.status === 'pending' &&
        pendingInteraction.agentId === agentId && pendingInteraction.sessionId === parentSessionId &&
        pendingInteraction.toolName === toolName;
      if (retainsPendingInteraction) {
        Object.assign(mergedMetadata, pendingInteraction, { isExecuting: false });
        delete (mergedMetadata as Record<string, unknown>).completedAt;
      }

      const toolFileData = {
        request: sanitizeToolResponseForStorage(
          existingStartData?.request ?? {
            toolName: toolName,
            arguments: argsForStorage,
          }
        ),
        response: retainsPendingInteraction
          ? { ...resultForStorage, status: 'pending_approval', approvalRequired: true }
          : resultForStorage,
        isError: resultForStorage?.isError || false,
        timestamp: timestampIso,
        metadata: mergedMetadata,
      };

      await writeSessionConfigFile(toolFilePath, toolFileData as Record<string, unknown>);
      const responseRecord =
        resultForStorage && typeof resultForStorage === 'object'
          ? (resultForStorage as Record<string, unknown>)
          : null;
      const responseMeta =
        responseRecord?._meta && typeof responseRecord._meta === 'object'
          ? (responseRecord._meta as Record<string, unknown>)
          : null;
      const responseMetaResult =
        responseMeta?.result && typeof responseMeta.result === 'object'
          ? (responseMeta.result as Record<string, unknown>)
          : null;
      const persistedResponse =
        toolFileData.response && typeof toolFileData.response === 'object'
          ? (toolFileData.response as Record<string, unknown>)
          : null;
      const pendingApprovalPersisted =
        persistedResponse?.status === 'pending_approval' ||
        responseMetaResult?.status === 'pending_approval' ||
        responseMeta?.approvalStatus === 'pending';
      if (pendingApprovalPersisted && !(retainsPendingInteraction && pendingInteraction.pausedType === 'manual')) {
        const metadataRecord = mergedMetadata as Record<string, unknown>;
        const presentationRecord =
          metadataRecord.presentation && typeof metadataRecord.presentation === 'object'
            ? (metadataRecord.presentation as Record<string, unknown>)
            : metadataRecord;
        const pendingEntry: PendingApprovalEntry = {
          id:
            typeof metadataRecord.id === 'string' && metadataRecord.id.trim().length > 0
              ? metadataRecord.id.trim()
              : toolUseId,
          agentId:
            typeof metadataRecord.agentId === 'string' && metadataRecord.agentId.trim().length > 0
              ? metadataRecord.agentId.trim()
              : agentId,
          toolName,
          presentation: createToolPresentation({
            toolName,
            resolvedToolId:
              typeof presentationRecord.resolvedToolId === 'string'
                ? presentationRecord.resolvedToolId
                : toolName,
            displayName:
              typeof presentationRecord.displayName === 'string'
                ? presentationRecord.displayName
                : toolName,
            actionLabel:
              typeof presentationRecord.actionLabel === 'string'
                ? presentationRecord.actionLabel
                : null,
            appIcon:
              typeof presentationRecord.appIcon === 'string' ? presentationRecord.appIcon : null,
            appId: typeof presentationRecord.appId === 'string' ? presentationRecord.appId : null,
          }),
          arguments: argsForStorage && typeof argsForStorage === 'object' ? argsForStorage : {},
          sessionId:
            typeof metadataRecord.sessionId === 'string' &&
            metadataRecord.sessionId.trim().length > 0
              ? metadataRecord.sessionId.trim()
              : path.basename(sessionPath),
          sessionPath,
          requestedAt:
            typeof metadataRecord.requestedAt === 'string' &&
            metadataRecord.requestedAt.trim().length > 0
              ? metadataRecord.requestedAt
              : timestampIso,
          status: 'pending',
          ...(typeof metadataRecord.message === 'string'
            ? { message: metadataRecord.message }
            : {}),
          ...(typeof metadataRecord.approvalRequest === 'string'
            ? { approvalRequest: metadataRecord.approvalRequest }
            : {}),
          ...(typeof metadataRecord.riskScore === 'number'
            ? { riskScore: metadataRecord.riskScore }
            : {}),
          ...(metadataRecord.previewPayload && typeof metadataRecord.previewPayload === 'object'
            ? { previewPayload: metadataRecord.previewPayload as Record<string, unknown> }
            : {}),
          ...(metadataRecord.isRemoteSession === true ? { isRemoteSession: true } : {}),
        };
        void this.notifyEmailRelayPendingApproval(pendingEntry);
      }
      verboseLog(`📝 [AgentManagementService] Logged MCP tool to tool-use: ${toolFileName}`);
    } catch (error) {
      // Don't throw - logging failures shouldn't break tool execution
      console.warn('⚠️ [AgentManagementService] Failed to log tool execution:', error);
      if (options?.throwOnError) throw error;
    }
  }

  private async findExistingToolExecutionFilePath(
    sessionPath: string,
    toolExecutionId: string
  ): Promise<string | null> {
    try {
      const toolUseDir = path.join(sessionPath, 'tool-use');
      const entries = await fs.promises.readdir(toolUseDir);
      const matches = entries
        .filter(fileName => fileName.endsWith(`_${toolExecutionId}.json`))
        .sort();
      if (matches.length === 0) {
        return null;
      }
      return path.join(toolUseDir, matches[matches.length - 1]!);
    } catch {
      return null;
    }
  }

  private async logApprovedToolExecutionStart(
    agentId: string,
    entry: PendingApprovalEntry
  ): Promise<void> {
    let sessionPath = entry.sessionPath ?? null;
    if (!sessionPath && entry.sessionId) {
      try {
        sessionPath = resolveSessionPath(this.storageManager, { sessionId: entry.sessionId });
      } catch {
        sessionPath = null;
      }
    }
    if (!sessionPath || sessionPath.endsWith('/hidden') || sessionPath.includes('/hidden/')) {
      return;
    }

    const resolvedAt = new Date().toISOString();
    try {
      const existingPath =
        this.toolExecutionFileMap.get(entry.id) ??
        (await this.findExistingToolExecutionFilePath(sessionPath, entry.id));
      if (existingPath) {
        const existingRaw = await fs.promises.readFile(existingPath, 'utf8');
        const existing = JSON.parse(existingRaw) as Record<string, any>;
        existing.response = {
          status: 'pending_execution',
          approvalRequired: true,
          approvalStatus: 'approved',
        };
        existing.isError = false;
        existing.approvalRequired = true;
        existing.metadata = {
          ...(isRecord(existing.metadata) ? existing.metadata : {}),
          status: 'approved',
          approvalStatus: 'approved',
          isExecuting: true,
          resolvedAt,
        };
        await writeSessionConfigFile(existingPath, existing);
        this.toolExecutionFileMap.set(entry.id, existingPath);
      }
    } catch (error) {
      // The timeline transition below is an independent durable resolution signal. Keep writing
      // it even when an old/corrupt tool-use snapshot cannot be updated, otherwise a refresh can
      // reconstruct the stale PENDING_APPROVAL record after the in-memory entry was consumed.
      console.warn(
        '⚠️ [AgentManagementService] Failed to update approved tool-use snapshot:',
        error
      );
    }

    try {
      const resolvedToolId = entry.presentation.resolvedToolId || entry.toolName;
      appendSessionTimelineEntry(sessionPath, {
        role: 'tool',
        tool_name: resolvedToolId,
        tool_use_id: entry.id,
        content: 'PENDING_EXECUTION',
        arguments: sanitizeToolResponseForStorage(entry.arguments),
        is_error: false,
        timestamp: resolvedAt,
        metadata: {
          provider: 'mcp',
          agentId,
          approvalStatus: 'approved',
          isExecuting: true,
          displayName: entry.presentation.displayName,
          resolvedToolId,
        },
      });
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to append approved tool start:', error);
    }
  }

  private async logPendingApproval(
    agentId: string,
    toolName: string,
    args: any,
    pendingEntry: PendingApprovalEntry,
    sessionPath: string
  ): Promise<void> {
    const sessionId = pendingEntry.sessionId ?? null;
    try {
      if (!sessionPath) {
        throw new Error('Cannot persist tool approval without a durable session path.');
      }

      // Preserve hidden-session logging policy, but never publish an approval whose
      // original execution is deliberately omitted from durable storage.
      if (sessionPath.endsWith('/hidden') || sessionPath.includes('/hidden/')) {
        throw new Error('Cannot request durable tool approval in a hidden session.');
      }

      const toolLogEntry = {
        role: 'tool',
        tool_name: toolName,
        tool_use_id: pendingEntry.id,
        content: 'PENDING_APPROVAL',
        arguments: args,
        is_error: false,
        timestamp: pendingEntry.requestedAt,
        metadata: {
          provider: 'mcp',
          agentId,
          mode: 'one-shot',
          approvalStatus: pendingEntry.status,
          ...(typeof pendingEntry.riskScore === 'number'
            ? { riskScore: pendingEntry.riskScore }
            : {}),
          ...(pendingEntry.presentation.displayName
            ? {
                displayName: pendingEntry.presentation.displayName,
              }
            : {}),
          ...(pendingEntry.presentation.resolvedToolId
            ? { resolvedToolId: pendingEntry.presentation.resolvedToolId }
            : {}),
          ...(pendingEntry.presentation.actionLabel
            ? { actionLabel: pendingEntry.presentation.actionLabel }
            : {}),
          ...(pendingEntry.presentation.appIcon
            ? { appIcon: pendingEntry.presentation.appIcon }
            : {}),
          ...(pendingEntry.previewPayload
            ? { previewPayload: pendingEntry.previewPayload }
            : isRecord(pendingEntry.preview)
              ? { previewPayload: pendingEntry.preview }
              : {}),
        },
      };

      appendSessionTimelineEntry(sessionPath, toolLogEntry);

      const toolUseDir = path.join(sessionPath, 'tool-use');
      // Use async mkdir - creates if needed, no-op if exists
      await fs.promises.mkdir(toolUseDir, { recursive: true });

      const timestamp = pendingEntry.requestedAt.replace(/:/g, '-').replace(/\./g, '-');
      const toolFileName = `${timestamp}_${pendingEntry.id}.json`;
      const toolFilePath = path.join(toolUseDir, toolFileName);

      const toolFileData = {
        request: {
          toolName,
          arguments: args,
        },
        response: {
          status: 'pending_approval',
          approvalRequired: true,
        },
        isError: false,
        approvalRequired: true,
        metadata: pendingEntry,
      };

      // Must be sync since toolExecutionFileMap.set needs the file to exist
      await writeSessionConfigFile(toolFilePath, toolFileData as Record<string, unknown>);
      this.toolExecutionFileMap.set(pendingEntry.id, toolFilePath);
      await this.notifyEmailRelayPendingApproval(pendingEntry);
      verboseLog(
        `📝 [AgentManagementService] Logged pending approval to tool-use: ${toolFileName}`
      );

      // Approval UI state is emitted through tool_* events only.
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to log pending approval:', error);
      throw error;
    }
  }

  private async notifyEmailRelayPendingApproval(pendingEntry: PendingApprovalEntry): Promise<void> {
    if (
      pendingEntry.pausedType === 'manual' ||
      pendingEntry.status !== 'pending' ||
      !pendingEntry.sessionId
    ) {
      return;
    }

    try {
      const { TaskEmailRelayService } = await import('../task/task-email-relay-service');
      const emailRelayService = container.resolve(TaskEmailRelayService);
      const result = await emailRelayService.postToolApprovalRequest(
        pendingEntry.sessionId,
        {
          id: pendingEntry.id,
          agentId: pendingEntry.agentId,
          toolName: pendingEntry.toolName,
          presentation: pendingEntry.presentation,
          ...(pendingEntry.approvalRequest
            ? { approvalRequest: pendingEntry.approvalRequest }
            : {}),
          ...(typeof pendingEntry.riskScore === 'number'
            ? { riskScore: pendingEntry.riskScore }
            : {}),
          ...(pendingEntry.previewPayload ? { previewPayload: pendingEntry.previewPayload } : {}),
          ...(pendingEntry.preview ? { preview: pendingEntry.preview } : {}),
        },
        {
          sessionPath: pendingEntry.sessionPath,
        }
      );
      if (result.sent) {
        console.log('📨 [AgentManagementService] Emailed pending approval:', {
          id: pendingEntry.id.slice(0, 8),
          sessionId: pendingEntry.sessionId,
          toolName: pendingEntry.toolName,
        });
      } else if (result.reason === 'no_target') {
        console.warn('⚠️ [AgentManagementService] No email relay target for pending approval:', {
          id: pendingEntry.id.slice(0, 8),
          sessionId: pendingEntry.sessionId,
          sessionPath: pendingEntry.sessionPath,
          toolName: pendingEntry.toolName,
        });
      } else if (result.reason && result.reason !== 'duplicate') {
        console.warn('⚠️ [AgentManagementService] Failed to email pending approval:', {
          id: pendingEntry.id.slice(0, 8),
          sessionId: pendingEntry.sessionId,
          reason: result.reason,
          statusCode: result.statusCode,
          error: result.error,
        });
      }
    } catch (error) {
      console.warn(
        '⚠️ [AgentManagementService] Failed to notify email relay for pending approval:',
        {
          id: pendingEntry.id.slice(0, 8),
          sessionId: pendingEntry.sessionId,
          error: error instanceof Error ? error.message : String(error),
        }
      );
    }
  }

  /**
   * Send a push notification when a session completes
   *
   * Does NOT send notifications for:
   * - User-cancelled sessions (manually stopped by the user)
   *
   * @param agentId - Agent identifier
   * @param agentName - Agent display name
   * @param sessionId - Session identifier
   * @param finalMessage - The final message from respond_to_user tool (notification body)
   * @param initialUserMessage - The first user message in the session (for notification title)
   * @param followUpSuggestions - Optional array of follow-up suggestions from finalize
   * @param imageUrl - Optional URL to an image to display in the notification (visual proof)
   */
  public async sendSessionCompletedPushNotification(
    agentId: string,
    agentName: string,
    sessionId: string,
    finalMessage: string,
    initialUserMessage: string,
    followUpSuggestions?: string[],
    imageUrl?: string,
    attentionKind: 'reply' | 'speak' = 'reply'
  ): Promise<void> {
    console.log(
      `🔔 [AgentManagementService] sendSessionCompletedPushNotification called: agent=${agentId}, session=${sessionId}, hasFinalMessage=${!!finalMessage}, hasImageUrl=${!!imageUrl}`
    );
    if (imageUrl) {
      console.log(`🔔 [AgentManagementService] Image URL for notification: ${imageUrl}`);
    }

    // Check if this was a user-cancelled session - don't send notifications for manual stops
    if (wasSessionUserCancelled(sessionId)) {
      console.log(
        `🔔 [AgentManagementService] Skipping push notification for user-cancelled session: ${sessionId}`
      );
      clearUserCancelledFlag(sessionId);
      return;
    }

    if (!this.pushNotificationService) {
      console.log('🔔 [AgentManagementService] Push notification service not available');
      return;
    }

    const accessToken = await this.getCurrentUserAccessToken();
    console.log(
      `🔔 [AgentManagementService] Access token for notification: ${accessToken ? 'present' : 'none'}`
    );
    // Missing OS-push credentials must not suppress authenticated in-app attention.
    // The shared publisher retains the relay's own authentication boundary.

    try {
      const taskContext = await this.resolveNotificationTaskContext(sessionId);
      const sessionOwner = this.resolveNotificationSessionOwner(sessionId);
      // The persisted session owner is the agent that actually produced this
      // completion. A task may still point at the parent/orchestrating agent
      // after launching a delegated session, so task assignment is fallback
      // routing context only and must not override the session identity.
      const notificationAgentId = sessionOwner.agentId || taskContext.assignedAgentId || agentId;
      const notificationRecipientEmails = await this.resolveNotificationRecipientEmails(
        notificationAgentId,
        sessionId
      );
      if (taskContext.taskId && attentionKind === 'reply') {
        // A task completion notification is the persisted respond_to_user handoff itself.
        // Never manufacture one from task metadata. Text and file outcomes are valid;
        // attach a proof image when the completed work has visual evidence.
        if (!finalMessage.trim()) {
          console.warn(
            `⚠️ [AgentManagementService] Skipping task completion notification without respond_to_user message: ${sessionId}`
          );
          return;
        }
      }
      const results = await this.pushNotificationService.sendSessionCompletedNotification(
        accessToken,
        notificationAgentId,
        sessionId,
        {
          agentName: await this.resolveNotificationAgentName(notificationAgentId, agentName, {
            sessionId,
          }),
          finalMessage,
          imageUrl,
          followUpSuggestions,
          attentionKind,
          allowedNotificationRecipientEmails: notificationRecipientEmails,
          taskName: taskContext.taskName,
          taskTicketId: taskContext.taskTicketId,
          isRecurring: taskContext.isRecurring,
          ...this.resolveNotificationSessionScope(notificationAgentId, sessionId),
        }
      );

      console.log(`🔔 [AgentManagementService] Push notification results:`, results);
      const successCount = results.filter(r => r.success).length;
      if (successCount > 0) {
        console.log(
          `🔔 [AgentManagementService] Sent session completed push notification to ${successCount} device(s)`
        );
      } else if (results.length === 0) {
        console.log('🔔 [AgentManagementService] No devices registered for push notifications');
      }
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to send push notification:', error);
    }
  }

  public async sendTaskClarificationRequiredPushNotification(
    agentId: string,
    agentName: string,
    sessionId: string,
    summary: string,
    imageUrl?: string,
    sourceEventId?: string
  ): Promise<'manager' | 'manager_failed' | undefined> {
    try {
      const { sendEmployeeAttentionReport } = await import('../devices/employee-attention-report');
      if (await sendEmployeeAttentionReport(agentId, sessionId, summary, imageUrl, 'needs_input', sourceEventId)) return 'manager';
    } catch (error) {
      console.warn('[AgentManagementService] Assigned-manager attention delivery failed:', error);
      // Fail closed: an assigned IC must never bypass its liaison after a delivery failure.
      return 'manager_failed';
    }
    if (!this.pushNotificationService) return;
    const accessToken = await this.getCurrentUserAccessToken();
    try {
      const taskContext = await this.resolveNotificationTaskContext(sessionId);
      const sessionOwner = this.resolveNotificationSessionOwner(sessionId);
      // The request_clarification caller passes the executing provider's agent identity.
      // Persisted session/task metadata may still describe the parent that launched it, so
      // it is fallback presentation context only and must never override the live agent.
      const notificationAgentId = agentId;
      const notificationRecipientEmails = await this.resolveNotificationRecipientEmails(
        notificationAgentId,
        sessionId
      );
      const fallbackNotificationAgentName =
        agentName ||
        (sessionOwner.agentId === notificationAgentId ? sessionOwner.agentName : undefined) ||
        notificationAgentId;
      const notificationAgentName = await this.resolveNotificationAgentName(
        notificationAgentId,
        fallbackNotificationAgentName,
        {
          sessionId,
        }
      );
      await this.pushNotificationService.sendTaskClarificationRequiredNotification(
        accessToken,
        notificationAgentId,
        sessionId,
        summary,
        {
          agentName: notificationAgentName,
          ...taskContext,
          imageUrl,
          allowedNotificationRecipientEmails: notificationRecipientEmails,
          ...this.resolveNotificationSessionScope(notificationAgentId, sessionId),
        }
      );
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to send clarification push:', error);
    }
  }

  public async sendTodoCompletedPushNotification(
    agentId: string,
    agentName: string,
    sessionId: string,
    todoId: string,
    todoContent: string,
    completionSummary: string,
    imageUrl?: string,
    evidence?: { toolExecutionId?: string; toolName?: string }
  ): Promise<void> {
    console.log(
      `🔔 [AgentManagementService] sendTodoCompletedPushNotification called: agent=${agentId}, session=${sessionId}, hasImageUrl=${!!imageUrl}`
    );

    if (!this.pushNotificationService) {
      console.log('🔔 [AgentManagementService] Push notification service not available');
      return;
    }

    const accessToken = await this.getCurrentUserAccessToken();
    if (!accessToken && !this.pushNotificationService.canUseManagedDeviceIdentity()) {
      console.log(
        '🔔 [AgentManagementService] No access token available for todo push notification'
      );
      return;
    }

    try {
      const taskContext = await this.resolveNotificationTaskContext(sessionId);
      const sessionOwner = this.resolveNotificationSessionOwner(sessionId);
      // The executing agent owns the todo evidence. Delegated tasks can retain
      // their manager's assignment; that must not change the proof's asset scope.
      const notificationAgentId = agentId;
      // Todos also belong to ordinary chats and migrated manager sessions. A task
      // ticket enriches the title; it is not a notification authorization boundary.
      // Recipient authorization still comes from the authenticated session scope.
      const notificationRecipientEmails = await this.resolveNotificationRecipientEmails(
        notificationAgentId,
        sessionId
      );
      const notificationAgent =
        notificationAgentId === agentId
          ? null
          : await this.getAgent(notificationAgentId).catch(() => null);
      const mayUseSessionOwnerName =
        !taskContext.assignedAgentId && sessionOwner.agentId === notificationAgentId;
      const fallbackNotificationAgentName =
        (notificationAgentId === agentId ? agentName : undefined) ||
        notificationAgent?.name ||
        (mayUseSessionOwnerName ? sessionOwner.agentName : undefined) ||
        notificationAgentId;
      const notificationAgentName = await this.resolveNotificationAgentName(
        notificationAgentId,
        fallbackNotificationAgentName,
        { sessionId }
      );
      const notificationScope = this.resolveNotificationSessionScope(
        notificationAgentId,
        sessionId
      );
      const results = await this.pushNotificationService.sendTodoCompletedNotification(
        accessToken,
        notificationAgentId,
        sessionId,
        {
          agentName: notificationAgentName,
          todoId,
          todoContent,
          completionSummary,
          imageUrl: imageUrl?.trim() || undefined,
          toolExecutionId: evidence?.toolExecutionId,
          toolName: evidence?.toolName,
          taskTicketId: taskContext.taskTicketId,
          taskName: taskContext.taskName,
          allowedNotificationRecipientEmails: notificationRecipientEmails,
          ...notificationScope,
        }
      );

      const successCount = results.filter(r => r.success).length;
      if (successCount > 0) {
        console.log(
          `🔔 [AgentManagementService] Sent todo completed push notification to ${successCount} device(s)`
        );
      } else if (results.length === 0) {
        console.log(
          '🔔 [AgentManagementService] No devices registered for todo push notifications'
        );
      }
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to send todo push notification:', error);
    }
  }

  public async sendAgentMessagePushNotification(
    agentId: string,
    recipientName: string,
    sessionId: string,
    senderName: string,
    message: string
  ): Promise<void> {
    if (!this.pushNotificationService) return;
    const accessToken = await this.getCurrentUserAccessToken();
    if (!accessToken && !this.pushNotificationService.canUseManagedDeviceIdentity()) return;
    try {
      const scope = this.resolveNotificationSessionScope(agentId, sessionId);
      const task = await this.resolveNotificationTaskContext(sessionId).catch(() => null);
      await this.pushNotificationService.sendAgentMessageNotification(
        accessToken,
        agentId,
        sessionId,
        {
          senderName,
          recipientName:
            (await this.resolveNotificationAgentName(agentId, recipientName, {
              sessionId,
            })) || recipientName,
          message,
          ticketId: task?.taskTicketId,
          deviceId: scope.deviceId,
          allowedNotificationRecipientEmails: await this.resolveNotificationRecipientEmails(
            agentId,
            sessionId
          ),
        }
      );
    } catch (error) {
      console.warn('[AgentManagementService] Failed to send agent message push:', error);
    }
  }

  public async sendTaskCreatedPushNotification(
    agentId: string,
    agentName: string,
    taskId: string,
    taskName: string,
    options?: {
      ticketId?: string;
        sessionId?: string;
      imageUrl?: string;
      toolReason?: string;
      assignedByName?: string;
      allowedNotificationRecipientEmails?: string[];
      accessToken?: string;
    }
  ): Promise<void> {
    console.log(
      `🔔 [AgentManagementService] sendTaskCreatedPushNotification called: agent=${agentId}, task=${taskId}`
    );

    if (!this.pushNotificationService) {
      console.log('🔔 [AgentManagementService] Push notification service not available');
      return;
    }

    const accessToken = options?.accessToken?.trim() || (await this.getCurrentUserAccessToken());
    if (!accessToken && !this.pushNotificationService.canUseManagedDeviceIdentity()) {
      console.log(
        '🔔 [AgentManagementService] No access token available for task push notification'
      );
      return;
    }

    try {
      const sessionScope = options?.sessionId
        ? this.resolveNotificationSessionScope(agentId, options.sessionId)
        : {};
      const notificationAgentName = await this.resolveNotificationAgentName(agentId, agentName, {
        sessionId: options?.sessionId,
      });
      const results = await this.pushNotificationService.sendTaskCreatedNotification(
        accessToken,
        agentId,
        taskId,
        {
          agentName: notificationAgentName,
          taskName,
          ticketId: options?.ticketId,
          deviceId: sessionScope.deviceId,
            sessionId: options?.sessionId,
          imageUrl: options?.imageUrl,
          toolReason: options?.toolReason,
          assignedByName: options?.assignedByName,
          allowedNotificationRecipientEmails: options?.allowedNotificationRecipientEmails,
        }
      );

      const successCount = results.filter(r => r.success).length;
      if (successCount > 0) {
        console.log(
          `🔔 [AgentManagementService] Sent task created push notification to ${successCount} device(s)`
        );
      } else if (results.length === 0) {
        console.log(
          '🔔 [AgentManagementService] No devices registered for task push notifications'
        );
      }
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to send task push notification:', error);
    }
  }

  public async sendTaskUpdatedPushNotification(
    agentId: string,
    agentName: string,
    taskId: string,
    taskName: string,
    options?: {
      ticketId?: string;
        sessionId?: string;
      status?: string;
      imageUrl?: string;
      isRecurring?: boolean;
      accessToken?: string;
      progressMessage?: string;
      taskRunId?: string;
      taskUpdateInterval?: number;
      attentionKind?: 'speak';
    }
  ): Promise<boolean> {
    if (options?.sessionId && ['needs_input', 'blocked', 'failed', 'errored'].includes(options.status ?? '')) {
      try {
        const { sendEmployeeAttentionReport } = await import('../devices/employee-attention-report');
        const deliveredToManager = await sendEmployeeAttentionReport(agentId, options.sessionId,
          options.progressMessage || `${taskName}: ${options.status}`, options.imageUrl,
          options.status === 'needs_input' ? 'needs_input' : options.status === 'blocked' ? 'blocked' : 'errored');
        if (deliveredToManager) return true;
      } catch (error) {
        console.warn('[AgentManagementService] Assigned-manager blocker delivery failed:', error);
        return false;
      }
    }
    if (!this.pushNotificationService) return false;
    const accessToken = options?.accessToken?.trim() || (await this.getCurrentUserAccessToken());
    if (!accessToken && !this.pushNotificationService.canUseManagedDeviceIdentity()) {
      console.warn('⚠️ [AgentManagementService] No active access token for task update push');
      return false;
    }
    try {
      const sessionScope = options?.sessionId
        ? this.resolveNotificationSessionScope(agentId, options.sessionId)
        : {};
      const notificationAgentName = await this.resolveNotificationAgentName(agentId, agentName, {
        sessionId: options?.sessionId,
      });
      const results = await this.pushNotificationService.sendTaskUpdatedNotification(
        accessToken,
        agentId,
        taskId,
        {
          agentName: notificationAgentName,
          taskName,
          ticketId: options?.ticketId,
          status: options?.status,
          imageUrl: options?.imageUrl,
          isRecurring: options?.isRecurring,
          progressMessage: options?.progressMessage,
          taskRunId: options?.taskRunId,
          taskUpdateInterval: options?.taskUpdateInterval,
          attentionKind: options?.attentionKind,
          deviceId: sessionScope.deviceId,
            sessionId: options?.sessionId,
        }
      );
      return results.some(result => result.success && result.suppressed !== true);
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to send task update push:', error);
      return false;
    }
  }

  public async sendTodoCancelledPushNotification(
    agentId: string,
    agentName: string,
    sessionId: string,
    todoId: string,
    todoContent: string,
    cancelledReason: string,
    cancelledType?: string
  ): Promise<void> {
    console.log(
      `🔔 [AgentManagementService] sendTodoCancelledPushNotification called: agent=${agentId}, session=${sessionId}, cancelledType=${cancelledType ?? 'none'}`
    );

    if (!this.pushNotificationService) {
      console.log('🔔 [AgentManagementService] Push notification service not available');
      return;
    }

    const accessToken = await this.getCurrentUserAccessToken();
    if (!accessToken && !this.pushNotificationService.canUseManagedDeviceIdentity()) {
      console.log(
        '🔔 [AgentManagementService] No access token available for todo push notification'
      );
      return;
    }

    try {
      const notificationRecipientEmails = await this.resolveNotificationRecipientEmails(
        agentId,
        sessionId
      );
      const results = await this.pushNotificationService.sendTodoCancelledNotification(
        accessToken,
        agentId,
        sessionId,
        {
          agentName: await this.resolveNotificationAgentName(agentId, agentName, { sessionId }),
          todoId,
          todoContent,
          cancelledReason,
          cancelledType,
          allowedNotificationRecipientEmails: notificationRecipientEmails,
          ...this.resolveNotificationSessionScope(agentId, sessionId),
        }
      );

      const successCount = results.filter(r => r.success).length;
      if (successCount > 0) {
        console.log(
          `🔔 [AgentManagementService] Sent todo cancelled push notification to ${successCount} device(s)`
        );
      } else if (results.length === 0) {
        console.log(
          '🔔 [AgentManagementService] No devices registered for todo push notifications'
        );
      }
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to send todo push notification:', error);
    }
  }

  /**
   * Send a push notification when a tool requires approval
   */
  private async sendToolApprovalPushNotification(
    agentId: string,
    agentName: string,
    sessionId: string,
    toolExecutionId: string,
    toolName: string,
    toolReason?: string,
    approvalRequest?: string,
    actionLabel?: string | null,
    appIcon?: string | null,
    toolArgs?: string,
    approvalImage?: string
  ): Promise<void> {
    if (!this.pushNotificationService) {
      verboseLog('🔔 [AgentManagementService] Push notification service not available');
      return;
    }

    try {
      // Relay credentials are optional for publishing authorized in-app attention.
      const accessToken = await this.getCurrentUserAccessToken();
      const notificationAgentName = await this.resolveNotificationAgentName(agentId, agentName, {
        sessionId,
      });
      const taskContext = await this.resolveNotificationTaskContext(sessionId);
      const isStillPending = () => {
        const entry = this.toolApprovalService.getPendingApproval(toolExecutionId);
        return entry?.status === 'pending' && entry.agentId === agentId && entry.sessionId === sessionId;
      };
      if (!isStillPending()) return;
      const results = await this.pushNotificationService.sendToolApprovalNotification(
        accessToken,
        agentId,
        sessionId,
        toolExecutionId,
        {
          agentName: notificationAgentName,
          toolName,
          toolReason,
          approvalRequest,
          actionLabel,
          appIcon,
          toolArgs,
          approvalImage,
          ...taskContext,
          ...this.resolveNotificationSessionScope(agentId, sessionId),
          isStillPending,
        }
      );

      const successCount = results.filter(r => r.success).length;
      if (successCount > 0) {
        console.log(
          `🔔 [AgentManagementService] Sent tool approval push notification to ${successCount} device(s)`
        );
      } else if (results.length === 0) {
        verboseLog('🔔 [AgentManagementService] No devices registered for push notifications');
      }
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to send push notification:', error);
    }
  }

  /**
   * Get the current user's email from the user information service
   */
  private async getCurrentUserEmail(): Promise<string | null> {
    try {
      // OAuth sessions are stored under 'oauth' namespace with 'sessions' key
      const sessions = await this.storageManager.get<any>('oauth', 'sessions');
      if (sessions?.userSessions) {
        const sessionValues = Object.values(sessions.userSessions) as any[];
        const activeSession = sessionValues.find(s => s?.session?.isActive);
        return activeSession?.user?.email || null;
      }
      return null;
    } catch (error) {
      verboseLog('⚠️ [AgentManagementService] Failed to get current user email:', error);
      return null;
    }
  }

  public async manageUserNotificationPreferences(
    context: ToolExecutionContext | undefined,
    preferences?: Record<string, boolean>
  ) {
    if (!context?.agentId || !context.sessionId || context.employeeTaskDelegation) {
      throw new Error('Notification settings require the authenticated local user context');
    }
    // Remote callers must never inherit a different local account when their token is absent.
    const accessToken = context.publicApiAccessToken ??
      (context.isRemoteSession ? null : await this.getCurrentUserAccessToken());
    if (!accessToken) throw new Error('Sign in to manage user notification preferences');
    const { createDesktopPublicApiClient, createBearerAuthHeaders } = await import('../../utils/public-api-client');
    const client = createDesktopPublicApiClient();
    const response = await client.invoke('/users/me/push/preferences', {
      ...(preferences ? { preferences } : {}),
    }, { headers: createBearerAuthHeaders(accessToken) });
    if (!response.success) throw new Error('Notification preference update failed');
    return response;
  }

  private async getCurrentUserAccessToken(): Promise<string | null> {
    try {
      // OAuth sessions are stored under 'oauth' namespace with 'sessions' key
      const sessions = await this.storageManager.get<any>('oauth', 'sessions');
      if (sessions?.userSessions) {
        const sessionValues = Object.values(sessions.userSessions) as any[];
        const activeSession = sessionValues.find(s => s?.session?.isActive);
        const accessToken = activeSession?.tokens?.accessToken;
        if (accessToken) {
          const expiresAtMs = new Date(activeSession?.tokens?.expiresAt ?? '').getTime();
          const tokenIsUsable = !Number.isFinite(expiresAtMs) || expiresAtMs - Date.now() > 60_000;
          if (tokenIsUsable) {
            return accessToken;
          }
        }

        if (activeSession?.tokens?.refreshToken) {
          const { UserOAuthRouter } = await import('../../routers/user-oauth-router');
          const refreshedAccessToken = await UserOAuthRouter.refreshAccessToken(
            this.storageManager
          );
          if (refreshedAccessToken) {
            return refreshedAccessToken;
          }
        }
      }
      return null;
    } catch (error) {
      verboseLog('⚠️ [AgentManagementService] Failed to get current user access token:', error);
      return null;
    }
  }

  async approvePendingTool(
    agentId: string,
    toolExecutionId: string,
    fallbackToolInfo?: {
      toolName: string;
      arguments: Record<string, any>;
      sessionId: string;
    },
    manualActionId?: string,
    decisionOptions?: {
      decisionActor?: import('./paused-tool-service').ApprovalDecisionActor;
      validate: (entry: import('./paused-tool-service').PendingApprovalEntry) => void;
      beforeDecision: (
        entry: import('./paused-tool-service').PendingApprovalEntry
      ) => Promise<void>;
    },
    decisionGuard?: () => Promise<void>
  ): Promise<CallToolResult> {
    const toolApprovalService = this.getToolApprovalService();
    if (!toolApprovalService) {
      throw new Error('Tool approval service is unavailable');
    }
    await toolApprovalService.ensureStorageLoaded();

    if (decisionGuard) await decisionGuard();
    const pendingApproval = toolApprovalService.getPendingApproval(toolExecutionId);
    if (decisionOptions) {
      if (!pendingApproval) throw new Error('The exact pending approval is unavailable.');
      await decisionOptions.beforeDecision(pendingApproval);
      const current = toolApprovalService.getPendingApproval(toolExecutionId);
      if (!current) throw new Error('The exact pending approval was already resolved.');
      decisionOptions.validate(current);
    }
    // Approval state is authoritative. Validate it before consuming so a stale or misrouted
    // request can neither execute caller-supplied fallback data nor remove another agent's entry.
    if (!pendingApproval || pendingApproval.agentId !== agentId) {
      const failureReason = pendingApproval ? 'agent mismatch' : 'entry not found';
      console.warn('⛔ [AgentManagementService] Refusing approval without authoritative state:', {
        toolExecutionId,
        requestedAgentId: agentId,
        pendingAgentId: pendingApproval?.agentId ?? null,
        failureReason,
        hasFallbackToolInfo: Boolean(fallbackToolInfo),
      });
      throw new Error(`Pending approval ${failureReason} for toolExecutionId ${toolExecutionId}`);
    }
    const isManualPendingAction =
      pendingApproval?.pausedType === 'manual' ||
      (pendingApproval?.toolName === 'p1_system' &&
        pendingApproval.arguments?.action === 'request_clarification');

    // Check if this tool execution is already in progress (prevents double execution from rapid clicks)
    // Manual input tools are expected to remain active while awaiting the user's choice. They
    // still need their pending approval consumed so the waiting resolver can continue.
    if (this.isToolExecutionActive(toolExecutionId) && !isManualPendingAction) {
      if (decisionOptions)
        throw new Error('Pending execution is already running; inspect its current state.');
      verboseLog(
        '⏭️ [AgentManagementService] Tool execution already in progress, skipping duplicate:',
        { toolExecutionId, agentId }
      );
      return {
        content: [{ type: 'text', text: 'Tool execution already in progress' }],
        isError: false,
      };
    }

    // IMPORTANT: Check for an execution-owner poller BEFORE consuming the approval to avoid race.
    // When consumePendingApproval is called, it notifies the resolver in waitForApprovalResolution.
    // The poller then starts unwinding and unregisters itself in its finally block.
    // If we check after consuming, the poller may have already unregistered,
    // causing us to execute the tool here even though executeAgentTool will also execute it.
    const hasExecutionOwnerPollerBeforeConsume =
      toolApprovalService.hasExecutionOwnerPoller(toolExecutionId);
    // Another runtime generation can own the original waiter. Its durable owner
    // is routing metadata: do not steal or replay that execution in this process.
    const ownedByOtherProcess = Number.isSafeInteger(pendingApproval.executionOwnerPid) &&
      pendingApproval.executionOwnerPid! > 0 && pendingApproval.executionOwnerPid !== process.pid;
    if (ownedByOtherProcess) {
      try { process.kill(pendingApproval.executionOwnerPid!, 0); }
      catch { throw new Error('The original execution owner is unavailable; this approval cannot replay its action.'); }
    }
    const originalOwnerHandlesExecution = hasExecutionOwnerPollerBeforeConsume || ownedByOtherProcess;

    const entry = toolApprovalService.consumePendingApproval(toolExecutionId, {
      status: 'approved',
      resolvedAt: new Date().toISOString(),
      ...(decisionOptions?.decisionActor ? { decisionActor: decisionOptions.decisionActor } : {}),
      ...(manualActionId ? { chosenActionId: manualActionId } : {}),
    });

    // The entry was present immediately above and this path is synchronous through consumption.
    // Keep a defensive assertion in case approval storage behavior changes later.
    if (!entry) {
      throw new Error(`Pending approval entry not found for toolExecutionId ${toolExecutionId}`);
    }

    // Persist the approved/executing transition before returning from the approval endpoint.
    // Without this write, a refresh can rehydrate the old PENDING_APPROVAL tool-use record and
    // present the same approval again while its command is already running.
    // A live owner writes its own start/result after receiving the durable
    // decision. A second start here can overwrite that owner's fast completion.
    if (!originalOwnerHandlesExecution) await this.logApprovedToolExecutionStart(agentId, entry);

    const { arguments: toolArgs, sessionId, sessionPath } = entry;
    if (decisionOptions) {
      // A manager decision never resumes a user-held session. Recheck after the durable
      // write, which can yield long enough for a user to stop or pause the task.
      await decisionOptions.beforeDecision(pendingApproval);
      this.throwIfSessionStopped(sessionId, 'Tool execution cancelled due to session stop');
    } else if (sessionId) {
      // A direct user approval is an explicit request to continue this
      // session, even if its original provider turn has already exited or was stopped.
      // Clear both in-memory and persisted terminal gates before executing so the
      // approved result can resume the same native conversation.
      clearUserCancelledFlag(sessionId);
      clearFinalizedFlag(sessionId);
      await clearSessionTerminalState(sessionId, agentId, sessionPath);
      this.reactivateChatTaskAfterApproval(sessionId);
    }
    if (originalOwnerHandlesExecution) {
      return {
        content: [{ type: 'text', text: 'Approval recorded for the original execution owner.' }],
        isError: false,
      };
    }
    const resolvedToolId = entry.presentation.resolvedToolId || entry.toolName;
    const toolsProviderService = this.requireToolsProviderService();

    let agentConfig: AgentConfig | null = null;
    try {
      agentConfig = await this.getAgent(agentId);
    } catch (error) {
      console.warn(
        '⚠️ [AgentManagementService] Failed to load agent config while approving tool execution:',
        {
          agentId,
          toolExecutionId,
          error,
        }
      );
    }

    const toolTimeoutMs = this.resolveToolTimeoutMillis(
      agentConfig ?? null,
      resolvedToolId,
      toolArgs
    );
    const approvedExecutionTimeoutMs =
      toolTimeoutMs ??
      this.resolveDeferredToolRecoveryTimeoutMillis(resolvedToolId, toolArgs, null, 0);
    const toolTimeoutSeconds =
      approvedExecutionTimeoutMs === null
        ? null
        : Math.max(1, Math.round(approvedExecutionTimeoutMs / 1000));
    const timeoutLabel = toolTimeoutSeconds === null ? '∞' : `${toolTimeoutSeconds}s`;
    // Check if we have an SSE response stored for this approval
    const sseResponse = this.sseResponseRegistry.get(toolExecutionId);

    verboseLog(
      '▶️ [AgentManagementService] Paused action approved, executing tool in background:',
      {
        toolExecutionId,
        agentId,
        sessionId,
        toolName: resolvedToolId,
        hasSSEResponse: !!sseResponse,
        sseResponseWritableEnded: sseResponse?.writableEnded,
        timeoutSeconds: toolTimeoutSeconds ?? null,
        hasExecutionOwnerPoller: hasExecutionOwnerPollerBeforeConsume,
        skipExecution: hasExecutionOwnerPollerBeforeConsume,
      }
    );

    // If the original execution owner is actively polling, skip execution here.
    // NOTE: We use hasExecutionOwnerPollerBeforeConsume which was checked BEFORE consumePendingApproval
    // to avoid race conditions where the poller unregisters after being notified
    if (hasExecutionOwnerPollerBeforeConsume) {
      verboseLog(
        '⏭️ [AgentManagementService] Skipping tool execution - active poller will handle it:',
        { toolExecutionId, toolName: resolvedToolId }
      );
      // Return a placeholder result - the actual result will be handled by executeAgentTool
      return {
        content: [{ type: 'text', text: 'Tool execution delegated to polling handler' }],
        isError: false,
      };
    }

    // Execute tool asynchronously in background - don't block the approval response
    void (async () => {
      const toolStartTime = Date.now();
      let timeoutHandle: NodeJS.Timeout | null = null;
      let timeoutPromise: Promise<CallToolResult> | null = null;
      let cancellationController: AbortController | null = null;
      if (approvedExecutionTimeoutMs !== null) {
        timeoutPromise = new Promise<CallToolResult>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            const timeoutError = new ToolExecutionCancelledError(
              `Approved tool execution timed out after ${timeoutLabel}`
            );
            console.error(
              `⏱️  [AgentManagementService] Approved tool timed out: ${resolvedToolId} (${timeoutLabel})`
            );
            cancellationController?.abort(timeoutError);
            reject(timeoutError);
          }, approvedExecutionTimeoutMs);
        });
      }

      this.throwIfSessionStopped(sessionId, 'Tool execution cancelled due to session stop');

      cancellationController = this.registerActiveToolExecution(
        sessionId,
        toolExecutionId,
        resolvedToolId,
        toolArgs
      );
      const abortSignal = cancellationController?.signal;
      let abortListener: (() => void) | null = null;
      const cancellationPromise =
        abortSignal !== undefined
          ? new Promise<CallToolResult>((_, reject) => {
              abortListener = () => {
                abortSignal.removeEventListener('abort', abortListener!);
                const abortReason =
                  abortSignal.reason instanceof Error
                    ? abortSignal.reason
                    : new ToolExecutionCancelledError('Tool execution cancelled');
                reject(abortReason);
              };
              abortSignal.addEventListener('abort', abortListener);
            })
          : null;

      let tool: ProviderTool | null | undefined;
      let approvedToolDisplayName =
        normalizeOptionalString(entry.presentation.displayName) ?? resolvedToolId;
      let approvedToolAppIcon = normalizeOptionalString(entry.presentation.appIcon);
      let approvedToolAppId = normalizeOptionalString(entry.appId);
      const approvedToolPresentation = isRecord(entry.previewPayload)
        ? entry.previewPayload
        : isRecord(entry.preview)
          ? entry.preview
          : null;
      let approvedToolMetadata: Record<string, unknown> = {
        resolvedToolId,
        ...(approvedToolAppIcon ? { appIcon: approvedToolAppIcon } : {}),
        ...(approvedToolAppId ? { appId: approvedToolAppId } : {}),
        ...(approvedToolPresentation ? { previewPayload: approvedToolPresentation } : {}),
      };
      try {
        this.throwIfSessionStopped(sessionId, 'Tool execution cancelled due to session stop');

        // Fetch tool metadata for display name
        tool = await toolsProviderService.findTool(resolvedToolId);
        approvedToolDisplayName =
          normalizeOptionalString(entry.presentation.displayName) ??
          normalizeOptionalString(tool?.displayName) ??
          resolvedToolId;
        approvedToolAppIcon =
          normalizeOptionalString(entry.presentation.appIcon) ??
          normalizeOptionalString(tool?.appIcon);
        approvedToolAppId = normalizeOptionalString(entry.appId);
        approvedToolMetadata = {
          resolvedToolId,
          ...(approvedToolAppIcon ? { appIcon: approvedToolAppIcon } : {}),
          ...(approvedToolAppId ? { appId: approvedToolAppId } : {}),
          ...(typeof entry.riskScore === 'number' ? { riskScore: entry.riskScore } : {}),
          ...(approvedToolPresentation ? { previewPayload: approvedToolPresentation } : {}),
        };
        if (sessionId) {
          emitEventToSession(sessionId, {
            type: 'tool_start',
            data: {
              id: toolExecutionId,
              toolName: resolvedToolId,
              displayName: approvedToolDisplayName,
              arguments: toolArgs,
              timestamp: new Date().toISOString(),
              metadata: {
                provider: 'mcp',
                agentId,
                sessionId,
                source: 'automation',
                isExecuting: true,
                resolvedToolId,
                ...(approvedToolAppIcon ? { appIcon: approvedToolAppIcon } : {}),
                ...(approvedToolAppId ? { appId: approvedToolAppId } : {}),
                ...(typeof entry.riskScore === 'number' ? { riskScore: entry.riskScore } : {}),
                ...(approvedToolPresentation ? { previewPayload: approvedToolPresentation } : {}),
                requiresApprovalConfigured: true,
                requiresApproval: true,
                approvalStatus: 'approved',
              },
            },
          });
        }
        // Strip internal flags from args before passing to the tool
        const cleanedToolArgs = { ...toolArgs };
        delete cleanedToolArgs.__userInitiated;
        delete cleanedToolArgs.__customToolInvokeReadOnly;
        delete cleanedToolArgs.x_aglit_ai_tool_approval_image;
        const approvedExecutionToolContext: AgentToolContext = { isReadOnly: true };
        if (
          this.isExecuteToolsWrapperAction({
            toolName: resolvedToolId,
            resolvedToolId,
            args: cleanedToolArgs,
          })
        ) {
          (approvedExecutionToolContext as Record<string, unknown>).executeToolsWrapperApproved =
            true;
        }
        const executionPromise = toolsProviderService.executeTool(resolvedToolId, cleanedToolArgs, {
          id: toolExecutionId,
          approvedExecution: true,
          agentId,
          sessionId,
          taskId: sessionPath ? readSessionConfig(sessionPath)?.taskId : undefined,
          isRemoteSession: entry.isRemoteSession === true,
          timeoutMs: toolTimeoutMs ?? undefined,
          toolContext: approvedExecutionToolContext,
          abortSignal,
          displayName: approvedToolDisplayName,
          toolId: resolvedToolId,
        });
        const racePromises: Array<Promise<CallToolResult>> = [executionPromise];
        if (timeoutPromise) {
          racePromises.push(timeoutPromise);
        }
        if (cancellationPromise) {
          racePromises.push(cancellationPromise);
        }

        const result =
          racePromises.length > 1 ? await Promise.race(racePromises) : await executionPromise;

        if (sessionPath) {
          await this.logToolExecution(agentId, resolvedToolId, toolArgs, result, sessionPath, {
            toolExecutionId,
            approvalStatus: 'approved',
            message: entry.message,
            displayName: approvedToolDisplayName,
            metadata: approvedToolMetadata,
          });
        }

        verboseLog('✅ [AgentManagementService] Tool execution completed:', {
          toolExecutionId,
          toolName: resolvedToolId,
          durationMs: Date.now() - toolStartTime,
          timeoutSeconds: toolTimeoutSeconds ?? null,
        });

        const completionEvent = {
          type: 'tool_complete',
          data: {
            id: toolExecutionId,
            toolName: resolvedToolId,
            displayName: approvedToolDisplayName,
            arguments: toolArgs,
            result,
            isError: result?.isError === true,
            timestamp: new Date().toISOString(),
            metadata: {
              provider: 'mcp',
              agentId,
              sessionId: sessionId ?? null,
              source: 'automation',
              isExecuting: false,
              resolvedToolId,
              ...(approvedToolAppIcon ? { appIcon: approvedToolAppIcon } : {}),
              ...(approvedToolAppId ? { appId: approvedToolAppId } : {}),
              ...(typeof entry.riskScore === 'number' ? { riskScore: entry.riskScore } : {}),
              ...(approvedToolPresentation ? { previewPayload: approvedToolPresentation } : {}),
              requiresApprovalConfigured: true,
              requiresApproval: true,
              approvalStatus: 'approved',
            },
          },
        };

        const providerActive = sessionId ? this.isSessionProviderActive(sessionId) : false;
        const shouldResumeSession = this.shouldResumeAfterApprovedBackgroundExecution({
          sessionPath,
          providerActive,
          sseResponse,
        });

        // Send completion event through SSE response if available
        if (sseResponse && !sseResponse.writableEnded) {
          try {
            verboseLog('📤 [AgentManagementService] Sending tool_complete via SSE:', {
              toolExecutionId,
              event: completionEvent,
            });
            sseResponse.write(`data: ${JSON.stringify(completionEvent)}\n\n`);
            sseResponse.end();
            verboseLog('✅ [AgentManagementService] Sent result via SSE response');
          } catch (err) {
            console.warn('⚠️ [AgentManagementService] Failed to write to SSE response:', err);
          } finally {
            // Clean up the stored response
            this.sseResponseRegistry.delete(toolExecutionId);
          }

          if (shouldResumeSession && sessionId && sessionPath) {
            verboseLog(
              '🔄 [AgentManagementService] Approved tool result sent via stale SSE; resuming session:',
              {
                sessionId,
                toolExecutionId,
                providerActive,
                hasLiveSseResponse: Boolean(sseResponse && !sseResponse.writableEnded),
              }
            );
            const resumeSessionPath =
              sessionPath ||
              container
                .resolve<FileStorageManager>('StorageManager')
                .getFullFilePath(['sessions', sessionId], {
                  ensureParent: false,
                });
            void this.triggerSessionResume({
              agentId,
              sessionId,
              sessionPath: resumeSessionPath,
              toolName: resolvedToolId,
              toolResult: result,
            });
          }
        } else {
          console.warn(
            '⚠️ [AgentManagementService] No SSE response available, falling back to emitEventToSession:',
            {
              toolExecutionId,
              hasSSEResponse: !!sseResponse,
              sseResponseWritableEnded: sseResponse?.writableEnded,
              hasSessionId: !!sessionId,
            }
          );
          if (sessionId) {
            emitEventToSession(sessionId, completionEvent);

            // UI/session subscribers are not the same as the transport the model is blocked on.
            // If the original SSE response is gone, or the provider is already inactive, resume
            // the session so the approved tool result can get back into the model loop.
            if (shouldResumeSession && sessionPath) {
              verboseLog(
                '🔄 [AgentManagementService] Approved background tool requires session resume:',
                {
                  sessionId,
                  toolExecutionId,
                  providerActive,
                  hasLiveSseResponse: Boolean(sseResponse && !sseResponse.writableEnded),
                }
              );
              const resumeSessionPath =
                sessionPath ||
                container
                  .resolve<FileStorageManager>('StorageManager')
                  .getFullFilePath(['sessions', sessionId], {
                    ensureParent: false,
                  });
              void this.triggerSessionResume({
                agentId,
                sessionId,
                sessionPath: resumeSessionPath,
                toolName: resolvedToolId,
                toolResult: result,
              });
            }
          }
        }
      } catch (error) {
        console.error('❌ [AgentManagementService] Tool execution failed:', error);
        const errorMessage = error instanceof Error ? error.message : 'Tool execution failed';

        if (sessionPath) {
          const failureResult = {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text: `Error: ${errorMessage}`,
              },
            ],
          };

          await this.logToolExecution(
            agentId,
            resolvedToolId,
            toolArgs,
            failureResult,
            sessionPath,
            {
              toolExecutionId,
              approvalStatus: 'approved',
              message: entry.message ?? `Error: ${errorMessage}`,
              displayName: approvedToolDisplayName,
              metadata: approvedToolMetadata,
            }
          );
        }

        const errorResult = {
          content: [{ type: 'text' as const, text: `Error: ${errorMessage}` }],
          isError: true,
        };
        const providerActive = sessionId ? this.isSessionProviderActive(sessionId) : false;
        const shouldResumeSession = this.shouldResumeAfterApprovedBackgroundExecution({
          sessionPath,
          providerActive,
          sseResponse,
        });
        const errorEvent = {
          type: 'tool_error',
          data: {
            id: toolExecutionId,
            toolName: resolvedToolId,
            displayName: approvedToolDisplayName,
            arguments: toolArgs,
            result: errorResult,
            isError: true,
            error: errorMessage,
            timestamp: new Date().toISOString(),
            metadata: {
              provider: 'mcp',
              agentId,
              sessionId: sessionId ?? null,
              source: 'automation',
              isExecuting: false,
              resolvedToolId,
              ...(approvedToolAppIcon ? { appIcon: approvedToolAppIcon } : {}),
              ...(approvedToolAppId ? { appId: approvedToolAppId } : {}),
              ...(typeof entry.riskScore === 'number' ? { riskScore: entry.riskScore } : {}),
              requiresApprovalConfigured: true,
              requiresApproval: true,
              approvalStatus: 'approved',
            },
          },
        };

        // Send error through SSE response if available
        if (sseResponse && !sseResponse.writableEnded) {
          try {
            sseResponse.write(`data: ${JSON.stringify(errorEvent)}\n\n`);
            sseResponse.end();
            verboseLog('✅ [AgentManagementService] Sent error via SSE response');
          } catch (err) {
            console.warn('⚠️ [AgentManagementService] Failed to write error to SSE response:', err);
          } finally {
            // Clean up the stored response
            this.sseResponseRegistry.delete(toolExecutionId);
          }

          if (shouldResumeSession && sessionId && sessionPath) {
            verboseLog(
              '🔄 [AgentManagementService] Approved tool error sent via stale SSE; resuming session:',
              {
                sessionId,
                toolExecutionId,
                errorMessage,
                providerActive,
                hasLiveSseResponse: Boolean(sseResponse && !sseResponse.writableEnded),
              }
            );
            const resumeSessionPath =
              sessionPath ||
              container
                .resolve<FileStorageManager>('StorageManager')
                .getFullFilePath(['sessions', sessionId], {
                  ensureParent: false,
                });
            void this.triggerSessionResume({
              agentId,
              sessionId,
              sessionPath: resumeSessionPath,
              toolName: resolvedToolId,
              toolResult: errorResult as CallToolResult,
            });
          }
        } else if (sessionId) {
          emitEventToSession(sessionId, errorEvent);

          if (shouldResumeSession && sessionPath) {
            verboseLog(
              '🔄 [AgentManagementService] Approved background tool error requires session resume:',
              {
                sessionId,
                toolExecutionId,
                errorMessage,
                providerActive,
                hasLiveSseResponse: Boolean(sseResponse && !sseResponse.writableEnded),
              }
            );
            const resumeSessionPath =
              sessionPath ||
              container
                .resolve<FileStorageManager>('StorageManager')
                .getFullFilePath(['sessions', sessionId], {
                  ensureParent: false,
                });
            void this.triggerSessionResume({
              agentId,
              sessionId,
              sessionPath: resumeSessionPath,
              toolName: resolvedToolId,
              toolResult: errorResult as CallToolResult,
            });
          }
        }
      } finally {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
        if (abortListener && abortSignal) {
          abortSignal.removeEventListener('abort', abortListener);
        }
        if (sessionId) {
          this.unregisterActiveToolExecution(sessionId, toolExecutionId);
        }
      }
    })();

    // Return immediately with a placeholder result
    return {
      content: [{ type: 'text' as const, text: 'Tool execution started in background...' }],
    };
  }

  private reactivateChatTaskAfterApproval(sessionId: string): void {
    try {
      void container
        .resolve(TaskService)
        .applyChatSessionTaskLifecycleEvent(
          sessionId,
          'user_message',
          'Tool approval resolved; task execution is continuing.'
        )
        .catch(error => {
          console.warn('[AgentManagementService] Failed to reactivate approved task:', error);
        });
    } catch (error) {
      // Some lightweight execution/test containers do not register task storage. Approval and
      // provider resumption must remain available even when no linked Tasks surface exists.
      console.warn(
        '[AgentManagementService] Task lifecycle service unavailable after approval:',
        error
      );
    }
  }

  /**
   * Handle tool rejection when the pending approval entry is not found (e.g., after app restart).
   * This logs the rejection to the conversation and triggers a session resume with the rejection message.
   */
  private async rejectToolWithFallback(
    agentId: string,
    toolExecutionId: string,
    toolName: string,
    toolArgs: Record<string, any>,
    sessionId: string,
    reason?: string,
    hideReasonFromConversation?: boolean
  ): Promise<void> {
    const storageManager = container.resolve<FileStorageManager>('StorageManager');
    const sessionPath = storageManager.getFullFilePath(['sessions', sessionId], {
      ensureParent: false,
    });

    const rejectedAt = new Date().toISOString();

    // Log the rejection to the conversation
    if (sessionPath) {
      await this.logToolRejection(
        agentId,
        toolName,
        toolArgs,
        {
          toolExecutionId,
          rejectedAt,
          requestedAt: rejectedAt, // We don't know the original request time
          reason,
          displayName: undefined,
          resolvedToolId: toolName,
        },
        sessionPath
      );
    }

    console.log(`✅ [AgentManagementService] Fallback tool rejection logged:`, {
      toolExecutionId,
      toolName,
      sessionId,
      sessionPath,
      reason,
    });

    const rejectionReason = reason?.trim();

    // Trigger session resume with the rejection message
    if (sessionPath) {
      const resumeMessage = buildApprovalRejectionFollowUpMessage(rejectionReason);

      console.log(`🔄 [AgentManagementService] Triggering session resume after tool rejection:`, {
        agentId,
        sessionId,
        toolName,
        resumeMessageLength: resumeMessage.length,
      });

      try {
        await this.sendSessionResumeRequest({
          agentId,
          sessionId,
          sessionPath,
          resumeMessage,
        });
        console.log(`✅ [AgentManagementService] Session resume request sent successfully`);
      } catch (error) {
        console.error(`❌ [AgentManagementService] Failed to send session resume request:`, error);
      }
    } else {
      // Without a resumable provider session, the pending-message queue is the only delivery path.
      // Do not also queue when resuming: the resume prompt already contains the rejection reason.
      this.queueRejectionReasonForSession(
        sessionId,
        rejectionReason,
        hideReasonFromConversation,
        'fallback'
      );
      console.warn(
        `⚠️ [AgentManagementService] Cannot trigger session resume - sessionPath is empty`,
        { agentId, sessionId, toolName }
      );
    }
  }

  async rejectPendingTool(
    agentId: string,
    toolExecutionId: string,
    reason?: string,
    options?: {
      hideReasonFromConversation?: boolean;
      decisionGuard?: () => Promise<void>;
      decisionActor?: import('./paused-tool-service').ApprovalDecisionActor;
      validate?: (entry: import('./paused-tool-service').PendingApprovalEntry) => void;
      beforeDecision?: (
        entry: import('./paused-tool-service').PendingApprovalEntry
      ) => Promise<void>;
      fallbackToolInfo?: {
        toolName: string;
        arguments: Record<string, any>;
        sessionId: string;
      };
    }
  ): Promise<void> {
    const toolApprovalService = this.getToolApprovalService();
    if (!toolApprovalService) {
      throw new Error('Tool approval service is unavailable');
    }
    await toolApprovalService.ensureStorageLoaded();

    const hideReasonFromConversation = options?.hideReasonFromConversation === true;
    if (options?.decisionActor) {
      const pending = toolApprovalService.getPendingApproval(toolExecutionId);
      if (!pending || pending.agentId !== agentId || !options.validate || !options.beforeDecision)
        throw new Error('The exact pending approval is unavailable.');
      await options.beforeDecision(pending);
      const current = toolApprovalService.getPendingApproval(toolExecutionId);
      if (!current) throw new Error('The exact pending approval was already resolved.');
      options.validate(current);
    }
    const fallbackToolInfo = options?.fallbackToolInfo;
    const rejectedAt = new Date().toISOString();
    const rejectionReason = reason?.trim();
    if (options?.decisionGuard) await options.decisionGuard();
    const authoritativeEntry = toolApprovalService.getPendingApproval(toolExecutionId);
    if (authoritativeEntry && authoritativeEntry.agentId !== agentId) {
      throw new Error('Pending approval agent mismatch');
    }
    const entry = toolApprovalService.consumePendingApproval(toolExecutionId, {
      status: 'rejected',
      resolvedAt: rejectedAt,
      message: reason,
      ...(options?.decisionActor ? { decisionActor: options.decisionActor } : {}),
    });

    // If entry not found but we have fallback info from UI, use that instead
    if (!entry || entry.agentId !== agentId) {
      if (fallbackToolInfo && fallbackToolInfo.toolName && fallbackToolInfo.sessionId) {
        console.log(
          `🔄 [AgentManagementService] Pending approval not found for rejection, using fallback tool info:`,
          {
            toolExecutionId,
            agentId,
            toolName: fallbackToolInfo.toolName,
            sessionId: fallbackToolInfo.sessionId,
          }
        );
        // Handle rejection with fallback info
        return this.rejectToolWithFallback(
          agentId,
          toolExecutionId,
          fallbackToolInfo.toolName,
          fallbackToolInfo.arguments,
          fallbackToolInfo.sessionId,
          reason,
          hideReasonFromConversation
        );
      }
      throw new Error(`Pending approval not found for toolExecutionId ${toolExecutionId}`);
    }

    void this.maybeResumeDeferredAutoContinue(entry.sessionId);

    const { arguments: toolArgs, sessionId, sessionPath, requestedAt } = entry;
    const resolvedToolId = entry.presentation.resolvedToolId || entry.toolName;

    // Check if we have an SSE response stored for this approval
    const sseResponse = this.sseResponseRegistry.get(toolExecutionId);

    if (sessionPath) {
      await this.logToolRejection(
        agentId,
        resolvedToolId,
        toolArgs,
        {
          toolExecutionId,
          rejectedAt,
          requestedAt,
          reason,
          displayName: entry.presentation.displayName,
          resolvedToolId,
        },
        sessionPath
      );
    }

    const rejectionResult = buildApprovalRejectionFollowUpResult(rejectionReason);
    const rejectionEvent = {
      type: 'tool_error',
      data: {
        id: toolExecutionId,
        toolName: resolvedToolId,
        displayName: entry.presentation.displayName || resolvedToolId,
        arguments: toolArgs,
        result: rejectionResult,
        isError: true,
        error: rejectionReason,
        timestamp: new Date().toISOString(),
        metadata: {
          provider: 'mcp',
          agentId,
          sessionId: sessionId ?? null,
          source: 'automation',
          isExecuting: false,
          resolvedToolId,
          ...(isRecord(entry.previewPayload)
            ? { previewPayload: entry.previewPayload }
            : isRecord(entry.preview)
              ? { previewPayload: entry.preview }
              : {}),
          requiresApprovalConfigured: true,
          requiresApproval: true,
          approvalStatus: 'rejected',
        },
      },
    };

    verboseLog('🛑 [AgentManagementService] Paused action rejected:', {
      toolExecutionId,
      agentId,
      sessionId,
      toolName: resolvedToolId,
      reason: reason || 'User rejected the request.',
      hasSSEResponse: !!sseResponse,
    });

    // Send rejection through SSE response if available
    if (sseResponse && !sseResponse.writableEnded) {
      try {
        sseResponse.write(`data: ${JSON.stringify(rejectionEvent)}\n\n`);
        sseResponse.end();
        verboseLog('✅ [AgentManagementService] Sent rejection via SSE response');
      } catch (err) {
        console.warn('⚠️ [AgentManagementService] Failed to write rejection to SSE response:', err);
      } finally {
        // Clean up the stored response
        this.sseResponseRegistry.delete(toolExecutionId);
      }
    } else if (sessionId) {
      const providerActive = this.isSessionProviderActive(sessionId);
      emitEventToSession(sessionId, rejectionEvent);

      // UI/session subscribers are not the same as an active model/provider loop.
      // This happens when the app was restarted and the provider process died.
      if (sessionPath && !providerActive) {
        verboseLog(
          '🔄 [AgentManagementService] Provider not active after rejection, triggering session resume:',
          {
            sessionId,
            toolExecutionId,
          }
        );
        const resumeMessage = buildApprovalRejectionFollowUpMessage(rejectionReason);

        void this.sendSessionResumeRequest({
          agentId,
          sessionId,
          sessionPath,
          resumeMessage,
        });
      } else {
        // The active provider has no writable SSE response, so inject the reason into its next
        // tool result. Keep this mutually exclusive with both SSE delivery and provider resume.
        this.queueRejectionReasonForSession(
          sessionId,
          rejectionReason,
          hideReasonFromConversation,
          'primary'
        );
      }
    }
  }

  public async rejectPendingApprovalsForSession(
    sessionId: string,
    reason: string = 'Session ended before the tool could run.'
  ): Promise<void> {
    if (!sessionId) {
      return;
    }
    const toolApprovalService = this.getToolApprovalService();
    if (!toolApprovalService) {
      console.warn(
        '⚠️ [AgentManagementService] Tool approval service unavailable; cannot reject pending approvals.',
        { sessionId }
      );
      return;
    }
    const pendingApprovals = toolApprovalService.listPendingApprovalsForSession(sessionId);
    if (pendingApprovals.length === 0) {
      return;
    }

    for (const entry of pendingApprovals) {
      try {
        await this.rejectPendingTool(entry.agentId, entry.id, reason, {
          hideReasonFromConversation: true,
        });
      } catch (error) {
        console.warn(
          '⚠️ [AgentManagementService] Failed to reject pending approval for stopped session:',
          {
            sessionId,
            id: entry.id,
            error,
          }
        );
      }
    }
  }

  public async resolvePendingApprovalFromUserMessage(options: {
    sessionId: string;
    message: string;
    language?: string;
    unknownIntentBehavior?: 'reject' | 'ignore';
    explicitIntentOnly?: boolean;
    skipBiometricApproval?: boolean;
  }): Promise<{
    handled: boolean;
    success: boolean;
    action?: 'approve' | 'reject' | 'reply';
    toolExecutionId?: string;
    reason?: string;
    intentSource?: ApprovalIntentClassification['source'];
    error?: string;
    result?: CallToolResult;
  }> {
    const sessionId = options.sessionId?.trim();
    if (!sessionId) {
      return { handled: false, success: false, error: 'Missing sessionId' };
    }

    const toolApprovalService = this.getToolApprovalService();
    if (!toolApprovalService) {
      console.warn(
        '⚠️ [AgentManagementService] Tool approval service unavailable; skipping text approval resolution.',
        { sessionId }
      );
      return { handled: false, success: false };
    }

    let pendingApprovals = toolApprovalService.listPendingApprovalsForSession(sessionId);
    if (pendingApprovals.length === 0) {
      pendingApprovals = await toolApprovalService.rehydratePendingApprovalsForSession(sessionId);
    }
    if (pendingApprovals.length === 0) {
      return { handled: false, success: false };
    }

    const message = (options.message || '').trim();
    const unknownIntentBehavior = options.unknownIntentBehavior ?? 'reject';
    const latest = pendingApprovals[pendingApprovals.length - 1];
    const fallbackToolName = latest.presentation.resolvedToolId || latest.toolName;
    const fallbackSessionId = latest.sessionId || sessionId;
    const fallbackToolInfo = {
      toolName: fallbackToolName,
      arguments: latest.arguments,
      sessionId: fallbackSessionId,
    };

    const waitingSystemAction =
      latest.pausedType === 'manual' &&
      latest.toolName === 'p1_system' &&
      (latest.arguments?.action === 'request_clarification' ||
        latest.arguments?.action === 'respond_to_user');
    if (waitingSystemAction && message) {
      const hasExecutionOwner = toolApprovalService.hasExecutionOwnerPoller(latest.id);
      const resolvedEntry = toolApprovalService.consumePendingApproval(latest.id, {
        status: 'approved',
        resolvedAt: new Date().toISOString(),
        message,
        chosenActionId: 'reply',
      });
      if (!resolvedEntry) {
        return {
          handled: false,
          success: false,
          action: 'reply',
          toolExecutionId: latest.id,
          error: 'Waiting interaction disappeared before the reply was delivered.',
        };
      }
      await this.logApprovedToolExecutionStart(latest.agentId, resolvedEntry);
      this.reactivateChatTaskAfterApproval(fallbackSessionId);
      return {
        // A live execution owner receives the reply directly as its unresolved tool result.
        // After a process restart there is no waiter, so allow the normal provider route below
        // to resume the same native session with this user message instead.
        handled: hasExecutionOwner,
        success: true,
        action: 'reply',
        toolExecutionId: latest.id,
        reason: message,
        result: {
          content: [{ type: 'text', text: 'User reply delivered to waiting interaction.' }],
          isError: false,
          _meta: { x_aglit_user_msg: message },
        },
      };
    }

    const normalizedDirectIntent = message
      .toLowerCase()
      .replace(/[.!?\s]+$/g, '')
      .trim();
    if (normalizedDirectIntent === 'approve' || normalizedDirectIntent === 'approved') {
      if (options.skipBiometricApproval !== true) {
        const biometricSettingsService =
          this.systemSettingsService ??
          (() => {
            try {
              return container.resolve('SystemSettingsService') as SystemSettingsServiceLike;
            } catch {
              return undefined;
            }
          })();
        const approvalLabel =
          (typeof latest.presentation.displayName === 'string' &&
          latest.presentation.displayName.trim().length > 0
            ? latest.presentation.displayName.trim()
            : fallbackToolName) || 'tool execution';
        const approvalSessionKey = fallbackSessionId || `${latest.agentId}:${latest.id}`;
        const authResult = await requireBiometricToolApproval({
          cacheKey: approvalSessionKey,
          reason: `Approve ${approvalLabel}`,
          systemSettingsService: biometricSettingsService,
          cacheTtlMs: 0,
        });
        if (!authResult.success) {
          return {
            handled: true,
            success: false,
            action: 'approve',
            toolExecutionId: latest.id,
            intentSource: 'regex',
            error: authResult.error ?? 'Touch ID is required to approve tools.',
          };
        }
      }

      try {
        const result = await this.approvePendingTool(latest.agentId, latest.id, fallbackToolInfo);
        return {
          handled: true,
          success: !result.isError,
          action: 'approve',
          toolExecutionId: latest.id,
          intentSource: 'regex',
          result,
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          handled: true,
          success: false,
          action: 'approve',
          toolExecutionId: latest.id,
          intentSource: 'regex',
          error: errorMessage,
        };
      }
    }

    if (normalizedDirectIntent === 'reject' || normalizedDirectIntent === 'rejected') {
      const reason = message || 'Rejected by user message';
      try {
        await this.rejectPendingTool(latest.agentId, latest.id, reason, {
          fallbackToolInfo,
        });
        return {
          handled: true,
          success: true,
          action: 'reject',
          toolExecutionId: latest.id,
          reason,
          intentSource: 'regex',
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          handled: true,
          success: false,
          action: 'reject',
          toolExecutionId: latest.id,
          reason,
          intentSource: 'regex',
          error: errorMessage,
        };
      }
    }

    // A normal text follow-up may arrive while a stale approval record still exists. Button and
    // command approval flows use the explicit words handled above; do not let the classifier turn
    // ordinary task instructions into an implicit rejection. Voice keeps classifier-backed intent.
    if (options.explicitIntentOnly === true) {
      return { handled: false, success: false };
    }

    const intentClassification = await this.approvalIntentClassifier.classify({
      sessionId,
      message,
      language: options.language,
      pendingToolName: fallbackToolName,
      pendingToolArgs: latest.arguments as Record<string, unknown>,
    });
    if (intentClassification.action === 'unknown') {
      // Voice approval flow contract: explicit approve -> approve, otherwise reject.
      // Text chat can opt into "ignore" so ambiguous follow-ups do not auto-reject
      // pending approvals and instead remain blocked for explicit user action.
      if (unknownIntentBehavior === 'ignore') {
        return { handled: false, success: false };
      }

      const fallbackReason = message || intentClassification.reason || 'Rejected by user message';
      try {
        await this.rejectPendingTool(latest.agentId, latest.id, fallbackReason, {
          fallbackToolInfo,
        });
        if (DEBUG_REJECTION_REASON) {
          console.log('🔎 [RejectionReason] Rejected pending tool from unknown intent fallback', {
            sessionId,
            toolExecutionId: latest.id,
            reasonPreview: fallbackReason.slice(0, 120),
          });
        }
        return {
          handled: true,
          success: true,
          action: 'reject',
          toolExecutionId: latest.id,
          reason: fallbackReason,
          intentSource: intentClassification.source,
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          handled: true,
          success: false,
          action: 'reject',
          toolExecutionId: latest.id,
          reason: fallbackReason,
          intentSource: intentClassification.source,
          error: errorMessage,
        };
      }
    }
    const shouldApprove = intentClassification.action === 'approve';
    if (DEBUG_REJECTION_REASON) {
      console.log('🔎 [RejectionReason] resolvePendingApprovalFromUserMessage', {
        sessionId,
        toolExecutionId: latest.id,
        intentSource: intentClassification.source,
        intentConfidence: intentClassification.confidence,
        classifiedAction: intentClassification.action,
        shouldApprove,
        messagePreview: message.slice(0, 120),
      });
    }

    if (shouldApprove) {
      if (options.skipBiometricApproval !== true) {
        const biometricSettingsService =
          this.systemSettingsService ??
          (() => {
            try {
              return container.resolve('SystemSettingsService') as SystemSettingsServiceLike;
            } catch {
              return undefined;
            }
          })();
        const approvalLabel =
          (typeof latest.presentation.displayName === 'string' &&
          latest.presentation.displayName.trim().length > 0
            ? latest.presentation.displayName.trim()
            : fallbackToolName) || 'tool execution';
        const approvalSessionKey = fallbackSessionId || `${latest.agentId}:${latest.id}`;
        const authResult = await requireBiometricToolApproval({
          cacheKey: approvalSessionKey,
          reason: `Approve ${approvalLabel}`,
          systemSettingsService: biometricSettingsService,
          cacheTtlMs: 0,
        });
        if (!authResult.success) {
          return {
            handled: true,
            success: false,
            action: 'approve',
            toolExecutionId: latest.id,
            intentSource: intentClassification.source,
            error: authResult.error ?? 'Touch ID is required to approve tools.',
          };
        }
      }

      try {
        const result = await this.approvePendingTool(latest.agentId, latest.id, fallbackToolInfo);
        return {
          handled: true,
          success: !result.isError,
          action: 'approve',
          toolExecutionId: latest.id,
          intentSource: intentClassification.source,
          result,
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          handled: true,
          success: false,
          action: 'approve',
          toolExecutionId: latest.id,
          intentSource: intentClassification.source,
          error: errorMessage,
        };
      }
    }

    const reason = intentClassification.reason || message || 'Rejected by user message';
    try {
      await this.rejectPendingTool(latest.agentId, latest.id, reason, {
        fallbackToolInfo,
      });
      if (DEBUG_REJECTION_REASON) {
        console.log('🔎 [RejectionReason] Rejected pending tool from user message', {
          sessionId,
          toolExecutionId: latest.id,
          reasonPreview: reason.slice(0, 120),
        });
      }
      return {
        handled: true,
        success: true,
        action: 'reject',
        toolExecutionId: latest.id,
        reason,
        intentSource: intentClassification.source,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        handled: true,
        success: false,
        action: 'reject',
        toolExecutionId: latest.id,
        reason,
        intentSource: intentClassification.source,
        error: errorMessage,
      };
    }
  }

  private async logToolRejection(
    agentId: string,
    toolName: string,
    args: any,
    rejection: {
      toolExecutionId: string;
      rejectedAt: string;
      requestedAt: string;
      reason?: string;
      displayName?: string;
      resolvedToolId?: string | null;
    },
    sessionPath: string
  ): Promise<void> {
    try {
      if (!sessionPath) return;

      const rejectionReason = rejection.reason?.trim();
      if (rejectionReason) {
        const userMessage = {
          role: 'user',
          content: rejectionReason,
          timestamp: rejection.rejectedAt,
          metadata: {
            source: 'tool_rejection_reason',
            toolExecutionId: rejection.toolExecutionId,
            toolName,
              },
          };
        appendSessionTimelineEntry(sessionPath, userMessage);
      }

      // Skip tool-use file logging for hidden sessions to save disk space
      if (sessionPath.endsWith('/hidden') || sessionPath.includes('/hidden/')) {
        return;
      }

      const toolUseDir = path.join(sessionPath, 'tool-use');
      // Use async mkdir - creates if needed, no-op if exists
      await fs.promises.mkdir(toolUseDir, { recursive: true });

      const timestamp = rejection.rejectedAt.replace(/:/g, '-').replace(/\./g, '-');
      const toolFileName = `${timestamp}_${rejection.toolExecutionId}.json`;
      const toolFilePath = path.join(toolUseDir, toolFileName);

      const toolFileData = {
        request: {
          toolName,
          arguments: args,
        },
        response: {
          status: 'rejected',
          approvalRequired: true,
          reason: rejection.reason || 'User rejected the request.',
        },
        isError: true,
        metadata: {
          agentId,
          rejectedAt: rejection.rejectedAt,
          requestedAt: rejection.requestedAt,
          },
      };

      await writeSessionConfigFile(toolFilePath, toolFileData as Record<string, unknown>);
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to log tool rejection:', error);
    }
  }

  private queueRejectionReasonForSession(
    sessionId: string | undefined,
    reason: string | undefined,
    hideReasonFromConversation: boolean | undefined,
    path: 'primary' | 'fallback'
  ): void {
    if (!sessionId || !reason || hideReasonFromConversation) {
      return;
    }
    try {
      const pendingUserMessageService = container.resolve(PendingUserMessageService);
      pendingUserMessageService.queue(sessionId, reason, {
        displayMessage: reason,
        source: 'tool_rejection_reason',
      });
      if (DEBUG_REJECTION_REASON) {
        console.log('🔎 [RejectionReason] Queued from AgentManagementService', {
          sessionId,
          path,
          reasonPreview: reason.slice(0, 120),
        });
      }
    } catch (error) {
      console.warn(`⚠️ [AgentManagementService] Failed to queue ${path} rejection reason:`, error);
    }
  }

  /**
   * Check if there's an active provider process for a given session.
   */
  private isSessionProviderActive(sessionId: string | undefined): boolean {
    if (!sessionId) {
      return false;
    }
    const activeInvocations = getActiveProviderInvocations();
    return activeInvocations.some(inv => inv.sessionId === sessionId);
  }

  /**
   * Trigger a session resume by making an HTTP request to the provider invocation endpoint.
   * This is used when a tool approval is resolved but the provider process is no longer active.
   */
  private async triggerSessionResume(options: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    toolName: string;
    toolResult: CallToolResult;
  }): Promise<void> {
    const { agentId, sessionId, sessionPath, toolName, toolResult } = options;

    if (
      wasSessionFinalized(sessionId) ||
      wasSessionClarificationRequested(sessionId) ||
      isSessionPersistentlyTerminal(sessionId, agentId, sessionPath)
    ) {
      verboseLog('🔄 [AgentManagementService] Skipping resume for already-finalized session', {
        agentId,
        sessionId,
        toolName,
      });
      return;
    }

    if (this.isSessionProviderActive(sessionId)) {
      verboseLog('🔄 [AgentManagementService] Provider still active, skipping resume request', {
        agentId,
        sessionId,
        toolName,
      });
      return;
    }

    verboseLog('🔄 [AgentManagementService] Triggering session resume after tool approval:', {
      agentId,
      sessionId,
      toolName,
    });

    try {
      // Build a resume message that includes the tool result context
      const contentArray = Array.isArray(toolResult.content) ? toolResult.content : [];
      const resultText =
        contentArray
          .map((c: any) => (typeof c === 'string' ? c : c?.text || ''))
          .filter(Boolean)
          .join('\n') || 'Tool execution completed.';

      const resumeMessage = toolResult.isError
        ? `The tool "${toolName}" that was pending approval has now been executed but encountered an error:\n\n${resultText}\n\nPlease continue with the task, handling this error appropriately.`
        : `The tool "${toolName}" that was pending approval has now been executed successfully. Here is the result:\n\n${resultText}\n\nPlease continue with the task based on this result.`;

      await this.sendSessionResumeRequest({
        agentId,
        sessionId,
        sessionPath,
        resumeMessage,
      });
    } catch (error) {
      console.error('❌ [AgentManagementService] Failed to trigger session resume:', {
        agentId,
        sessionId,
        toolName,
        error,
      });
      // Don't throw - this is a best-effort operation
    }
  }

  private shouldResumeAfterApprovedBackgroundExecution(options: {
    sessionPath?: string;
    providerActive: boolean;
    sseResponse?: Response | null;
  }): boolean {
    const { sessionPath, providerActive, sseResponse } = options;
    if (isAutomaticSessionResumptionDisabled()) {
      return false;
    }
    if (!sessionPath) {
      return false;
    }

    const hasLiveSseResponse = Boolean(sseResponse && !sseResponse.writableEnded);
    if (!hasLiveSseResponse) {
      return true;
    }

    return !providerActive;
  }

  private async resumeAfterDeferredToolCompletion(options: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    toolName: string;
    toolResult: CallToolResult;
  }): Promise<void> {
    const { agentId, sessionId, sessionPath, toolName, toolResult } = options;

    if (isAutomaticSessionResumptionDisabled()) {
      verboseLog('⏸️ [AgentManagementService] Deferred tool resume disabled', {
        agentId,
        sessionId,
        toolName,
      });
      return;
    }

    // A replacement turn may have started since the deferred callback checked ownership.
    // Its live provider owns mailbox delivery; never enqueue a second recovery turn.
    if (this.isSessionProviderActive(sessionId)) return;

    if (
      wasSessionFinalized(sessionId) ||
      wasSessionClarificationRequested(sessionId) ||
      isSessionPersistentlyTerminal(sessionId, agentId, sessionPath)
    ) {
      verboseLog(
        '🔄 [AgentManagementService] Skipping deferred resume for already-finalized session',
        {
          agentId,
          sessionId,
          toolName,
        }
      );
      return;
    }

    try {
      const contentArray = Array.isArray(toolResult.content) ? toolResult.content : [];
      const resultText =
        contentArray
          .map((entry: any) => (typeof entry === 'string' ? entry : entry?.text || ''))
          .filter(Boolean)
          .join('\n')
          .trim() || 'Tool execution completed.';

      const resumeMessage = toolResult.isError
        ? `The deferred tool "${toolName}" finished after the background timeout and failed.\n\nResult:\n${resultText}\n\nResume from the current state, handle this tool failure, and continue the task.`
        : `The deferred tool "${toolName}" finished after the background timeout.\n\nResult:\n${resultText}\n\nResume from the current state and continue the task using this result.`;

      await this.sendSessionResumeRequest({
        agentId,
        sessionId,
        sessionPath,
        resumeMessage,
      });
    } catch (error) {
      console.error(
        '❌ [AgentManagementService] Failed to resume after deferred tool completion:',
        {
          agentId,
          sessionId,
          toolName,
          error,
        }
      );
    }
  }

  private async maybeResumeDeferredAutoContinue(sessionId: string | undefined): Promise<void> {
    if (!sessionId) {
      return;
    }
    if (isAutomaticSessionResumptionDisabled()) {
      this.deferredAutoContinueRequests.delete(sessionId);
      verboseLog('⏸️ [AgentManagementService] Deferred auto-continue disabled', {
        sessionId,
      });
      return;
    }
    if (wasSessionFinalized(sessionId) || wasSessionClarificationRequested(sessionId)) {
      this.deferredAutoContinueRequests.delete(sessionId);
      verboseLog(
        '🔄 [AgentManagementService] Clearing deferred auto-continue for finalized session',
        {
          sessionId,
        }
      );
      return;
    }
    const deferredRequest = this.deferredAutoContinueRequests.get(sessionId);
    if (!deferredRequest) {
      return;
    }

    const pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);
    if (pendingApprovals.length > 0) {
      verboseLog(
        '⏸️ [AgentManagementService] Still waiting on approvals before resuming deferred auto-continue',
        {
          sessionId,
          pendingCount: pendingApprovals.length,
        }
      );
      return;
    }

    if (this.isSessionProviderActive(sessionId)) {
      verboseLog(
        '🔄 [AgentManagementService] Provider already active, skipping deferred auto-continue resume',
        {
          sessionId,
        }
      );
      this.deferredAutoContinueRequests.delete(sessionId);
      return;
    }

    this.deferredAutoContinueRequests.delete(sessionId);

    try {
      await this.sendSessionResumeRequest(deferredRequest);
      verboseLog('✅ [AgentManagementService] Deferred auto-continue resumed', {
        agentId: deferredRequest.agentId,
        sessionId,
      });
    } catch (error) {
      console.error('❌ [AgentManagementService] Failed to resume deferred auto-continue:', {
        agentId: deferredRequest.agentId,
        sessionId,
        error,
      });
    }
  }

  public async autoContinueSessionAfterMissingFinalize(options: {
    agentId: string;
    sessionId: string;
    sessionPath?: string;
    reason?: string;
  }): Promise<void> {
    const { agentId, sessionId, sessionPath, reason } = options;

    if (isAutomaticSessionResumptionDisabled()) {
      this.deferredAutoContinueRequests.delete(sessionId);
      verboseLog('⏸️ [AgentManagementService] Missing-finalize auto-continue disabled', {
        agentId,
        sessionId,
        reason,
      });
      return;
    }

    if (!sessionPath) {
      console.warn(
        '⚠️ [AgentManagementService] Cannot auto-continue session without session path',
        {
          agentId,
          sessionId,
        }
      );
      return;
    }

    if (this.isSessionProviderActive(sessionId)) {
      verboseLog(
        '🔄 [AgentManagementService] Provider already active, skipping auto-continue request',
        {
          agentId,
          sessionId,
        }
      );
      return;
    }

    const resumeMessage =
      `The previous run ended before calling p1_system respond_to_user${reason ? ` (${reason})` : ''}. ` +
      'Please resume from your last state, complete the pending work, and call p1_system respond_to_user when finished or blocked.';

    const pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);
    if (pendingApprovals.length > 0) {
      verboseLog('⏸️ [AgentManagementService] Deferring auto-continue until approvals resolve', {
        agentId,
        sessionId,
        pendingCount: pendingApprovals.length,
      });
      this.deferredAutoContinueRequests.set(sessionId, {
        agentId,
        sessionId,
        sessionPath,
        resumeMessage,
      });
      return;
    }

    try {
      await this.sendSessionResumeRequest({
        agentId,
        sessionId,
        sessionPath,
        resumeMessage,
      });
      this.deferredAutoContinueRequests.delete(sessionId);
      verboseLog('✅ [AgentManagementService] Auto-continue resume request sent', {
        agentId,
        sessionId,
      });
    } catch (error) {
      console.error('❌ [AgentManagementService] Failed to auto-continue unfinalized session:', {
        agentId,
        sessionId,
        error,
      });
    }
  }

  private async sendSessionResumeRequest(options: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    resumeMessage: string;
  }): Promise<void> {
    const { agentId, sessionId, resumeMessage } = options;
    if (isAutomaticSessionResumptionDisabled()) {
      console.warn(
        `⏸️ [AgentManagementService] Automatic session resumption disabled; not spawning provider for ${sessionId}`
      );
      return;
    }

    // Recovery is another queued turn, not a separate provider-launch path. ChatTool owns
    // native-thread selection, active-invocation checks, and durable task-run attachment.
    const result = await this.requireToolsProviderService().executeTool(
      'p1_chat',
      {
        action: 'queue_message',
        agent_id: agentId,
        session_id: sessionId,
        message: resumeMessage,
        resume_inactive_session: true,
        focus: false,
        x_aglit_ai_tool_reason: 'Continue session after tool recovery',
      },
      {
        id: `session-recovery:${crypto.randomUUID()}`,
        agentId,
        sessionId,
        metadata: { recoveredProviderRestart: true },
      }
    );
    if (result.isError || result._meta?.agentToolError === true) {
      throw new Error('Session recovery could not be queued.');
    }
  }

  private normalizeReasonValue(value: unknown): string | null {
    if (!value) {
      return null;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        const normalized = this.normalizeReasonValue(entry);
        if (normalized) {
          return normalized;
        }
      }
      return null;
    }
    if (typeof value === 'object') {
      const record = value as Record<string, unknown>;
      const candidateKeys = ['text', 'message', 'reason', 'value'];
      for (const key of candidateKeys) {
        if (key in record) {
          const candidate = this.normalizeReasonValue(record[key]);
          if (candidate) {
            return candidate;
          }
        }
      }
    }
    return null;
  }

  private extractToolReason(args: Record<string, any> | null | undefined): string | null {
    if (!args || typeof args !== 'object') {
      return null;
    }
    const candidateKeys = [
      'x_aglit_ai_tool_reason',
      'justification',
      'description',
      'note',
      'explanation',
    ];
    for (const key of candidateKeys) {
      if (key in args) {
        const candidate = this.normalizeReasonValue(args[key]);
        if (candidate) {
          return candidate;
        }
      }
    }
    return null;
  }

  private normalizeRiskScoreValue(value: unknown): number | null {
    const raw =
      typeof value === 'number'
        ? value
        : typeof value === 'string' && value.trim().length > 0
          ? Number(value.trim())
          : null;
    if (raw === null || !Number.isFinite(raw)) {
      return null;
    }
    return Math.max(0, Math.min(100, Math.round(raw)));
  }

  private extractToolRiskScore(args: Record<string, any> | null | undefined): number | null {
    if (!args || typeof args !== 'object') {
      return null;
    }
    const candidateKeys = ['x_aglit_ai_risk_score', 'x_aglit_risk_score', 'riskScore'];
    for (const key of candidateKeys) {
      if (key in args) {
        const candidate = this.normalizeRiskScoreValue(args[key]);
        if (candidate !== null) {
          return candidate;
        }
      }
    }
    return null;
  }

  private shouldHideToolExecutionFromConversation(
    _meta: AglitToolRequestMeta,
    toolName?: string,
    toolArgs?: Record<string, any> | null,
    _sessionPath?: string
  ): boolean {
    const action = typeof toolArgs?.action === 'string' ? toolArgs.action.trim() : '';
    const isUserFacingTerminalAction =
      toolName === 'p1_system' &&
      (action === 'request_clarification' || action === 'respond_to_user' || action === 'speak');
    if (isUserFacingTerminalAction) {
      return false;
    }


    if (toolName === 'p1_system' && action === 'view_action_input_schema') {
      return true;
    }
    if (toolName === 'p1_system' && action === 'view_tool_result') {
      return true;
    }
    if (toolName === 'p1_custom' && (action === 'describe' || action === 'get_schema')) {
      return true;
    }
    return false;
  }

  private shouldAutoResumeDirectToolSession(options: {
    meta: AglitToolRequestMeta;
    sessionId?: string;
    toolName?: string;
    toolArgs?: Record<string, any> | null;
    hasProviderOwner?: boolean;
  }): boolean {
    const { meta, sessionId, toolName, toolArgs } = options;

    // A persisted SDK tool receipt is not an agent conversation. Capture native ownership
    // at dispatch, so a genuine deferred provider tool can recover after its owner exits.
    if (meta?.source !== 'mcp_stdio' || options.hasProviderOwner !== true) return false;
    if (!sessionId || sessionId === 'hidden') {
      return false;
    }
    if (meta?.persistExecution === false) {
      return false;
    }

    const action = typeof toolArgs?.action === 'string' ? toolArgs.action.trim() : '';
    if (toolName === 'p1_chat' && action !== 'send_message') {
      return false;
    }

    return true;
  }


  private getLiveStreamController(): LiveStreamControllerService | null {
    if (this.liveStreamControllerService) {
      return this.liveStreamControllerService;
    }
    try {
      this.liveStreamControllerService = container.isRegistered('LiveStreamControllerService')
        ? container.resolve<LiveStreamControllerService>('LiveStreamControllerService')
        : container.resolve(LiveStreamControllerService);
      return this.liveStreamControllerService;
    } catch (error) {
      console.warn(
        '⚠️ [AgentManagementService] Unable to resolve LiveStreamControllerService:',
        error instanceof Error ? error.message : error
      );
      this.liveStreamControllerService = null;
      return null;
    }
  }

  private normalizeToolAnnotationReason(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private async annotateLiveStreamToolStart(params: {
    agentId: string;
    sessionId?: string;
    toolName: string;
    resolvedToolId?: string;
    args: Record<string, any>;
    toolExecutionId: string;
    toolDisplayName: string;
    baseMetadata: Record<string, unknown>;
  }): Promise<void> {
    const { agentId, sessionId, toolName, resolvedToolId, args, toolExecutionId } = params;
    if (!agentId || !sessionId) {
      return;
    }

    const liveStreamController = this.getLiveStreamController();
    if (!liveStreamController) {
      return;
    }

    const streamIdentity = await this.resolvePendingApprovalStreamIdentity({
      agentId,
      sessionId,
      toolName,
      resolvedToolId,
      args,
    });
    const streamId =
      typeof streamIdentity.streamId === 'string' && streamIdentity.streamId.trim().length > 0
        ? streamIdentity.streamId.trim()
        : null;
    if (!streamId) {
      return;
    }

    const action =
      typeof args?.action === 'string' && args.action.trim().length > 0
        ? args.action.trim()
        : 'invoke';
    const toolReason =
      this.normalizeToolAnnotationReason(args?.toolReason) ??
      this.normalizeToolAnnotationReason(args?.reason) ??
      this.normalizeToolAnnotationReason(args?.x_aglit_ai_tool_reason) ??
      this.normalizeToolAnnotationReason(
        (args?.metadata as Record<string, unknown> | undefined)?.toolReason
      ) ??
      this.normalizeToolAnnotationReason(
        (args?._meta as Record<string, unknown> | undefined)?.toolReason
      );

    const metadata: Record<string, unknown> = {
      ...params.baseMetadata,
      action,
      toolId: toolName,
      toolName,
      displayName: params.toolDisplayName,
      executionId: toolExecutionId,
      streamId,
      ...(toolReason ? { toolReason } : {}),
      ...(streamIdentity.appId ? { appId: streamIdentity.appId } : {}),
      ...(streamIdentity.windowId ? { windowId: streamIdentity.windowId } : {}),
      ...(streamIdentity.tabId ? { tabId: streamIdentity.tabId } : {}),
    };

    try {
      await liveStreamController.annotateStreamAction({
        agentId,
        sessionId,
        streamId,
        streamType: 'app',
        toolResult: {
          _meta: metadata,
          metadata,
        },
      });
    } catch (error) {
      console.warn(
        '⚠️ [AgentManagementService] Failed to annotate live stream at tool_start:',
        error instanceof Error ? error.message : error
      );
    }
  }

  private async resolvePendingApprovalStreamIdentity(params: {
    agentId: string;
    sessionId?: string;
    toolName?: string;
    resolvedToolId?: string;
    args: Record<string, any>;
  }): Promise<Partial<PendingApprovalEntry>> {
    const { agentId, sessionId, toolName, resolvedToolId } = params;
    const args = params.args ?? {};
    const identity: Partial<PendingApprovalEntry> = {};

    const metadataSources: Array<Record<string, any> | null | undefined> = [
      args?.metadata,
      args?._meta,
      (args.result as Record<string, any> | undefined)?.metadata,
      (args.result as Record<string, any> | undefined)?._meta,
    ];

    const liveStreamController = this.getLiveStreamController();
    const hints =
      liveStreamController?.deriveStreamIdentityHintsFromMetadata(args, metadataSources) ?? {};

    const coerceIdentifier = (value?: string | number | null) => {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
      }
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
      return undefined;
    };

    const streamIdHint = coerceIdentifier(hints.streamId ?? undefined);
    if (streamIdHint) {
      identity.streamId = streamIdHint;
    }
    const windowIdHint = coerceIdentifier(hints.windowId ?? undefined);
    if (windowIdHint) {
      identity.windowId = windowIdHint;
    }
    const tabIdHint = coerceIdentifier(hints.tabId ?? undefined);
    if (tabIdHint) {
      identity.tabId = tabIdHint;
    }
    if (hints.appId) {
      identity.appId = hints.appId;
    }
    if (hints.windowName) {
      identity.windowName = hints.windowName;
    }
    if (typeof hints.tabName === 'string' && hints.tabName.trim().length > 0) {
      identity.tabName = hints.tabName.trim();
    }

    if (typeof args.appName === 'string' && args.appName.trim().length > 0) {
      identity.appName = args.appName.trim();
    }

    if (!agentId || !sessionId || !liveStreamController) {
      return identity;
    }

    const normalizedToolId = this.normalizeToolIdentifier(resolvedToolId ?? toolName);
    const matchedStream = await liveStreamController.findStreamForToolContext({
      agentId,
      sessionId,
      normalizedToolId,
      hints,
    });

    if (!matchedStream) {
      return identity;
    }

    return {
      streamId: matchedStream.streamId,
      appId: matchedStream.appId ?? identity.appId,
      appName: matchedStream.appName ?? identity.appName,
      windowId: matchedStream.windowId ?? identity.windowId,
      tabId: matchedStream.tabId ?? identity.tabId,
      tabName: matchedStream.tabName ?? identity.tabName,
      windowName: matchedStream.windowName ?? identity.windowName,
    };
  }

  private normalizeToolIdentifier(value?: string): string {
    if (!value || typeof value !== 'string') {
      return '';
    }
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) {
      return '';
    }
    const segments = trimmed.split('__').filter(Boolean);
    return segments.length > 0 ? segments[segments.length - 1] : trimmed;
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
