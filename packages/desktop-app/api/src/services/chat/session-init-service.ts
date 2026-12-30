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
import { getLocalSessionDeviceId, writeSessionConfigFile, type StoredSquadCreationScope } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { ensureSessionTimeline } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { perfLog } from '../../utils/perf-log';
import { normalizeCodexCompatibleModel } from '../provider/codex-model-compat';
import { hasCustomerModelCatalog, readCustomerModelCatalog } from '../provider/customer-model-catalog';
import { discoverExplicitModelRoute, getModelProxyAvailabilityHint, hasUserModelConnectionBroker, isTeamPoolConnectionId, prepareSelectedUserModelConnection, resolveUserModelConnection } from '../provider/model-connection-broker';
import { AGLIT_ACCOUNT_POOL_CONNECTION_ID } from '../provider/aglit-account-pool-connection';
import { resolveProjectDirectory } from './project-directory';
import { findSyncedProjectForDirectory, type ReassignmentProject } from '../devices/task-reassignment-project';
import { folderSync } from '../devices/folder-sync-service';
import { currentModelOwner } from '../provider/user-model-connections';

export interface InitSessionDeps {
  employeeManagementService: EmployeeManagementService;
  storageManager: FileStorageManager;

  systemSettingsService: SystemSettingsService;
  pendingUserMessageService: PendingUserMessageService;
  taskService?: TaskService;
}

export type VerifiedSquadCreationScope = StoredSquadCreationScope;

export interface InitSessionParams {
  employeeId: string;
  /** Trusted backend purpose; never accepted from public request bodies. */
  purpose?: 'setup-terminal';
  /** Authenticated remote caller allowed to submit this chat's opening turn. */
  delegatedChatStarter?: string;
  provider?: string;
  model?: string;
  reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh';
  context?: string | null;
  workingDirectory?: string;
  projectOncallId?: string;
  deviceOncall?: boolean;
  userInitiated?: boolean;
  remotelyInitiated?: boolean;
  autoApproveTools?: boolean;
  remoteAuth?: SessionContext['remoteAuth'];
  squadCreationScope?: VerifiedSquadCreationScope;
}

export interface InitSessionResult {
  status: number;
  body: Record<string, any>;
}
const pendingOncallSessions = new Map<string, Promise<InitSessionResult>>();

async function initializeProjectOncall(params: InitSessionParams, deps: InitSessionDeps): Promise<InitSessionResult> {
  const { employeeId, projectOncallId, remoteAuth } = params;
  const { storageManager } = deps;
  if (typeof projectOncallId !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(projectOncallId)) {
    return { status: 400, body: { error: 'An exact registered project is required.' } };
  }

  const owner = await currentModelOwner(storageManager);
  if (remoteAuth && normalizeRemoteAuthMetadata(remoteAuth)?.userEmail !== owner.email) {
    return { status: 403, body: { error: 'Only the project source computer owner can open this Oncall chat.' } };
  }
  const sync = folderSync(storageManager);
  const { registry, record } = await sync.account.admission(projectOncallId);
  const source = registry.groups.find(group => group.id === projectOncallId)?.source;
  if (!source || source.device_id !== getLocalSessionDeviceId() ||
      record.scope.ownerId !== owner.ownerId || record.folder.role !== 'share' ||
      source.folder_id !== record.folder.id || source.device_id !== record.scope.deviceId ||
      source.employee_id !== employeeId || record.scope.employeeId !== employeeId ||
      !registry.devices.some(device => device.device_id === source.device_id && device.identity_fingerprint === source.identity_fingerprint)) {
    return { status: 409, body: { error: 'The original project folder is not registered on this computer.' } };
  }

  const workingDirectory = await resolveProjectDirectory(record.folder.path || sync.engine.locations(employeeId, record.folder.id).source);
  if ((await currentModelOwner(storageManager)).ownerId !== owner.ownerId) {
    return { status: 409, body: { error: 'The project source account changed.' } };
  }
  return openPinnedOncall(params, deps, [
    'aglit-project-oncall-v1', owner.ownerId, source.device_id, employeeId, projectOncallId,
  ], workingDirectory);
}

async function openPinnedOncall(
  { employeeId, remoteAuth }: InitSessionParams, deps: InitSessionDeps,
  identity: string[], workingDirectory?: string,
): Promise<InitSessionResult> {
  const { storageManager } = deps;
  const hash = crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  const sessionId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  const existing = pendingOncallSessions.get(sessionId);
  if (existing) return existing;

  const open = async (): Promise<InitSessionResult> => {
    const sessionPath = getAgentSessionPath(storageManager, employeeId, sessionId);
    const config = await fs.readFile(path.join(sessionPath, 'session-config.json'), 'utf8').then(
      value => JSON.parse(value),
      (error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return null; },
    );
    if (config) {
      if (config.employeeId !== employeeId || (workingDirectory !== undefined && config.workingDirectory !== workingDirectory)) {
        return { status: 409, body: { error: 'The saved Oncall chat no longer matches the original project folder.' } };
      }
      return { status: 200, body: { success: true, sessionId, employeeId, workingDirectory } };
    }
    const result = await initializeAgentSession({ employeeId, workingDirectory, userInitiated: true, autoApproveTools: false, remoteAuth }, deps, sessionId);
    return result.body.success ? { ...result, body: { ...result.body, workingDirectory, created: true } } : result;
  };
  const pending = open().finally(() => pendingOncallSessions.delete(sessionId));
  pendingOncallSessions.set(sessionId, pending);
  return pending;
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
    authModeRaw === 'email' || authModeRaw === 'user'
      ? authModeRaw
      : undefined;
  const userEmail =
    typeof record.userEmail === 'string' && record.userEmail.trim().length > 0
      ? record.userEmail.trim().toLowerCase()
      : undefined;
  const emailNotificationsEnabled = record.emailNotificationsEnabled === true;

  if (!authMode && !userEmail && !emailNotificationsEnabled) {
    return undefined;
  }

  return {
    ...(authMode ? { authMode } : {}),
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
  deps: InitSessionDeps,
  pinnedSessionId?: string,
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
    if (params.squadCreationScope && (pinnedSessionId !== undefined || params.projectOncallId !== undefined || params.deviceOncall)) {
      return { status: 400, body: { error: 'Squad scope requires a fresh chat' } };
    }
    if (params.deviceOncall) {
      const owner = await currentModelOwner(storageManager);
      const deviceId = getLocalSessionDeviceId();
      if (!deviceId || (remoteAuth && normalizeRemoteAuthMetadata(remoteAuth)?.userEmail !== owner.email)) {
        return { status: 403, body: { error: 'Only the computer owner can open this Oncall chat.' } };
      }
      return await openPinnedOncall(params, deps, ['aglit-device-oncall-v1', owner.ownerId, deviceId, employeeId]);
    }
    if (params.projectOncallId !== undefined) return await initializeProjectOncall(params, deps);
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

    if (model != null && typeof model !== 'string') {
      return { status: 400, body: { error: 'model must be a string' } };
    }
    const { reasoningEffort } = params;
    if (reasoningEffort !== undefined && !['low', 'medium', 'high', 'xhigh'].includes(reasoningEffort)) {
      return { status: 400, body: { error: 'Invalid reasoning effort' } };
    }
    const explicitModel = model?.trim();
    const useDeviceModelConnection = !params.purpose && Boolean(explicitModel && !isProviderDefaultModelSelection(explicitModel));
    let catalogConnectionId: string | undefined;
    let admittedConnectionSettings: Pick<NonNullable<SessionContext['providerSettings']>, 'useModelProxy' | 'chatEndpointId'> | undefined;
    if (useDeviceModelConnection && explicitModel) {
      try {
        const deviceSettings = systemSettings?.providerSettings;
        const useModelProxy = deviceSettings?.useModelProxy ?? true;
        const endpointId = deviceSettings?.chatEndpointId;
        const scopedCodex = provider && normalizedProvider === 'codex' && useModelProxy &&
          (!endpointId || endpointId === AGLIT_ACCOUNT_POOL_CONNECTION_ID || isTeamPoolConnectionId(endpointId) ||
            /^(?:account:[a-f0-9]{64}|local:codex(?::[a-f0-9]{24})?)$/.test(endpointId));
        await prepareSelectedUserModelConnection(storageManager, scopedCodex ? 'codex' : undefined);
        if (hasUserModelConnectionBroker()) {
          const discovery = await discoverExplicitModelRoute(storageManager, {
            model: explicitModel, provider: provider ? normalizedProvider : undefined, useModelProxy, endpointId,
          });
          const discoveredProvider = 'provider' in discovery ? normalizeProvider(discovery.provider) : undefined;
          if (!discoveredProvider) {
            const reason = 'reason' in discovery ? discovery.reason : 'unsupported_provider';
            const detail = reason === 'ambiguous_provider'
              ? `${explicitModel} is listed for multiple providers. Select a provider explicitly.`
              : `No eligible ${provider ? `${normalizedProvider} ` : ''}account on this employee serves ${explicitModel}.`;
            const hint = await getModelProxyAvailabilityHint(storageManager, explicitModel, provider ? normalizedProvider : undefined, useModelProxy);
            return {
              status: 422,
              body: { success: false, code: 'MODEL_UNAVAILABLE', model: explicitModel, reason,
                availableModels: discovery.availableModels,
                error: detail + hint + (discovery.availableModels.length ? ` Available models: ${discovery.availableModels.join(', ')}.` : '') },
            };
          }
          normalizedProvider = discoveredProvider;
          providerSource = 'session';
          try {
            const pool = 'admittedPool' in discovery ? discovery.admittedPool : undefined;
            const connection = pool ?? await resolveUserModelConnection(storageManager, normalizedProvider, useModelProxy,
              useModelProxy ? endpointId : undefined, explicitModel, true);
            catalogConnectionId = connection.routing_connection_id ?? connection.id;
            admittedConnectionSettings = { useModelProxy, ...(useModelProxy ? { chatEndpointId: connection.id } : {}) };
          } catch {
            const detail = `No eligible ${normalizedProvider} connection could be selected on this employee for ${explicitModel}.`;
            const hint = await getModelProxyAvailabilityHint(storageManager, explicitModel, normalizedProvider, useModelProxy);
            return {
              status: 422,
              body: { success: false, code: 'MODEL_UNAVAILABLE', model: explicitModel, reason: 'route_unavailable',
                availableModels: discovery.availableModels.filter(candidate => candidate !== explicitModel), error: detail + hint },
            };
          }
        }
      } catch {
        return { status: 503, body: { success: false, code: 'MODEL_UNAVAILABLE', model: explicitModel,
          reason: 'discovery_unavailable', error: 'Could not verify model eligibility on this employee.' } };
      }
    }
    let normalizedModel: string | null = null;
    if (explicitModel) {
      normalizedModel = explicitModel;
    } else if (providerFromAgent === normalizedProvider && resolvedAgentProviderSettings.chatModel) {
      normalizedModel = resolvedAgentProviderSettings.chatModel;
    } else if (providerFromSystem === normalizedProvider) {
      normalizedModel = systemSettings?.providerSettings?.chatModel ?? null;
    }
    // An empty chat can save the requested selection before its account is resolved.
    // The send path validates it against the exact connection before starting a turn.
    if (normalizedProvider !== 'codex' || !hasCustomerModelCatalog()) {
      if (!normalizedModel || isProviderDefaultModelSelection(normalizedModel)) {
        normalizedModel = resolveProviderModelSelection(normalizedProvider, null) ?? null;
      }
      if (!useDeviceModelConnection) {
        normalizedModel = normalizeCodexCompatibleModel(normalizedProvider, normalizedModel);
      }
    }

    if (useDeviceModelConnection && normalizedModel && normalizedProvider !== 'codex' && hasCustomerModelCatalog()) {
      const rejectModel = (status: number, reason: string, detail: string, availableModels: string[] = []) => ({
        status,
        body: {
          success: false,
          code: 'MODEL_UNAVAILABLE',
          provider: normalizedProvider,
          model: normalizedModel,
          reason,
          availableModels,
          error: availableModels.length ? `${detail} Available on this connection: ${availableModels.join(', ')}.` : detail,
        },
      });
      const catalog = await readCustomerModelCatalog(catalogConnectionId, normalizedModel).catch(() => null);
      if (!catalog) return rejectModel(503, 'discovery_unavailable', 'Could not verify the selected model catalog on this employee.');
      if (!catalog.models.some(entry => entry.provider === normalizedProvider && entry.id === normalizedModel)) {
        const availableModels = [...new Set(catalog.models.map(entry => entry.id))].sort();
        return rejectModel(422, 'model_unavailable', `${normalizedModel} is not listed for ${normalizedProvider} on the selected connection.`, availableModels);
      }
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
    const sessionId = params.squadCreationScope?.sessionId ?? pinnedSessionId ?? crypto.randomUUID();
    // A session has one durable owner from creation onward. Provider execution, scoped history,
    // approvals, and native resume all resolve this same agent-owned path.
    const sessionPath = getAgentSessionPath(storageManager, employeeId, sessionId, {
      ensureParent: true,
    });
    try {
      await fs.mkdir(sessionPath, { recursive: !params.squadCreationScope });
    } catch (error) {
      if (params.squadCreationScope && (error as NodeJS.ErrnoException)?.code === 'EEXIST') {
        return { status: 409, body: { error: 'Squad chat already initialized' } };
      }
      throw error;
    }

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
        ...admittedConnectionSettings,
        ...(reasoningEffort ? { reasoningEffort } : {}),
      },
      ...(reasoningEffort ? { reasoningEffortOverride: reasoningEffort } : {}),
      providerSource,
      ...(useDeviceModelConnection ? { modelConnectionSource: 'device' as const } : {}),
      createdAt: now,
      updatedAt: now,
      context: sessionContext,
      ...(params.purpose ? { purpose: params.purpose } : {}),
      ...(params.delegatedChatStarter ? { delegatedChatStarter: params.delegatedChatStarter } : {}),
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

    await writeSessionConfigFile(sessionConfigPath, sessionConfig, params.squadCreationScope);

    perfLog(`[PERF] Session init total (cold): ${(performance.now() - initStart).toFixed(1)}ms`);
    return {
      status: 200,
      body: {
        success: true,
        sessionId,
        employeeId,
        provider: normalizedProvider,
        model: normalizedModel,
        ...(reasoningEffort ? { reasoningEffort } : {}),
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
