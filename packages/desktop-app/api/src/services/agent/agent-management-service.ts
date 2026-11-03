import { executeToolCall } from '@aglit-ai/runtime-api/provider/tools';
import { EmployeeProfileStore, normalizeEmployeeAssets, validateEmployeeProfileConfig } from '@aglit-ai/runtime-api/provider/employee-profiles';
import { createToolApprovalRequestLifetime } from './tool-approval-request-lifetime';
import { customerGuestConsoleReceipt } from '../sdk/customer-guest-console-principal';
import { assertCustomerModelSelection } from '../provider/customer-model-catalog';
import { resolveCanonicalRootAgent } from './canonical-root-agent';
import { isAuthenticatedLocalSdkRequest } from '../sdk/local-sdk-authorization';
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
import { AgentConfig, AgentToolContext, ALWAYS_ENABLED_TOOL_IDS, CallToolResult, CARTESIA_VOICE_AGENT_VOICE_IDS, getToolSchema, isRetiredCustomTool, JSONRPCResponse, normalizeProviderInput, withDefaultAgentExamplePhrases, createToolPresentation, resolveProviderModelSelection } from '@aglit-ai/types';
import path from 'path';
import { PathManager } from '../../utils/path-manager';
import {
  readSessionConfig,
  updateSessionProfiles,
  updateSessionTitle,
} from '../chat/chat-history-service';
import { resolveSessionPath } from '../chat/session-path-resolver';
import { getSessionAgentFilePath } from '../chat/session-agent-snapshot';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { appendSessionTimelineEntry, readRecentSessionTimelineEntriesAsync } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { clearUserCancelledFlag, emitEventToSession, getSessionAutoApproveTools, getSessionPauseState, setSessionPendingApproval, setSessionTitle, wasSessionUserCancelled } from '../chat/chat-orchestrator-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { forwardTerminalRequestToOwner } from '../core/terminal/terminal-owner-routing';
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
import { PausedToolService, PendingApprovalEntry } from '../../runtime/desktop-approvals';

import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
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
  classifyApprovalIntent,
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
import {
  consumerToolApprovalMode,
  consumerToolRequiresApproval,
  shouldRequireRuntimeToolApproval,
} from '@aglit-ai/runtime-api/provider/approval-policy';
import { getEffectiveScopedToolExecutionAgentId } from '../../routers/remote-access-scoped-tool-execution';
import {
  buildApprovalRejectionFollowUpResult,
} from './tool-rejection-followup';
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

const getSchemaActionPresentation = (
  toolName: string,
  args: Record<string, any>,
  platform: NodeJS.Platform
): ToolActionPresentationOverride | null => {
  return getGenericActionPresentation(toolName, args, platform);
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
  private readonly profiles = new EmployeeProfileStore<AgentConfig>({
    read: async () => ((await this.storageManager.get<AgentConfig[]>('agents', 'list')) || [])
      .map(profile => ({ ...profile,
        toolIdToAgentSpecificToolContext: profile.toolIdToAgentSpecificToolContext || {},
        assets: normalizeEmployeeAssets(profile.assets),
      })),
    write: profiles => this.storageManager.put('agents', 'list', profiles),
  });
  private get userCreatedAgents(): ReadonlyMap<string, AgentConfig> { return this.profiles.records; }
  private ephemeralAgents: Map<string, { agent: AgentConfig; expiresAt?: number }> = new Map();
  private activeToolExecutions: Map<string, Map<string, AbortController>> = new Map();
  private agentsReloadInFlight: Promise<void> | null = null;
  private lastAgentsReloadAt = 0;
  private userInformationService?: UserInformationService;
  private pushNotificationService?: PushNotificationService;
  private liveStreamControllerService: LiveStreamControllerService | null;
  constructor(
    private toolsProviderService: ToolsProviderService | null,
    @inject(delay(() => LocalToolsProviderService))
    private localToolsProviderService: LocalToolsProviderService | null,
    @inject('StorageManager') private storageManager: FileStorageManager,
    private toolApprovalService: PausedToolService,
    @inject('LiveStreamControllerService') liveStreamController?: LiveStreamControllerService,
    @inject('RemoteAccessService') private remoteAccessService?: RemoteAccessService,
    @inject('SystemSettingsService')
    private systemSettingsService?: SystemSettingsServiceLike,
  ) {
    this.liveStreamControllerService = liveStreamController ?? null;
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
      customSchemaPresentation;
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

    let appIcon = fallbackPresentation.appIcon ?? params.appIcon;
    if (!fallbackPresentation.appIcon && fallbackPresentation.appId) {
      try {
        appIcon = normalizeOptionalString(await getAppIconBase64(fallbackPresentation.appId)) ?? appIcon;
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
    verboseLog(
      `📂 [AgentManagement] After loadAgentsFromDisk: ${this.userCreatedAgents.size} user-created agents loaded`
    );
    verboseLog(
      `✅ [AgentManagement] Initialization complete. DefaultAgentService.getAllAgents(): ${DefaultAgentService.getAllAgents().length}, userCreatedAgents: ${this.userCreatedAgents.size}`
    );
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
    await this.profiles.load();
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
      .then(() => resolvedAgentCache.clear())
      .catch(error => {
        console.warn('⚠️ [AgentManagement] Reload from disk failed:', error);
      })
      .finally(() => {
        this.lastAgentsReloadAt = Date.now();
        this.agentsReloadInFlight = null;
      });
    await this.agentsReloadInFlight;
  }

  private resolveRootAgent(saved?: AgentConfig | null): AgentConfig | null {
    const packaged = DefaultAgentService.getAgentById(ROOT_AGENT_ID);
    return packaged ? resolveCanonicalRootAgent(packaged, saved) : null;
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

  private normalizeAgentToolContext(agent: AgentConfig): AgentConfig {
    return {
      ...agent,
      toolIdToAgentSpecificToolContext: agent.toolIdToAgentSpecificToolContext || {},
    };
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

  // Get all agents (excludes hidden agents by default)
  async getAllAgents(includeHidden: boolean = false): Promise<AgentConfig[]> {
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
    // Filter out hidden agents unless explicitly requested
    const filteredAgents = includeHidden
      ? normalizedMergedAgents
      : normalizedMergedAgents.filter(agent => !agent.hidden);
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
      const profile = rawAgent;
      const hydrated = await this.applyReasonRequirementToSystemPrompt(
        await this.hydrateRootAgentTools(profile, {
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
    const profile = managed;
    const hydrated = await this.applyReasonRequirementToSystemPrompt(
      await this.hydrateRootAgentTools(profile, {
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
    agent = withDefaultAgentExamplePhrases(agent);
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
      await assertCustomerModelSelection(agentConfig.providerSettings?.chatProvider, agentConfig.providerSettings?.chatModel, agentConfig.providerSettings?.useModelProxy);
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
    const normalizedAssets = normalizeEmployeeAssets(agentConfig.assets);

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
    await this.profiles.save(sanitizedAgent);
    verboseLog('🔧 [AGENT-MANAGEMENT] Created agent:', { agentId, name: newAgent.name });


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
        updates.providerSettings?.chatModel ?? existingAgent.providerSettings?.chatModel,
        updates.providerSettings?.useModelProxy ?? existingAgent.providerSettings?.useModelProxy);

    // Prevent editing of default agents, except for remote access configuration
    const allowedDefaultOverrideFields = [
      'name',
      'systemPrompt',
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

    const now = new Date().toISOString();
    const normalizedAssets =
      updates.assets !== undefined
        ? normalizeEmployeeAssets(updates.assets)
        : normalizeEmployeeAssets(existingAgent.assets);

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

    await this.profiles.save(normalizedAgent);

    resolvedAgentCache.delete(agentId);
    verboseLog(`🔧 [AGENT-MANAGEMENT] Agent ${agentId} updated and persisted to disk`);
    verboseLog('🔧 [AGENT-MANAGEMENT] Updated agent:', {
      agentId,
      updates: Object.keys(updates),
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

    const deleted = await this.profiles.remove(agentId, this.getDefaultAgent(agentId) ?? undefined);
    if (!deleted) throw new Error(`Cannot delete agent: ${agentId} not found`);
    resolvedAgentCache.delete(agentId);
    return true;
  }
  private validateAgentConfig(agentConfig: AgentConfig) {
    return validateEmployeeProfileConfig(agentConfig, this.requireToolsProviderService());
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

      let agentConfig = await this.getAgent(agentId);

      if (!agentConfig) {
        console.warn(
          `⚠️ [AgentManagementService] Agent not found in cache: ${agentId}. Reloading from disk.`
        );
        await this.reloadAgentsFromDiskIfStale(`executeAgentTool:${agentId}`);
        agentConfig = await this.getAgent(agentId);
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
            const profile = managedAgent;
            agentConfig = this.ensureAlwaysEnabledTools(
              await this.applyReasonRequirementToSystemPrompt(
                await this.hydrateRootAgentTools(profile)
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
                const profile = snapshot;
                agentConfig = this.ensureAlwaysEnabledTools(
                  await this.applyReasonRequirementToSystemPrompt(
                    await this.hydrateRootAgentTools(profile)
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
            const profile = managedAgent.agent;
            agentConfig = this.ensureAlwaysEnabledTools(
              await this.applyReasonRequirementToSystemPrompt(
                await this.hydrateRootAgentTools(profile)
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
      if (stableId === 'p1_terminal' && req.headers.expect?.toLowerCase() === '100-continue')
        res.writeContinue?.();

      const { override: toolContextOverride, defaultOverride: defaultToolContextOverride } =
        this.resolveToolContextOverrides(agentConfig, tool, toolName);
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
      // One original call owns each decision. Do not chain another approval onto it.
      if (requiresRuntimeApproval && requestSessionId && !isApprovalResolverTool &&
          this.toolApprovalService.listPendingApprovalsForSession(requestSessionId).length > 0) {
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
        const approvalRequestLifetime = createToolApprovalRequestLifetime(req, res, () => {
          // Cancel only this original request. A disconnected caller must never
          // leave an executable approval behind after Codex has received an error.
          const pending = this.toolApprovalService.getPendingApproval(pendingEntry.id);
          if (!pending || pending.status !== 'pending' || pending.agentId !== agentId ||
              pending.sessionId !== requestSessionId || pending.requestedAt !== pendingEntry.requestedAt) return;
          void this.rejectPendingTool(agentId, pendingEntry.id,
            'The original tool request disconnected before approval.',
            { hideReasonFromConversation: true }
          ).catch(() => {
            console.warn('[AgentManagementService] Failed to settle disconnected approval');
          });
        });
        const approvalResolutionPromise = this.toolApprovalService.waitForApprovalResolution(
          pendingEntry.id,
          {
            // No timeout - the original caller waits until the user decides or disconnects.
            abortSignal: approvalRequestLifetime.signal,
          }
        ).finally(() => approvalRequestLifetime.dispose());
        if (approvalRequestLifetime.signal.aborted || req.aborted || res.destroyed) return;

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
          emitEventToSession(requestSessionId, pendingToolStartEvent, agentId);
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

        // Keep the original tool request pending until its decision callback settles.
        verboseLog('⏳ [AgentManagementService] Waiting for approval decision (non-stream):', {
          toolExecutionId: pendingEntry.id,
          toolName,
        });

        const approvalResult = await approvalResolutionPromise;
        if (approvalRequestLifetime.signal.aborted || req.aborted || res.destroyed) return;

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
          verboseLog('🛑 [AgentManagementService] Approval request cancelled:', {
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
        }, agentId);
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

      // Publish one timeline transition for history and reconnect.
      if (sessionPath && persistToolExecution) {
        await this.logToolExecutionStart(agentId, toolName, args, sessionPath, {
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
      const cancellationController = this.registerActiveToolExecution(
        requestSessionId,
        toolExecutionId
      ) ?? new AbortController();
      const onExecutionDisconnect = () => cancellationController.abort(
        new ToolExecutionCancelledError('The original tool request disconnected')
      );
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
            localSdkOperator: isAuthenticatedLocalSdkRequest(req),
            remoteAuth: authenticatedSenderEmail
              ? { userEmail: authenticatedSenderEmail }
              : undefined,
            userInitiated,
          },
          source: typeof _meta?.source === 'string' ? _meta.source : undefined,
        };
        if (toolName === 'p1_chat' || toolName === 'p1_task') {
          appendAglitProxyDebugLog('agent_management_execute_tool', {
            toolName,
            agentId,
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
          `[${new Date().toISOString()}] ${toolName}: exec=${execMs}ms, total=${Date.now() - executeStart}ms\n`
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
            }, agentId);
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

      verboseLog(`🔍 [AgentManagementService] Tool execution logging:`, {
        toolName,
        hasMeta: !!_meta,
        requestSessionId,
        sessionPath,
        willLog: !!sessionPath && persistToolExecution,
      });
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
    }, params.agentId);
  }

  private registerActiveToolExecution(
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
    const matches = await readRecentSessionTimelineEntriesAsync(sessionPath, {
      limit: 1, roles: ['tool'], predicate: entry => entry.tool_use_id === toolExecutionId,
    });
    return matches.length > 0;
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
    const inPendingApprovals = Boolean(this.toolApprovalService.getPendingApproval(requestedId));
    const inSessionHistory = await this.hasToolExecutionIdInSessionHistory(
      params.sessionPath,
      requestedId
    );
    if (!inActiveExecutionMap && !inPendingApprovals && !inSessionHistory) {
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
    agentId: string, toolName: string, args: any, sessionPath: string,
    options: { toolExecutionId: string; timestamp: string; displayName?: string; metadata?: Record<string, unknown> }
  ): Promise<void> {
    if (!sessionPath || sessionPath.endsWith('/hidden') || sessionPath.includes('/hidden/')) return;
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool', tool_name: toolName, tool_use_id: options.toolExecutionId,
      content: 'PENDING_EXECUTION', arguments: sanitizeToolResponseForStorage(args),
      is_error: false, timestamp: options.timestamp,
      metadata: { provider: 'mcp', agentId, ...options.metadata,
        displayName: options.displayName, isExecuting: true },
    });
  }

  private async logToolExecution(
    agentId: string, toolName: string, args: any, result: any, sessionPath: string,
    options?: { toolExecutionId?: string; approvalStatus?: 'approved' | 'rejected'; message?: string;
      displayName?: string; metadata?: Record<string, unknown>; throwOnError?: boolean }
  ): Promise<void> {
    try {
      if (!sessionPath || sessionPath.endsWith('/hidden') || sessionPath.includes('/hidden/')) return;
      const toolUseId = options?.toolExecutionId ?? crypto.randomUUID();
      const response = sanitizeToolResponseForStorage(result ?? null);
      const responseMeta = response?._meta;
      const pendingInteraction = this.toolApprovalService.getPendingApproval(toolUseId);
      const pending = pendingInteraction?.status === 'pending' && pendingInteraction.agentId === agentId &&
        pendingInteraction.sessionId === path.basename(sessionPath);
      const parentSessionId = path.basename(sessionPath);
      const childSessionId = toolName === 'p1_chat' && args?.action === 'send_message' &&
        typeof responseMeta?.sessionId === 'string' ? responseMeta.sessionId : null;
      const childAgentId = typeof responseMeta?.agentId === 'string' ? responseMeta.agentId : null;
      const childChat = childSessionId && childAgentId && childSessionId !== parentSessionId
        ? { childSessionId, childAgentId, parentSessionId, parentAgentId: agentId, parentToolExecutionId: toolUseId } : null;
      appendSessionTimelineEntry(sessionPath, {
        role: 'tool', tool_name: toolName, tool_use_id: toolUseId,
        content: response, arguments: sanitizeToolResponseForStorage(args),
        is_error: response?.isError === true, timestamp: new Date().toISOString(),
        metadata: { provider: 'mcp', agentId, ...options?.metadata,
          toolUseFilePath: null, toolUseFileName: null,
          ...(childChat ? { ...childChat, spawnedSubsession: childChat } : {}),
          ...projectTaskAssignmentPresentation(responseMeta),
          ...(responseMeta?.waitingForUserResolved === true ? { waitingForUserResolved: true } : {}),
          ...(responseMeta?.result?.audioPath || response?.audioPath
            ? { audioPath: responseMeta?.result?.audioPath || response.audioPath } : {}),
          ...(options?.approvalStatus ? { approvalStatus: options.approvalStatus } : {}),
          ...(options?.message ? { message: options.message } : {}),
          ...(options?.displayName ? { displayName: options.displayName } : {}),
          ...(pending ? { approvalStatus: 'pending', requiresApproval: true } : {}),
          isExecuting: false,
        },
      });
    } catch (error) {
      console.warn('[AgentManagementService] Failed to project tool result:', error);
      if (options?.throwOnError) throw error;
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

      await writeSessionConfigFile(toolFilePath, toolFileData as Record<string, unknown>);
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
   * @param finalMessage - The canonical native final message (notification body)
   * @param initialUserMessage - The first user message in the session (for notification title)
   * @param imageUrl - Optional URL to an image to display in the notification (visual proof)
   */
  public async sendSessionCompletedPushNotification(
    agentId: string,
    agentName: string,
    sessionId: string,
    finalMessage: string,
    initialUserMessage: string,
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
    manualActionId?: string,
    decisionOptions?: {
      decisionActor?: import('../../runtime/desktop-approvals').ApprovalDecisionActor;
      validate: (entry: import('../../runtime/desktop-approvals').PendingApprovalEntry) => void;
      beforeDecision: (
        entry: import('../../runtime/desktop-approvals').PendingApprovalEntry
      ) => Promise<void>;
    },
    decisionGuard?: () => Promise<void>,
    userInputAnswers?: import('@aglit-ai/types').NativeUserInputAnswers
  ): Promise<CallToolResult> {
    const approvals = this.getToolApprovalService();
    if (!approvals) throw new Error('Tool approval service is unavailable');
    await approvals.ensureStorageLoaded();
    if (decisionGuard) await decisionGuard();
    const pending = approvals.getPendingApproval(toolExecutionId);
    if (!pending || pending.agentId !== agentId) throw new Error('Original pending approval is unavailable');
    if (decisionOptions) {
      await decisionOptions.beforeDecision(pending);
      if (approvals.getPendingApproval(toolExecutionId) !== pending) throw new Error('Approval changed');
      decisionOptions.validate(pending);
    }
    if (pending.userInputRequest && manualActionId) throw new Error('Answer the original native questions');
    if (pending.pausedType !== 'manual' && !approvals.hasExecutionOwner(toolExecutionId)) {
      throw new Error('The original tool call is no longer waiting; start a new request.');
    }
    if (pending.sessionId) this.throwIfSessionStopped(pending.sessionId, 'Tool request was stopped');
    const entry = approvals.consumePendingApproval(toolExecutionId, {
      status: 'approved', resolvedAt: new Date().toISOString(),
      ...(decisionOptions?.decisionActor ? { decisionActor: decisionOptions.decisionActor } : {}),
      ...(manualActionId ? { chosenActionId: manualActionId } : {}),
      ...(userInputAnswers ? { userInputAnswers } : {}),
    });
    if (!entry) throw new Error('Approval already resolved');
    return { content: [{ type: 'text', text: 'Decision delivered to the original tool call.' }], isError: false };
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
   * This records the rejection and resolves the original waiting tool call.
   */
  async rejectPendingTool(
    agentId: string,
    toolExecutionId: string,
    reason?: string,
    options?: {
      hideReasonFromConversation?: boolean;
      decisionGuard?: () => Promise<void>;
      decisionActor?: import('../../runtime/desktop-approvals').ApprovalDecisionActor;
      validate?: (entry: import('../../runtime/desktop-approvals').PendingApprovalEntry) => void;
      beforeDecision?: (
        entry: import('../../runtime/desktop-approvals').PendingApprovalEntry
      ) => Promise<void>;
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

    if (!entry || entry.agentId !== agentId) throw new Error('Original pending approval is unavailable');

    const { arguments: toolArgs, sessionId, sessionPath, requestedAt } = entry;
    const resolvedToolId = entry.presentation.resolvedToolId || entry.toolName;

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
    });

    if (sessionId) {
      emitEventToSession(sessionId, rejectionEvent, agentId);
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

    if (latest.userInputRequest) {
      if (!message || latest.userInputRequest.questions.length !== 1 ||
          latest.userInputRequest.questions.some(question => question.isSecret === true) ||
          /^(?:approve(?:d| all)?|allow|deny|reject)[.!\s]*$/i.test(message) ||
          !toolApprovalService.hasExecutionOwner(latest.id)) {
        return { handled: true, success: false, action: 'reply', toolExecutionId: latest.id,
          error: 'Answer the questions in the original chat.' };
      }
      const question = latest.userInputRequest.questions[0];
      toolApprovalService.consumePendingApproval(latest.id, {
        status: 'approved', userInputAnswers: { [question.id]: { answers: [message] } },
      });
      this.reactivateChatTaskAfterApproval(fallbackSessionId);
      return { handled: true, success: true, action: 'reply', toolExecutionId: latest.id };
    }

    const waitingSystemAction =
      latest.pausedType === 'manual' &&
      latest.toolName === 'p1_system' &&
      (latest.arguments?.action === 'request_clarification' ||
        latest.arguments?.action === 'respond_to_user');
    if (waitingSystemAction && message) {
      const hasExecutionOwner = toolApprovalService.hasExecutionOwner(latest.id);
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
        const result = await this.approvePendingTool(latest.agentId, latest.id);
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

    const intentClassification = classifyApprovalIntent({ message, language: options.language });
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
        const result = await this.approvePendingTool(latest.agentId, latest.id);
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

      appendSessionTimelineEntry(sessionPath, {
        role: 'tool', tool_name: toolName, tool_use_id: rejection.toolExecutionId,
        content: { isError: true, content: [{ type: 'text', text: rejectionReason || 'User rejected the request.' }] },
        arguments: sanitizeToolResponseForStorage(args), is_error: true, timestamp: rejection.rejectedAt,
        metadata: { agentId, displayName: rejection.displayName, resolvedToolId: rejection.resolvedToolId,
          approvalStatus: 'rejected', isExecuting: false },
      });
    } catch (error) {
      console.warn('⚠️ [AgentManagementService] Failed to log tool rejection:', error);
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
