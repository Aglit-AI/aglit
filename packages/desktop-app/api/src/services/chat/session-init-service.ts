import * as crypto from 'crypto';
import { Dirent, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ALWAYS_ENABLED_TOOL_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
  ROOT_AGENT_ID,
  resolveProviderModelSelection,
  type Provider,
  type SessionContext,
} from '@aglit-ai/types';

import type { AgentManagementService } from '../agent/agent-management-service';
import type { AgentLearningService } from '../agent/agent-learning-service';
import { resolveAgentProviderSettings } from '../agent/agent-provider-settings';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { WarmSessionManager } from '../core/warm-session-manager';
import type { TerminalProfileService } from '../profile/terminal-profile-service';
import type { SystemSettingsService } from '../system-settings-service';
import type { PendingUserMessageService } from './pending-user-message-service';
import { persistSessionAgentSnapshot } from './session-agent-snapshot';
import { writeSessionConfigFile } from './session-config-utils';
import { ensureSessionTimeline } from './session-timeline-log';
import { perfLog } from '../../utils/perf-log';
import { normalizeCodexCompatibleModel } from '../provider/codex-model-compat';

export function clearPrewarmSessionCache(_sessionId?: string): void {}

export interface InitSessionDeps {
  agentManagementService: AgentManagementService;
  storageManager: FileStorageManager;
  warmSessionManager: WarmSessionManager;
  systemSettingsService: SystemSettingsService;
  pendingUserMessageService: PendingUserMessageService;
  agentLearningService: AgentLearningService;
  terminalProfileService?: TerminalProfileService;
}

export interface InitSessionParams {
  agentId: string;
  provider?: string;
  model?: string;
  context?: string | null;
  workspaceId?: string | null;
  userInitiated?: boolean;
  remotelyInitiated?: boolean;
  hiddenUntilUserMessage?: boolean;
  awaitingUserMessage?: boolean;
  autoApproveTools?: boolean;
  remoteAuth?: SessionContext['remoteAuth'];
}

export interface InitSessionResult {
  status: number;
  body: Record<string, any>;
}

const REMOTE_DESKTOP_SESSION_CONTEXT = 'remote-desktop';
const WARM_SESSION_RESERVATION_TIMEOUT_MS = 2500;

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => T
): Promise<T> => {
  let timeoutHandle: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>(resolve => {
        timeoutHandle = setTimeout(() => resolve(onTimeout()), timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
};

const normalizeProvider = (provider: string | undefined): Provider | undefined => {
  if (!provider) return undefined;
  const normalized = provider.toLowerCase();
  if (normalized === 'aglit') return 'aglit';
  if (normalized === 'anthropic' || normalized === 'claude') return 'claude';
  if (normalized === 'openai' || normalized === 'codex') return 'codex';
  if (normalized === 'google' || normalized === 'gemini') return 'gemini';
  if (normalized === 'qwen' || normalized === 'tongyi' || normalized === 'alibaba') return 'qwen';
  if (
    normalized === 'copilot' ||
    normalized === 'github' ||
    normalized === 'githubcopilot' ||
    normalized === 'github-copilot'
  ) {
    return 'copilot';
  }
  if (normalized === 'ollama') return 'ollama';
  if (normalized === 'mock') return 'mock';
  if (normalized === 'custom') return 'custom';
  return undefined;
};

const getDefaultRootAgent = (): any => {
  try {
    const { DefaultAgentService } = require('../agent/default-agent-service') as {
      DefaultAgentService: { getAgentById: (agentId: string) => any };
    };
    return DefaultAgentService.getAgentById(ROOT_AGENT_ID);
  } catch {
    return null;
  }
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

const resolveAgentTerminalProfileId = async (
  agentConfig: Record<string, any> | null | undefined,
  terminalProfileService?: TerminalProfileService
): Promise<string | null> => {
  const explicitTerminalProfileId =
    typeof agentConfig?.securityConfig?.terminalProfileId === 'string' &&
    agentConfig.securityConfig.terminalProfileId.trim().length > 0
      ? agentConfig.securityConfig.terminalProfileId.trim()
      : typeof agentConfig?.security?.terminalProfileId === 'string' &&
          agentConfig.security.terminalProfileId.trim().length > 0
        ? agentConfig.security.terminalProfileId.trim()
        : null;

  if (explicitTerminalProfileId) {
    return explicitTerminalProfileId;
  }

  const agentToolIds = Array.isArray(agentConfig?.toolIds) ? agentConfig.toolIds : [];
  if (!agentToolIds.includes('p1_terminal') || !terminalProfileService) {
    return null;
  }

  try {
    const profiles = await terminalProfileService.listProfiles();
    const noSandboxProfile = profiles.find(
      profile => profile.id === DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX
    );
    const activeProfile = profiles.find(profile => profile.isActive);
    return noSandboxProfile?.id || activeProfile?.id || profiles[0]?.id || null;
  } catch {
    return null;
  }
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

  if (!authMode && !apiKeyId && !apiKeyName && !apiKeyHint && !userEmail) {
    return undefined;
  }

  return {
    ...(authMode ? { authMode } : {}),
    ...(apiKeyId ? { apiKeyId } : {}),
    ...(apiKeyName ? { apiKeyName } : {}),
    ...(apiKeyHint ? { apiKeyHint } : {}),
    ...(userEmail ? { userEmail } : {}),
  };
};

type ReusableRemoteDesktopSession = {
  sessionId: string;
  provider: Provider | undefined;
  model: string | null;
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

const areToolSnapshotsEqual = (left: unknown, right: string[]): boolean => {
  if (!Array.isArray(left)) {
    return right.length === 0;
  }
  const normalizedLeft = left.filter(
    (id: unknown): id is string => typeof id === 'string' && id.trim().length > 0
  );
  if (normalizedLeft.length !== right.length) {
    return false;
  }
  const leftSet = new Set(normalizedLeft);
  return right.every(id => leftSet.has(id));
};

const findReusableRemoteDesktopSession = async (
  storageManager: FileStorageManager,
  agentId: string,
  workspaceId: string,
  options?: {
    expectedToolIds?: string[];
    autoApproveTools?: boolean;
  }
): Promise<ReusableRemoteDesktopSession | null> => {
  const sessionsRoot = storageManager.getFullFilePath(['agents', agentId, 'sessions'], {
    ensureParent: false,
  });

  let sessionEntries: Dirent[] = [];
  try {
    sessionEntries = await fs.readdir(sessionsRoot, { withFileTypes: true });
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return null;
    }
    throw error;
  }

  let newestMatch:
    | (ReusableRemoteDesktopSession & {
        sortTimestamp: number;
        configPath: string;
        sessionConfig: Record<string, any>;
      })
    | null = null;

  for (const entry of sessionEntries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const sessionId = entry.name.trim();
    if (!sessionId) {
      continue;
    }

    const configPath = path.join(sessionsRoot, sessionId, 'session-config.json');
    let sessionConfig: Record<string, any> | null = null;
    try {
      const rawConfig = await fs.readFile(configPath, 'utf-8');
      sessionConfig = JSON.parse(rawConfig) as Record<string, any>;
    } catch {
      continue;
    }

    if (sessionConfig?.workspaceId !== workspaceId) {
      continue;
    }
    if (sessionConfig?.context !== REMOTE_DESKTOP_SESSION_CONTEXT) {
      continue;
    }
    if (sessionConfig?.remotelyInitiated !== true) {
      continue;
    }

    const updatedAtTimestamp = Date.parse(
      typeof sessionConfig.updatedAt === 'string' ? sessionConfig.updatedAt : ''
    );
    const createdAtTimestamp = Date.parse(
      typeof sessionConfig.createdAt === 'string' ? sessionConfig.createdAt : ''
    );
    const sortTimestamp = Number.isFinite(updatedAtTimestamp)
      ? updatedAtTimestamp
      : Number.isFinite(createdAtTimestamp)
        ? createdAtTimestamp
        : 0;

    const provider = normalizeProvider(sessionConfig?.providerSettings?.chatProvider);
    const model =
      typeof sessionConfig?.providerSettings?.chatModel === 'string' &&
      sessionConfig.providerSettings.chatModel.trim().length > 0
        ? sessionConfig.providerSettings.chatModel.trim()
        : null;

    if (!newestMatch || sortTimestamp >= newestMatch.sortTimestamp) {
      newestMatch = {
        sessionId,
        provider,
        model,
        sortTimestamp,
        configPath,
        sessionConfig,
      };
    }
  }

  if (!newestMatch) {
    return null;
  }

  const expectedToolIds = options?.expectedToolIds ?? [];
  const refreshedConfig = { ...newestMatch.sessionConfig };
  let changed = false;

  if (
    expectedToolIds.length > 0 &&
    !areToolSnapshotsEqual(refreshedConfig.toolIds, expectedToolIds)
  ) {
    refreshedConfig.toolIds = expectedToolIds;
    changed = true;
  }

  if (
    typeof options?.autoApproveTools === 'boolean' &&
    refreshedConfig.autoApproveTools !== options.autoApproveTools
  ) {
    refreshedConfig.autoApproveTools = options.autoApproveTools;
    changed = true;
  }

  if (changed) {
    refreshedConfig.updatedAt = new Date().toISOString();
    try {
      await writeSessionConfigFile(newestMatch.configPath, refreshedConfig);
    } catch (error) {
      console.warn('[SessionInit] Failed to refresh reusable remote desktop session config:', {
        agentId,
        sessionId: newestMatch.sessionId,
        error,
      });
    }
  }

  return {
    sessionId: newestMatch.sessionId,
    provider: newestMatch.provider,
    model: newestMatch.model,
  };
};

export async function initializeAgentSession(
  params: InitSessionParams,
  deps: InitSessionDeps
): Promise<InitSessionResult> {
  const initStart = performance.now();
  const {
    agentId,
    provider,
    model,
    context,
    workspaceId,
    userInitiated,
    remotelyInitiated,
    hiddenUntilUserMessage,
    awaitingUserMessage,
    autoApproveTools,
    remoteAuth,
  } = params;
  const { agentManagementService, systemSettingsService, storageManager, warmSessionManager } =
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

    let normalizedAglitReferenceId: string | null = null;
    if (workspaceId !== undefined && workspaceId !== null) {
      if (typeof workspaceId !== 'string') {
        return { status: 400, body: { error: 'workspaceId must be a string' } };
      }
      const trimmedReferenceId = workspaceId.trim();
      normalizedAglitReferenceId = trimmedReferenceId.length > 0 ? trimmedReferenceId : null;
    }
    const normalizedRemoteAuth = normalizeRemoteAuthMetadata(remoteAuth);
    const normalizedContext = sessionContext?.trim() || null;

    const agentFetchStart = performance.now();
    const [agentConfig, systemSettings] = await Promise.all([
      agentManagementService
        .getAgent(agentId, { skipProviderHydration: true })
        .catch((err: any) => {
          console.warn(`[SessionInit] Failed to resolve agent for ${agentId}:`, err);
          return agentId === ROOT_AGENT_ID ? getDefaultRootAgent() : null;
        }),
      systemSettingsService.getSettings().catch(() => null),
    ]);
    perfLog(
      `[PERF] Session init agent+settings fetch: ${(performance.now() - agentFetchStart).toFixed(1)}ms`
    );

    const resolvedAgentConfig =
      agentConfig ?? (agentId === ROOT_AGENT_ID ? getDefaultRootAgent() : null);
    let agentVersion: number | null = resolvedAgentConfig?.version ?? null;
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
    if (!normalizedModel && normalizedProvider) {
      normalizedModel = resolveProviderModelSelection(normalizedProvider, null) ?? null;
    }
    normalizedModel = normalizeCodexCompatibleModel(normalizedProvider, normalizedModel);

    const toolIdsSnapshot = buildToolIdsSnapshot(resolvedAgentConfig);
    const resolvedAutoApproveTools =
      typeof autoApproveTools === 'boolean'
        ? autoApproveTools
        : resolvedAgentConfig?.enableAutopilotByDefault === true
          ? true
          : undefined;

    let warmRecord: any = null;
    if (!normalizedAglitReferenceId) {
      try {
        const reservationStart = performance.now();
        warmRecord = await withTimeout(
          warmSessionManager.reserveWarmSession(
            agentId,
            normalizedProvider,
            normalizedModel,
            providerSource,
            agentVersion,
            sessionContext
          ),
          WARM_SESSION_RESERVATION_TIMEOUT_MS,
          () => {
            console.warn(
              '[SessionInit] Warm session reservation timed out; falling back to cold session',
              {
                agentId,
                timeoutMs: WARM_SESSION_RESERVATION_TIMEOUT_MS,
              }
            );
            return null;
          }
        );
        perfLog(
          `[PERF] Session init warm reservation: ${(performance.now() - reservationStart).toFixed(1)}ms`
        );
      } catch {
        // Warm session reservation failed, will fall back to cold start.
      }
    }

    if (
      normalizedAglitReferenceId &&
      remotelyInitiated === true &&
      normalizedContext === REMOTE_DESKTOP_SESSION_CONTEXT
    ) {
      const reusableRemoteDesktopSession = await findReusableRemoteDesktopSession(
        storageManager,
        agentId,
        normalizedAglitReferenceId,
        {
          expectedToolIds: toolIdsSnapshot,
          autoApproveTools: resolvedAutoApproveTools,
        }
      );
      if (reusableRemoteDesktopSession) {
        perfLog(
          `[PERF] Session init total (remote-desktop-reuse): ${(performance.now() - initStart).toFixed(1)}ms`
        );
        return {
          status: 200,
          body: {
            success: true,
            sessionId: reusableRemoteDesktopSession.sessionId,
            agentId,
            provider: reusableRemoteDesktopSession.provider ?? normalizedProvider,
            model: reusableRemoteDesktopSession.model ?? normalizedModel,
            agentVersion,
          },
        };
      }
    }

    if (warmRecord) {
      if (warmRecord.agentVersion !== undefined) {
        agentVersion = warmRecord.agentVersion ?? null;
      }
      perfLog(`[PERF] Session init total (warm): ${(performance.now() - initStart).toFixed(1)}ms`);
      return {
        status: 200,
        body: {
          success: true,
          sessionId: warmRecord.sessionId,
          agentId,
          provider: warmRecord.lastProvider ?? normalizedProvider,
          model: warmRecord.lastModel ?? normalizedModel,
          agentVersion,
        },
      };
    }

    const sessionId = crypto.randomUUID();
    const sessionPath = storageManager.getFullFilePath(['agents', agentId, 'sessions', sessionId]);
    await fs.mkdir(sessionPath, { recursive: true });

    ensureSessionTimeline(sessionPath);
    const agentFilePath = resolvedAgentConfig
      ? await persistSessionAgentSnapshot(sessionPath, resolvedAgentConfig)
      : null;

    const resolvedStartDirectory = resolveStartDirectory(resolvedAgentConfig?.startDirectory);
    const resolvedTerminalProfileId = await resolveAgentTerminalProfileId(
      resolvedAgentConfig,
      deps.terminalProfileService
    );

    const sessionConfigPath = path.join(sessionPath, 'session-config.json');
    const now = new Date().toISOString();
    const sessionConfig = {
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
      ...(agentFilePath ? { agentFilePath } : {}),
      ...(resolvedAgentName ? { agentName: resolvedAgentName } : {}),
      ...(normalizedAglitReferenceId ? { workspaceId: normalizedAglitReferenceId } : {}),
      userInitiated: userInitiated === true,
      remotelyInitiated: remotelyInitiated === true,
      remoteLaunched: remotelyInitiated === true,
      ...(hiddenUntilUserMessage === true ? { hiddenUntilUserMessage: true } : {}),
      ...(awaitingUserMessage === true ? { awaitingUserMessage: true } : {}),
      ...(typeof resolvedAutoApproveTools === 'boolean'
        ? { autoApproveTools: resolvedAutoApproveTools }
        : {}),
      ...(normalizedRemoteAuth ? { remoteAuth: normalizedRemoteAuth } : {}),
      toolIds: toolIdsSnapshot,
      ...(resolvedTerminalProfileId
        ? {
            profiles: {
              terminalProfileId: resolvedTerminalProfileId,
            },
          }
        : {}),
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
        agentId,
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
