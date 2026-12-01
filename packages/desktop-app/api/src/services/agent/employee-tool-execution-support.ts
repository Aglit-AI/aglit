import { getAuthenticatedRemoteChannel } from '../../middleware/remote-channel-principal';
import { isHighRiskScore } from '@aglit-ai/runtime-api/provider/approval-policy';
import type { RemoteAccessRequest } from '../../middleware/remote-api-access-security-middleware';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
export { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { currentModelOwner } from '../provider/user-model-connections';
import { personalDeviceEnrollmentTeam } from '../remote/personal-device-enrollment';
import { readNativeMemoryClientEnrollment } from '../remote/native-memory-client-enrollment';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { appendProxyDebugLog } from '../../utils/proxy-debug-log';
import { AgentConfig } from '@aglit-ai/types';
import path from 'path';
import { PathManager } from '../../utils/path-manager';
import { FileStorageManager } from '../core/file-storage-manager';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { PausedToolService } from '../../runtime/desktop-approvals';
import type { EmployeeToolApprovalPolicy } from './employee-tool-approval-policy';
import type { EmployeeToolApprovals } from './employee-tool-approvals';
import type { EmployeeToolHistory } from './employee-tool-history';
import type { EmployeeNotifications } from './employee-notifications';
import { SystemSettingsServiceLike, normalizeToolIdentifier } from './employee-tool-support';

export async function isEnrolledEmployeeTaskSource(req: RemoteAccessRequest, storage: FileStorageManager) {
  return (await enrolledEmployeeTaskSourceDeviceId(req, storage)) !== null;
}

let lastSourceDenialLog = '';
function denySource(reason: string): null {
  // Name the failed condition once per change so a 403 is never unexplained.
  if (reason !== lastSourceDenialLog) {
    lastSourceDenialLog = reason;
    console.warn('[EmployeeTaskSource] enrolled source denied:', reason);
  }
  return null;
}

/** The enrolled computer of this team that signed the request, or null.
 * A peer signs either with its native device key or with the team client key
 * whose certificate it issued; the certificate is re-verified against today's
 * Personal roster and its issuer is the source computer. */
export async function enrolledEmployeeTaskSourceDeviceId(req: RemoteAccessRequest, storage: FileStorageManager): Promise<string | null> {
  if (getAuthenticatedRemoteChannel(req)?.kind !== 'viewer') return denySource('not an encrypted viewer channel');
  if (!req.encryptionKey || !req.remoteSession?.signingPublicKey || !req.remoteUser?.email)
    return denySource('session has no encryption, signing key or account');

  const deviceId = getLocalSessionDeviceId();
  const owner = await currentModelOwner(storage);
  const team = await personalDeviceEnrollmentTeam(storage, deviceId);
  if (typeof team?.account !== 'string') return denySource('this computer has no Personal enrollment team');
  if (owner.email.trim().toLowerCase() !== req.remoteUser.email.trim().toLowerCase() ||
      owner.email.trim().toLowerCase() !== team.account.trim().toLowerCase())
    return denySource('request account does not match this computer\'s account');
  const signingKey = crypto.createPublicKey({
    key: Buffer.from(req.remoteSession.signingPublicKey, 'base64'),
    format: 'der',
    type: 'spki',
  }).export({ type: 'spki', format: 'pem' }).toString();
  const peers = team.computers.filter(peer => peer.publicKey === signingKey);
  if (peers.length === 1) return peers[0].deviceId !== deviceId ? peers[0].deviceId : denySource('request signed by this computer');
  let failure = 'unknown';
  const certificate = await readNativeMemoryClientEnrollment(storage, req.remoteSession, reason => { failure = reason; });
  if (!certificate) return denySource('signing key is neither a team computer key nor an enrolled team client (' + failure + ')');
  const issuer = team.computers.find(peer => peer.deviceId === certificate.issuerDeviceId);
  if (!issuer || issuer.deviceId === deviceId) return denySource('team client certificate was not issued by another team computer');
  return issuer.deviceId;
}

export class DuplicateToolExecutionIdError extends Error {
  readonly code = 'DUPLICATE_TOOL_EXECUTION_ID';

  constructor(readonly toolExecutionId: string) {
    super(`Tool execution id already exists: ${toolExecutionId}`);
    this.name = 'DuplicateToolExecutionIdError';
  }
}

const TOOL_PERFORMANCE_LOG_MAX_BYTES = 8 * 1024 * 1024;

let toolPerformanceLogWrite: Promise<void> = Promise.resolve();

/** Tool name plus its action and caller, so tool time can be attributed (never argument values). */
export const toolPerformanceLabel = (toolName: string, args: Record<string, any> | undefined): string => {
  const action = typeof args?.action === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(args.action) ? `.${args.action}` : '';
  return `${toolName}${action}${args?.__remoteAccess === true ? ' [remote]' : ''}`;
};

export const appendToolPerformanceLog = (line: string): void => {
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

export const safeStringifyForToolLog = (value: unknown, maxLength = MAX_UNKNOWN_TOOL_LOG_LENGTH) => {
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

export const toolListIncludesIdentifier = (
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

export const inferCustomToolIdFromBrowserTarget = (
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

export const MAX_APPROVAL_REQUEST_LENGTH = 240;

export const isConciseApprovalQuestion = (approvalRequest: unknown): boolean =>
  typeof approvalRequest === 'string' &&
  approvalRequest.trim().length > 0 &&
  approvalRequest.trim().length <= MAX_APPROVAL_REQUEST_LENGTH &&
  approvalRequest.trim().endsWith('?');

export const isExplicitHighRiskApprovalRequest = (
  riskScore: number | null,
  approvalRequest: unknown
): boolean => isHighRiskScore(riskScore) && isConciseApprovalQuestion(approvalRequest);

export const MIN_TOOL_TIMEOUT_SECONDS = 1;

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

export const GLOBAL_TOOL_TIMEOUT_SECONDS =
  parsedGlobalTimeout === undefined ? DEFAULT_TOOL_TIMEOUT_SECONDS : parsedGlobalTimeout;

export class ToolExecutionCancelledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolExecutionCancelledError';
  }
}

export const appendAglitProxyDebugLog = appendProxyDebugLog;

export interface EmployeeToolExecutionPorts {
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
