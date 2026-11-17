import * as crypto from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ALWAYS_ENABLED_TOOL_IDS,
  normalizeProviderInput,
  resolveProviderModelSelection,
  isProviderDefaultModelSelection,
  type Provider,
  type SessionContext,
} from '@aglit-ai/types';

import type { EmployeeManagementService } from '../agent/employee-management-service';
import { resolveAgentProviderSettings } from '../agent/agent-provider-settings';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { SystemSettingsService } from '../system-settings-service';
import type { TaskService } from '../task/task-service';
import type { PendingUserMessageService } from './pending-user-message-service';
import { persistSessionAgentSnapshot } from './session-agent-snapshot';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { ensureSessionTimeline } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { perfLog } from '../../utils/perf-log';
import { normalizeCodexCompatibleModel } from '../provider/codex-model-compat';
import { hasCustomerModelCatalog } from '../provider/customer-model-catalog';
import { resolveProjectDirectory } from './project-directory';
import { findSyncedProjectForDirectory, type ReassignmentProject } from '../devices/task-reassignment-project';

export interface InitSessionDeps {
  employeeManagementService: EmployeeManagementService;
  storageManager: FileStorageManager;

  systemSettingsService: SystemSettingsService;
  pendingUserMessageService: PendingUserMessageService;
  taskService?: TaskService;
}

export interface InitSessionParams {
  employeeId: string;
  /** Trusted backend purpose; never accepted from public request bodies. */
  purpose?: 'setup-terminal';
  provider?: string;
  model?: string;
  context?: string | null;
  workingDirectory?: string;
  userInitiated?: boolean;
  remotelyInitiated?: boolean;
  autoApproveTools?: boolean;
  remoteAuth?: SessionContext['remoteAuth'];
}

export interface InitSessionResult {
  status: number;
  body: Record<string, any>;
}

const normalizeProvider = (provider: string | undefined): Provider | undefined => {
  const shared = normalizeProviderInput(provider);
  if (shared) {
    return shared;
  }
  return provider?.trim().toLowerCase() === 'alibaba' ? 'qwen' : undefined;
};

const splitPathSegments = (value: string): string[] =>
  value
    .split(/[\\/]+/)
    .map(segment => segment.trim())
    .filter(segment => segment.length > 0);

const expandHomeDirectory = (target: string): string => {
  const trimmed = target.trim();
  if (!trimmed.startsWith('~')) {
    return trimmed;
  }

  const remainder = trimmed.slice(1).replace(/^[/\\]+/, '');
  const homeDir = os.homedir();
  if (!remainder) {
    return homeDir;
  }

  const isWindowsHomeDir =
    /^[A-Za-z]:[\\/]/.test(homeDir) || homeDir.startsWith('\\\\') || homeDir.startsWith('\\');
  if (isWindowsHomeDir) {
    return path.win32.join(homeDir, ...splitPathSegments(remainder));
  }

  return path.join(homeDir, ...splitPathSegments(remainder));
};

const resolveStartDirectory = (startDirectory: unknown): string | null => {
  if (typeof startDirectory !== 'string') {
    return null;
  }

  const trimmed = startDirectory.trim();
  if (!trimmed) {
    return null;
  }

  const expanded = expandHomeDirectory(trimmed);
  const isWindowsAbsolute =
    /^[A-Za-z]:[\\/]/.test(expanded) || expanded.startsWith('\\\\') || expanded.startsWith('\\');
  if (isWindowsAbsolute) {
    return path.win32.normalize(expanded);
  }
  if (expanded.startsWith('/')) {
    return path.posix.normalize(expanded);
  }

  return path.resolve(expanded);
};

const normalizeRemoteAuthMetadata = (value: unknown): SessionContext['remoteAuth'] | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const authModeRaw = typeof record.authMode === 'string' ? record.authMode.trim() : '';
  const authMode =
    authModeRaw === 'api_key' || authModeRaw === 'email' || authModeRaw === 'user'
      ? authModeRaw
      : undefined;
  const apiKeyId =
    typeof record.apiKeyId === 'string' && record.apiKeyId.trim().length > 0
      ? record.apiKeyId.trim()
      : undefined;
  const apiKeyName =
    typeof record.apiKeyName === 'string' && record.apiKeyName.trim().length > 0
      ? record.apiKeyName.trim()
      : undefined;
  const apiKeyHint =
    typeof record.apiKeyHint === 'string' && record.apiKeyHint.trim().length > 0
      ? record.apiKeyHint.trim()
      : undefined;
  const userEmail =
    typeof record.userEmail === 'string' && record.userEmail.trim().length > 0
      ? record.userEmail.trim().toLowerCase()
      : undefined;
  const emailNotificationsEnabled = record.emailNotificationsEnabled === true;

  if (
    !authMode &&
    !apiKeyId &&
    !apiKeyName &&
    !apiKeyHint &&
    !userEmail &&
    !emailNotificationsEnabled
  ) {
    return undefined;
  }

  return {
    ...(authMode ? { authMode } : {}),
    ...(apiKeyId ? { apiKeyId } : {}),
    ...(apiKeyName ? { apiKeyName } : {}),
    ...(apiKeyHint ? { apiKeyHint } : {}),
    ...(userEmail ? { userEmail } : {}),
    ...(emailNotificationsEnabled ? { emailNotificationsEnabled: true } : {}),
  };
};

const buildToolIdsSnapshot = (agentConfig: Record<string, any> | null | undefined): string[] =>
  Array.from(
    new Set([
      ...(Array.isArray(agentConfig?.toolIds)
        ? agentConfig.toolIds.filter(
            (id: unknown) => typeof id === 'string' && id.trim().length > 0
          )
        : []),
      ...ALWAYS_ENABLED_TOOL_IDS,
    ])
  );

export async function initializeAgentSession(
  params: InitSessionParams,
  deps: InitSessionDeps
): Promise<InitSessionResult> {
  const initStart = performance.now();
  const {
    employeeId,
    provider,
    model,
    context,
    userInitiated,
    remotelyInitiated,
    autoApproveTools,
    remoteAuth,
  } = params;
  const { employeeManagementService, systemSettingsService, storageManager } =
    deps;

  try {
    let sessionContext: string | null = null;
    if (context !== undefined && context !== null) {
      if (typeof context !== 'string') {
        return { status: 400, body: { error: 'context must be a string' } };
      }
      const trimmed = context.trim();
      sessionContext = trimmed.length > 0 ? trimmed : null;
    }

    const normalizedRemoteAuth = normalizeRemoteAuthMetadata(remoteAuth);

    const agentFetchStart = performance.now();
    const [agentConfig, systemSettings] = await Promise.all([
      employeeManagementService
        .getAgent(employeeId, { skipProviderHydration: true })
        .catch((err: any) => {
          console.warn(`[SessionInit] Failed to resolve agent for ${employeeId}:`, err);
          return null;
        }),
      systemSettingsService.getSettings().catch(() => null),
    ]);
    perfLog(
      `[PERF] Session init agent+settings fetch: ${(performance.now() - agentFetchStart).toFixed(1)}ms`
    );

    if (!agentConfig) return { status: 404, body: { error: 'Employee profile unavailable' } };
    const resolvedAgentConfig = agentConfig;
    const resolvedAgentName =
      typeof resolvedAgentConfig?.name === 'string' && resolvedAgentConfig.name.trim().length > 0
        ? resolvedAgentConfig.name.trim()
        : null;

    const providerFromRequest = normalizeProvider(provider);
    const resolvedAgentProviderSettings = resolveAgentProviderSettings(resolvedAgentConfig);
    const providerFromAgent = normalizeProvider(
      resolvedAgentProviderSettings.chatProvider ?? undefined
    );
    const providerFromSystem = normalizeProvider(systemSettings?.providerSettings?.chatProvider);

    let normalizedProvider: Provider | undefined;
    let providerSource: 'session' | 'agent' | 'system';
    if (provider) {
      normalizedProvider = providerFromRequest;
      providerSource = 'session';
    } else if (resolvedAgentProviderSettings.chatProvider) {
      normalizedProvider = providerFromAgent;
      providerSource = 'agent';
    } else {
      normalizedProvider = providerFromSystem;
      providerSource = 'system';
    }

    if (!normalizedProvider) {
      return {
        status: 400,
        body: {
          error:
            'No provider configured. Please configure a provider in agent settings or system settings.',
        },
      };
    }

    let normalizedModel: string | null = null;
    if (model && model.trim()) {
      normalizedModel = model.trim();
    } else if (resolvedAgentProviderSettings.chatModel) {
      normalizedModel = resolvedAgentProviderSettings.chatModel;
    } else {
      normalizedModel = systemSettings?.providerSettings?.chatModel ?? null;
    }
    // An empty chat can save the requested selection before its account is resolved.
    // The send path validates it against the exact connection before starting a turn.
    if (normalizedProvider !== 'codex' || !hasCustomerModelCatalog()) {
      if (!normalizedModel || isProviderDefaultModelSelection(normalizedModel)) {
        normalizedModel = resolveProviderModelSelection(normalizedProvider, null) ?? null;
      }
      normalizedModel = normalizeCodexCompatibleModel(normalizedProvider, normalizedModel);
    }

    const toolIdsSnapshot = buildToolIdsSnapshot(resolvedAgentConfig);
    const resolvedAutoApproveTools =
      typeof autoApproveTools === 'boolean'
        ? autoApproveTools
        : resolvedAgentConfig?.enableAutopilotByDefault === true
          ? true
          : undefined;

    let requestedDirectory: string | undefined;
    let syncedProject: ReassignmentProject | undefined;
    if (params.workingDirectory !== undefined) {
      try {
        requestedDirectory = await resolveProjectDirectory(params.workingDirectory);
        syncedProject = await findSyncedProjectForDirectory(storageManager, employeeId, requestedDirectory);
      } catch (error) {
        return { status: 400, body: { error: error instanceof Error ? error.message : 'Project folder unavailable' } };
      }
    }
    const sessionId = crypto.randomUUID();
    // A session has one durable owner from creation onward. Provider execution, scoped history,
    // approvals, and native resume all resolve this same agent-owned path.
    const sessionPath = getAgentSessionPath(storageManager, employeeId, sessionId, {
      ensureParent: true,
    });
    await fs.mkdir(sessionPath, { recursive: true });

    ensureSessionTimeline(sessionPath);
    const agentFilePath = resolvedAgentConfig
      ? await persistSessionAgentSnapshot(sessionPath, resolvedAgentConfig)
      : null;

    const resolvedStartDirectory = requestedDirectory ?? resolveStartDirectory(resolvedAgentConfig?.startDirectory);

    const sessionConfigPath = path.join(sessionPath, 'session-config.json');
    const now = new Date().toISOString();
    const sessionConfig = {
      employeeId,
      providerSettings: {
        chatProvider: normalizedProvider,
        chatModel: normalizedModel,
        visionProvider: normalizedProvider,
        visionModel: normalizedModel,
      },
      providerSource,
      visionProviderSource: providerSource,
      createdAt: now,
      updatedAt: now,
      context: sessionContext,
      ...(params.purpose ? { purpose: params.purpose } : {}),
      ...(requestedDirectory ? { workingDirectorySource: 'user' } : {}),
      ...(syncedProject ? { syncedProject } : {}),
      ...(agentFilePath ? { agentFilePath } : {}),
      ...(resolvedAgentName ? { agentName: resolvedAgentName } : {}),
      hiddenUntilUserMessage: true,
      userInitiated: userInitiated === true,
      remotelyInitiated: remotelyInitiated === true,
      remoteLaunched: remotelyInitiated === true,
      ...(typeof resolvedAutoApproveTools === 'boolean'
        ? { autoApproveTools: resolvedAutoApproveTools }
        : {}),
      ...(normalizedRemoteAuth ? { remoteAuth: normalizedRemoteAuth } : {}),
      toolIds: toolIdsSnapshot,
      ...(resolvedStartDirectory
        ? {
            project: resolvedStartDirectory,
            workingDirectory: resolvedStartDirectory,
          }
        : {}),
    };

    await writeSessionConfigFile(sessionConfigPath, sessionConfig);

    perfLog(`[PERF] Session init total (cold): ${(performance.now() - initStart).toFixed(1)}ms`);
    return {
      status: 200,
      body: {
        success: true,
        sessionId,
        employeeId,
        provider: normalizedProvider,
        model: normalizedModel,
        ...(resolvedAgentName ? { agentName: resolvedAgentName } : {}),
      },
    };
  } catch (error) {
    console.error('❌ [SessionInit] Failed to initialize session:', error);
    perfLog(`[PERF] Session init total (error): ${(performance.now() - initStart).toFixed(1)}ms`);
    return {
      status: 500,
      body: {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to initialize session',
      },
    };
  }
}
