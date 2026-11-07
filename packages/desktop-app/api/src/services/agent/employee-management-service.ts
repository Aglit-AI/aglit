import { readInstalledEmployeeIdentity, writeInstalledEmployeeIdentity, assertInstalledEmployeeOwner } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveKeyBoundEmployeeScope } from '../devices/employee-device-scope';
import { managedRuntimeRegistry } from '../core/managed-runtime-data';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../user/customer-guest-local-owner';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import { isSourceDevelopmentSdkRuntime } from '../../../source-development-sdk-operator';
import { EmployeeProfileStore, normalizeEmployeeAssets, validateEmployeeProfileConfig } from '@aglit-ai/runtime-api/provider/employee-profiles';
import { assertCustomerModelSelection } from '../provider/customer-model-catalog';
import { resolveCanonicalRootAgent } from './canonical-root-agent';
import * as crypto from 'crypto';
import { Request, Response } from 'express';
import { inject, singleton } from 'tsyringe';
import type { ToolId } from '@aglit-ai/types';
import { AgentConfig, AgentToolContext, ALWAYS_ENABLED_TOOL_IDS, CallToolResult, withEmployeeVoiceDefaults, getToolSchema, normalizeProviderInput, withDefaultAgentExamplePhrases, resolveProviderModelSelection } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';
import { type ToolExecutionContext } from '../tool/tool-provider-types';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { PausedToolService, PendingApprovalEntry } from '../../runtime/desktop-approvals';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { PushNotificationService } from '../remote/push-notification-service';
import { getManagedResourcesSnapshot, getManagedWorkspaceAgent, isManagedEmployeeId } from '../workspace/workspace-service';
import type { RemoteAccessService } from '../remote/remote-access-service';
import { UserInformationService } from '../user/user-information-service';
import { type ApprovalIntentClassification } from '../voice/approval-intent-classifier';
import { DefaultAgentService } from './default-agent-service';
import { ROOT_EMPLOYEE_ID } from './system/root-agent';
import { EmployeeToolExecution } from './employee-tool-execution';
import { EmployeeToolApprovalPolicy } from './employee-tool-approval-policy';
import { EmployeeToolApprovals } from './employee-tool-approvals';
import { EmployeeToolHistory } from './employee-tool-history';
import { EmployeeNotifications } from './employee-notifications';
import { SystemSettingsServiceLike, verboseLog, managedAgentMatchesLookupId } from './employee-tool-support';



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
  const importEmployeeId =
    typeof importSource?.employeeId === 'string' ? importSource.employeeId.trim() : '';
  const importSlug = deriveManagedSlugFromImportSource(importSource?.sourceUrl);
  return buildManagedOriginKey(importSlug, importEmployeeId);
};


const getManagedOriginKeyFromManagedEntry = (entry: {
  id: string;
  agent: AgentConfig;
  source?: { slug?: string | null };
}): string | null => {
  const importSource = (entry.agent as any)?.importSource as Record<string, unknown> | undefined;
  const originalEmployeeId = typeof importSource?.employeeId === 'string' ? importSource.employeeId : '';
  return (
    buildManagedOriginKey(entry.source?.slug, originalEmployeeId) ||
    buildManagedOriginKey(entry.source?.slug, entry.id) ||
    getManagedOriginKeyFromAgent(entry.agent)
  );
};



const mergeManagedAgentWithPersistedState = (
  managedAgent: AgentConfig,
  persistedAgent: AgentConfig
): AgentConfig => {
  return {
    ...managedAgent,
    ...persistedAgent,
    id: managedAgent.id,
  };
};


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
  console.log(`[EmployeeManagement] Cleared resolved agent cache (${count} entries)`);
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
export class EmployeeManagementService {

  private readonly execution: EmployeeToolExecution;

  private readonly policy: EmployeeToolApprovalPolicy;

  private readonly approvals: EmployeeToolApprovals;

  private readonly history: EmployeeToolHistory;

  private readonly notifications: EmployeeNotifications;

  constructor(
    private toolsProviderService: ToolsProviderService | null,
    @inject('StorageManager') private storageManager: FileStorageManager,
    private toolApprovalService: PausedToolService,
    @inject('LiveStreamControllerService') liveStreamController?: LiveStreamControllerService,
    @inject('RemoteAccessService') private remoteAccessService?: RemoteAccessService,
    @inject('SystemSettingsService')
    private systemSettingsService?: SystemSettingsServiceLike,
  ) {

    const management = this;
    this.execution = new EmployeeToolExecution({
      annotateLiveStreamToolStart: (...args) => management.history.annotateLiveStreamToolStart(...args),
      applyReasonRequirementToSystemPrompt: (...args) => management.applyReasonRequirementToSystemPrompt(...args),
      applySchemaActionPresentation: (...args) => management.policy.applySchemaActionPresentation(...args),
      enrichExecuteToolsBatchPreviewArgs: (...args) => management.policy.enrichExecuteToolsBatchPreviewArgs(...args),
      enrichPendingApprovalPreviewArgs: (...args) => management.policy.enrichPendingApprovalPreviewArgs(...args),
      enrichPendingApprovalPreviewPayload: (...args) => management.policy.enrichPendingApprovalPreviewPayload(...args),
      ensureAlwaysEnabledTools: (...args) => management.ensureAlwaysEnabledTools(...args),
      extractToolReason: (...args) => management.policy.extractToolReason(...args),
      extractToolRiskScore: (...args) => management.policy.extractToolRiskScore(...args),
      formatApprovalNotificationToolArgs: (...args) => management.notifications.formatApprovalNotificationToolArgs(...args),
      getAgent: (...args) => management.getAgent(...args),
      getLiveStreamController: (...args) => management.history.getLiveStreamController(...args),
      getToolOperation: (...args) => management.policy.getToolOperation(...args),
      hydrateMissingExecuteToolsChildPreviews: (...args) => management.policy.hydrateMissingExecuteToolsChildPreviews(...args),
      hydrateRootAgentTools: (...args) => management.hydrateRootAgentTools(...args),
      inferSessionIdFromToolArgs: (...args) => management.policy.inferSessionIdFromToolArgs(...args),
      isConsumerExecuteToolsApprovalExempt: (...args) => management.policy.isConsumerExecuteToolsApprovalExempt(...args),
      isExecuteToolsWrapperAction: (...args) => management.policy.isExecuteToolsWrapperAction(...args),
      isNeverApprovalToolAction: (...args) => management.policy.isNeverApprovalToolAction(...args),
      logPendingApproval: (...args) => management.history.logPendingApproval(...args),
      logToolExecution: (...args) => management.history.logToolExecution(...args),
      logToolExecutionStart: (...args) => management.history.logToolExecutionStart(...args),
      rejectPendingTool: (...args) => management.approvals.rejectPendingTool(...args),
      reloadAgentsFromDiskIfStale: (...args) => management.reloadAgentsFromDiskIfStale(...args),
      requireToolsProviderService: (...args) => management.requireToolsProviderService(...args),
      resolveAutoExecuteSetting: (...args) => management.policy.resolveAutoExecuteSetting(...args),
      resolveIntelligentApprovalPolicyRequiresApproval: (...args) => management.policy.resolveIntelligentApprovalPolicyRequiresApproval(...args),
      resolvePendingApprovalStreamIdentity: (...args) => management.history.resolvePendingApprovalStreamIdentity(...args),
      resolveToolContextOverrides: (...args) => management.policy.resolveToolContextOverrides(...args),
      resolveToolReasonRequirement: (...args) => management.policy.resolveToolReasonRequirement(...args),
      sendToolApprovalPushNotification: (...args) => management.notifications.sendToolApprovalPushNotification(...args),
      shouldAutoApproveSessionScopedFileRead: (...args) => management.policy.shouldAutoApproveSessionScopedFileRead(...args),
      shouldHideToolExecutionFromConversation: (...args) => management.history.shouldHideToolExecutionFromConversation(...args),
      get storageManager() { return management.storageManager; },
      syncRemoteSnapshotsAfterTool: (...args) => management.history.syncRemoteSnapshotsAfterTool(...args),
      get systemSettingsService() { return management.systemSettingsService; },
      get toolApprovalService() { return management.toolApprovalService; },
      set toolApprovalService(value) { management.toolApprovalService = value; },
      toolRequiresApproval: (...args) => management.policy.toolRequiresApproval(...args),
    });
    this.policy = new EmployeeToolApprovalPolicy({
      getAgent: (...args) => management.getAgent(...args),
      isRootAgent: (...args) => management.isRootAgent(...args),
      requireToolsProviderService: (...args) => management.requireToolsProviderService(...args),
      get storageManager() { return management.storageManager; },
      get systemSettingsService() { return management.systemSettingsService; },
      get toolsProviderService() { return management.toolsProviderService; },
    });
    this.approvals = new EmployeeToolApprovals({
      logApprovedToolExecutionStart: (...args) => management.history.logApprovedToolExecutionStart(...args),
      logToolRejection: (...args) => management.history.logToolRejection(...args),
      get systemSettingsService() { return management.systemSettingsService; },
      throwIfSessionStopped: (...args) => management.execution.throwIfSessionStopped(...args),
      get toolApprovalService() { return management.toolApprovalService; },
      set toolApprovalService(value) { management.toolApprovalService = value; },
    });
    this.history = new EmployeeToolHistory({
      notifyEmailRelayPendingApproval: (...args) => management.notifications.notifyEmailRelayPendingApproval(...args),
      get remoteAccessService() { return management.remoteAccessService; },
      get storageManager() { return management.storageManager; },
      get toolApprovalService() { return management.toolApprovalService; },
      set toolApprovalService(value) { management.toolApprovalService = value; },
    });
    this.notifications = new EmployeeNotifications({
      getAgent: (...args) => management.getAgent(...args),
      get storageManager() { return management.storageManager; },
      get toolApprovalService() { return management.toolApprovalService; },
      set toolApprovalService(value) { management.toolApprovalService = value; },
    });
    this.history.liveStreamControllerService = liveStreamController ?? null;
    this.resolvePendingApprovalFromUserMessage =
      this.resolvePendingApprovalFromUserMessage.bind(this);

    // Note: initializeAsync() must be called explicitly after construction
  }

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

  private agentsReloadInFlight: Promise<void> | null = null;

  private lastAgentsReloadAt = 0;

  private userInformationService?: UserInformationService;


  public setUserInformationService(service: UserInformationService): void {
    this.userInformationService = service;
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
          '⚠️ [EmployeeManagement] Failed to apply default model from system settings:',
          error instanceof Error ? error.message : error
        );
      }
    }

    return agent;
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
    verboseLog('🔄 [EmployeeManagement] Starting initialization...');
    if (process.argv.includes('--computer-use')) {
      if (!this.remoteAccessService) throw new Error('Original native computer unavailable');
      await this.remoteAccessService.getRegisteredDeviceId();
    }
    let identity = readInstalledEmployeeIdentity(this.storageManager.userDataPath);
    // Installed Computer Use and scoped native packages need the same persistent
    // local assignment as source Dev. This creates no account session, enrollment or remote authorization.
    if (!identity && (process.argv.includes('--computer-use') || isSourceDevelopmentSdkRuntime() ||
        require('../../../../shared/desktop-environment.cjs').packagedDescriptor())) {
      if (!this.remoteAccessService) throw new Error('Original device identity unavailable');
      const deviceId = await this.remoteAccessService.getRegisteredDeviceId();
      const fingerprint = (await readRemoteDeviceIdentity(this.storageManager.userDataPath)).fingerprint;
      const defaults = DefaultAgentService.getAgentById(ROOT_EMPLOYEE_ID);
      if (!defaults) throw new Error('Installed employee defaults unavailable');
      const employeeId = crypto.randomUUID();
      // A fresh local assignment starts with current defaults, never converted history.
      const existingProfiles = await this.storageManager.get<AgentConfig[]>('agents', 'list');
      if (existingProfiles != null && !Array.isArray(existingProfiles))
        throw new Error('Existing local employee profiles are invalid');
      await this.storageManager.put('agents', 'list', [...(existingProfiles ?? []), {...defaults,id:employeeId}]);
      identity = writeInstalledEmployeeIdentity(this.storageManager.userDataPath,deviceId,fingerprint,employeeId);
    }
    await this.loadAgentsFromDisk();
    if (identity && !(await this.getInstalledEmployeeScope(identity.deviceId)))
      throw new Error('Persisted installed employee profile unavailable');
    verboseLog(
      `📂 [EmployeeManagement] After loadAgentsFromDisk: ${this.userCreatedAgents.size} user-created agents loaded`
    );
    verboseLog(
      `✅ [EmployeeManagement] Initialization complete. Persisted profiles: ${this.userCreatedAgents.size}`
    );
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
      console.warn(`🔄 [EmployeeManagement] Reloading agents from disk (${reason})`);
    }
    this.agentsReloadInFlight = this.loadAgentsFromDisk()
      .then(() => resolvedAgentCache.clear())
      .catch(error => {
        console.warn('⚠️ [EmployeeManagement] Reload from disk failed:', error);
      })
      .finally(() => {
        this.lastAgentsReloadAt = Date.now();
        this.agentsReloadInFlight = null;
      });
    await this.agentsReloadInFlight;
  }


  private resolveRootAgent(saved?: AgentConfig | null): AgentConfig | null {
    const packaged = DefaultAgentService.getAgentById(ROOT_EMPLOYEE_ID);
    if (!packaged) return null;
    const identity = readInstalledEmployeeIdentity(this.storageManager.userDataPath);
    if (identity && (!saved || saved.id !== identity.employeeId))
      throw new Error('Persisted installed employee profile unavailable');
    return { ...resolveCanonicalRootAgent(packaged, saved), id: identity?.employeeId ?? packaged.id };
  }


  /**
   * The root agent keeps its identity; saved configuration overrides defaults.
   * All other agents (including other default agents) are fully modifiable.
   */
  private isRootAgent(employeeId: string): boolean {
    const identity = readInstalledEmployeeIdentity(this.storageManager.userDataPath);
    return Boolean(identity && employeeId === identity.employeeId);
  }


  private normalizeAgentToolContext(agent: AgentConfig): AgentConfig {
    return {
      ...agent,
      toolIdToAgentSpecificToolContext: agent.toolIdToAgentSpecificToolContext || {},
    };
  }


  private async getRawAgentById(
    employeeId: string,
    options?: { skipReload?: boolean }
  ): Promise<AgentConfig | null> {
    if (employeeId === ROOT_EMPLOYEE_ID) return null;
    if (this.isRootAgent(employeeId)) {
      return this.resolveRootAgent(this.userCreatedAgents.get(employeeId));
    }
    const ephemeral = this.getEphemeralAgent(employeeId);
    if (ephemeral) {
      return this.normalizeAgentToolContext(ephemeral);
    }

    const persistedAgent = this.userCreatedAgents.get(employeeId);
    if (persistedAgent) {
      if (persistedAgent.deletedAt) {
        return null;
      }
      if (employeeId !== ROOT_EMPLOYEE_ID) {
        const managedSnapshot = await this.getManagedSnapshotSafely(`getRawAgentById:${employeeId}`);
        const managedAgent = managedSnapshot.agents.find(entry =>
          managedAgentMatchesLookupId(entry, employeeId)
        );
        if (managedAgent) {
          return this.normalizeAgentToolContext(
            mergeManagedAgentWithPersistedState(managedAgent.agent, persistedAgent)
          );
        }
      }
      return this.normalizeAgentToolContext(persistedAgent);
    }

    if (employeeId !== ROOT_EMPLOYEE_ID) {
      const managedSnapshot = await this.getManagedSnapshotSafely(`getRawAgentById:${employeeId}`);
      const managedAgent = managedSnapshot.agents.find(entry =>
        managedAgentMatchesLookupId(entry, employeeId)
      );
      if (managedAgent) {
        return this.normalizeAgentToolContext(managedAgent.agent);
      }
    }

    if (!options?.skipReload) {
      await this.reloadAgentsFromDiskIfStale(`getRawAgentById:${employeeId}`);
      return this.getRawAgentById(employeeId, { skipReload: true });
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
        `⚠️ [EmployeeManagement] Managed resources snapshot failed during ${context}; continuing without managed resources:`,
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
    // Employee records come from persisted profiles and managed installations.
    const agentMap = new Map<string, AgentConfig>();
    Array.from(this.userCreatedAgents.values()).forEach(agent => {
      if (agent.deletedAt) {
        agentMap.delete(agent.id);
      } else {
        agentMap.set(agent.id, agent);
      }
    });

    const managedOriginToEmployeeId = new Map<string, string>();
    for (const [employeeId, agent] of agentMap.entries()) {
      const managedOriginKey = getManagedOriginKeyFromAgent(agent);
      if (managedOriginKey) {
        managedOriginToEmployeeId.set(managedOriginKey, employeeId);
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
        const existingEmployeeId = managedOriginToEmployeeId.get(originKey);
        if (existingEmployeeId) {
          const existingAgent = agentMap.get(existingEmployeeId);
          if (existingAgent) {
            if (existingEmployeeId !== managedConfig.id) {
              agentMap.delete(existingEmployeeId);
            }
            agentMap.set(
              managedConfig.id,
              mergeManagedAgentWithPersistedState(managedConfig, existingAgent)
            );
            managedOriginToEmployeeId.set(originKey, managedConfig.id);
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
          managedOriginToEmployeeId.set(originKey, managedConfig.id);
        }
        continue;
      }

      agentMap.set(managedConfig.id, managedConfig);
      if (originKey) {
        managedOriginToEmployeeId.set(originKey, managedConfig.id);
      }
    }

    const identity = readInstalledEmployeeIdentity(this.storageManager.userDataPath);
    agentMap.delete(ROOT_EMPLOYEE_ID);
    if (identity) {
      const canonicalRoot = this.resolveRootAgent(this.userCreatedAgents.get(identity.employeeId));
      if (canonicalRoot) agentMap.set(identity.employeeId, canonicalRoot);
    }
    const mergedAgents = Array.from(agentMap.values()).filter(agent => !agent.deletedAt);
    if (process.env.AGLIT_AGENT_DEBUG === '1') {
      console.debug(`📋 [EmployeeManagement] After merge: ${mergedAgents.length} total agents`);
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
        `📋 [EmployeeManagement] After filtering (includeHidden=${includeHidden}): ${filteredAgents.length} visible agents`
      );
    }

    const rootAgentIndex = filteredAgents.findIndex(
      (agent: AgentConfig) => this.isRootAgent(agent.id)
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
  /** Original installation identity. Account/team authorization stays with the caller. */
  async getInstalledEmployeeScope(
    expectedDeviceId: string
  ): Promise<Readonly<{ employeeId: string; deviceId: string; deviceIdentityFingerprint: string }> | null> {
    const identity = readInstalledEmployeeIdentity(this.storageManager.userDataPath);
    if (!identity) return null;
    if (!this.remoteAccessService) throw new Error('Original device identity unavailable');
    assertInstalledEmployeeOwner(identity,
      await this.remoteAccessService.getRegisteredDeviceId(),
      (await readRemoteDeviceIdentity(this.storageManager.userDataPath)).fingerprint);
    if (!expectedDeviceId || expectedDeviceId !== identity.deviceId)
      throw new Error('Installed employee device access denied');
    const profiles = await this.storageManager.get<Array<{ id: string; deletedAt?: unknown }>>('agents', 'list');
    if (!profiles || profiles.filter(profile => profile.id === identity.employeeId && !profile.deletedAt).length !== 1)
      throw new Error('Persisted installed employee profile unavailable');
    return Object.freeze({
      employeeId: identity.employeeId,
      deviceId: identity.deviceId,
      deviceIdentityFingerprint: identity.deviceIdentityFingerprint,
    });
  }


  /** The installed employee profile owns the device's product name. */
  async getInstalledEmployee(): Promise<AgentConfig> {
    const identity = readInstalledEmployeeIdentity(this.storageManager.userDataPath);
    const installed = identity ? await this.getInstalledEmployeeScope(identity.deviceId) : null;
    if (identity && !installed) throw new Error('Persistent installed employee assignment unavailable');
    let id: string | null = installed?.employeeId ?? null;
    if (!identity && !isSourceDevelopmentSdkRuntime()) {
      const localOwner = readCustomerGuestLocalOwner(this.storageManager.userDataPath);
      if (localOwner) {
        const configured = await this.storageManager.get<{ employeeId: string }>('customer-local-guest-configuration-v1', 'agent');
        if (!matchesCustomerGuestLocalConfigurationReceipt(configured, localOwner))
          throw new Error('Installed employee assignment unavailable');
        id = configured!.employeeId;
      } else {
        const deviceId = getLocalSessionDeviceId();
        if (managedRuntimeRegistry.length > 0) {
          const installed = await resolveKeyBoundEmployeeScope(this.storageManager, deviceId);
          if (!installed) throw new Error('Installed employee assignment unavailable');
          id = installed.employeeId;
        }
      }
    }
    if (!id || id === ROOT_EMPLOYEE_ID) throw new Error('Persistent installed employee assignment unavailable');
    const employee = await this.getAgent(id, { skipProviderHydration: true });
    if (!employee?.name?.trim()) throw new Error('Installed employee profile unavailable');
    return employee;
  }


  async getAgent(
    employeeId: string,
    options?: { skipReload?: boolean; skipProviderHydration?: boolean }
  ): Promise<AgentConfig | null> {

    // Check short-lived cache first to avoid redundant hydration
    const now = Date.now();
    const cache = resolvedAgentCache;
    const useCache = !options?.skipProviderHydration;
    const cached = useCache ? cache.get(employeeId) : undefined;
    if (cached && now - cached.cachedAt < AGENT_CONFIG_CACHE_TTL_MS) {
      return cached.config;
    }

    const rawAgent = await this.getRawAgentById(employeeId, { skipReload: true });
    if (rawAgent) {
      const profile = rawAgent;
      const hydrated = await this.applyReasonRequirementToSystemPrompt(
        await this.hydrateRootAgentTools(profile, {
          skipProviderHydration: options?.skipProviderHydration,
        })
      );
      const result = this.ensureAlwaysEnabledTools(hydrated);
      if (useCache && cache === resolvedAgentCache) {
        cache.set(employeeId, { config: result, cachedAt: now });
      }
      return result;
    }

    if (!options?.skipReload) {
      await this.reloadAgentsFromDiskIfStale(`getAgent:${employeeId}`);
      return this.getAgent(employeeId, {
        skipReload: true,
        skipProviderHydration: options?.skipProviderHydration,
      });
    }

    return null;
  }


  async getManagedAgentForWorkspace(
    workspaceId: string,
    employeeId: string,
    options?: { skipProviderHydration?: boolean }
  ): Promise<AgentConfig | null> {
    const managed = await getManagedWorkspaceAgent(this.storageManager, workspaceId, employeeId);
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
      toolIdToAgentSpecificToolContext: this.normalizeNativeToolContexts(agentConfig.toolIdToAgentSpecificToolContext),
    };

    const ttl = options?.ttlMs && options.ttlMs > 0 ? options.ttlMs : undefined;
    const expiresAt = ttl ? Date.now() + ttl : undefined;

    this.ephemeralAgents.set(normalized.id, { agent: normalized, expiresAt });
    verboseLog('📦 [EmployeeManagement] Registered ephemeral agent', {
      employeeId: normalized.id,
      ttlMs: ttl || null,
    });
    return normalized;
  }


  unregisterEphemeralAgent(employeeId: string): boolean {
    const removed = this.ephemeralAgents.delete(employeeId);
    if (removed) {
      verboseLog('🧹 [EmployeeManagement] Removed ephemeral agent', { employeeId });
    }
    return removed;
  }


  private getEphemeralAgent(employeeId: string): AgentConfig | undefined {
    const entry = this.ephemeralAgents.get(employeeId);
    if (!entry) {
      return undefined;
    }

    if (entry.expiresAt && entry.expiresAt <= Date.now()) {
      this.ephemeralAgents.delete(employeeId);
      verboseLog('⌛ [EmployeeManagement] Ephemeral agent expired', { employeeId });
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
    if (!this.isRootAgent(agentWithDefaults.id)) {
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

      const firstPartyTools = tools.filter(tool => {
        const providerType =
          typeof tool.providerType === 'string' ? tool.providerType.toLowerCase() : '';
        if (providerType !== 'p1') return false;
        // Filter out remote-MCP-only tools (they should not be in agent toolIds)
        const schema = getToolSchema(tool.id);
        if (schema?.isRemoteMCPOnly) return false;
        return true;
      });

      const toolIds = Array.from(new Set(firstPartyTools.map(tool => tool.id as ToolId))).sort();

      return {
        ...agentWithDefaults,
        toolIds,
      };
    } catch (error) {
      console.warn('[EmployeeManagement] Failed to hydrate root-agent tool list:', error);
      return agentWithDefaults;
    }
  }


  private ensureAlwaysEnabledTools(agent: AgentConfig): AgentConfig {
    agent = withDefaultAgentExamplePhrases(agent);
    const contexts = this.normalizeNativeToolContexts(agent.toolIdToAgentSpecificToolContext);
    if (contexts !== agent.toolIdToAgentSpecificToolContext) {
      agent = { ...agent, toolIdToAgentSpecificToolContext: contexts };
    }

    const sourceToolIds = Array.isArray(agent.toolIds) ? [...agent.toolIds] : [];
    const toolIds = this.ensureAlwaysEnabledToolIds(sourceToolIds);
    if (toolIds.length === sourceToolIds.length && toolIds.every((id, index) => id === sourceToolIds[index])) {
      return agent;
    }

    return {
      ...agent,
      toolIds,
    };
  }


  /** Saved tool IDs are migrated without widening their existing restrictions. */
  private normalizeNativeToolContexts(
    input: AgentConfig['toolIdToAgentSpecificToolContext']
  ): NonNullable<AgentConfig['toolIdToAgentSpecificToolContext']> {
    const contexts = input ?? {};
    let normalized = contexts;
    for (const [legacy, current] of [['p1_codex_browser', 'p1_browser_use'], ['p1_codex_computer', 'p1_computer_use']]) {
      if (Object.prototype.hasOwnProperty.call(contexts, legacy) &&
          !Object.prototype.hasOwnProperty.call(contexts, current)) {
        if (normalized === contexts) normalized = { ...contexts };
        normalized[current] = contexts[legacy];
      }
    }
    return normalized;
  }

  private ensureAlwaysEnabledToolIds(toolIds?: ToolId[] | null): ToolId[] {
    const normalized = Array.isArray(toolIds)
      ? [...new Set(toolIds.map(toolId => (getToolSchema(toolId)?.replacementToolId ?? ({ p1_codex_browser: 'p1_browser_use', p1_codex_computer: 'p1_computer_use' } as Record<string, string>)[toolId] ?? toolId) as ToolId))]
          .filter(toolId => !getToolSchema(toolId)?.isRetired)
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
        '⚠️ [EmployeeManagement] Failed to resolve default provider, falling back to stored value:',
        error instanceof Error ? error.message : error
      );
      return agent;
    }
  }


  // Create a new agent configuration
  /**
   * Generate a unique agent name if there are duplicates
   * If the name exists, append "Copy" and a number (e.g. "My Agent Copy", "My Agent Copy 2")
   */
  private async generateUniqueName(name: string, ignoreCodeManagedRootName = false): Promise<string> {
    const allAgents = await this.getAllAgents(true); // Include hidden agents
    const existingNames = new Set(allAgents.filter(a => !ignoreCodeManagedRootName || !this.isRootAgent(a.id)).map(a => a.name?.toLowerCase()));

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
      await assertCustomerModelSelection(agentConfig.providerSettings?.chatProvider, agentConfig.providerSettings?.chatModel, agentConfig.providerSettings?.useModelProxy, agentConfig.providerSettings?.chatEndpointId);
    if (agentConfig.id === ROOT_EMPLOYEE_ID) {
      throw new Error('The root agent is code-managed; use its supported settings update instead.');
    }
    // Validate required name field
    if (!agentConfig.name) {
      throw new Error('Agent name is required');
    }

    // Generate unique name if there are duplicates
    const uniqueName = await this.generateUniqueName(agentConfig.name, options?.ignoreCodeManagedRootName);

    // Imported and receipt-bound IDs are preserved; new profiles get persistent UUIDs.
    const employeeId = agentConfig.id || crypto.randomUUID();
    const now = new Date().toISOString();
    const normalizedAssets = normalizeEmployeeAssets(agentConfig.assets);

    const normalizedToolIds = this.ensureAlwaysEnabledToolIds(
      Array.isArray(agentConfig.toolIds) ? (agentConfig.toolIds as ToolId[]) : []
    );

    // Persist one name-aligned Codex default; existing profiles and explicit choices are unchanged.
    const mergedProviderSettings = withEmployeeVoiceDefaults(agentConfig.name, agentConfig.providerSettings);

    const newAgent: AgentConfig = {
      ...agentConfig,
      id: employeeId,
      name: uniqueName,
      toolIds: normalizedToolIds,
      toolIdToAgentSpecificToolContext: this.normalizeNativeToolContexts(agentConfig.toolIdToAgentSpecificToolContext),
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
    verboseLog('🔧 [AGENT-MANAGEMENT] Created agent:', { employeeId, name: newAgent.name });


    return newAgent;
  }


  // Update an existing agent configuration
  async updateAgent(employeeId: string, updates: Partial<AgentConfig>, options?: { ignoreCodeManagedRootName?: boolean }): Promise<AgentConfig> {
    const existingAgent = await this.getRawAgentById(employeeId);
    if (!existingAgent) {
      throw new Error(`Agent not found: ${employeeId}`);
    }

    if (updates.providerSettings?.chatProvider !== undefined || updates.providerSettings?.chatModel !== undefined)
      await assertCustomerModelSelection(updates.providerSettings?.chatProvider ?? existingAgent.providerSettings?.chatProvider,
        updates.providerSettings?.chatModel ?? existingAgent.providerSettings?.chatModel,
        updates.providerSettings?.useModelProxy ?? existingAgent.providerSettings?.useModelProxy,
        updates.providerSettings?.chatEndpointId ?? existingAgent.providerSettings?.chatEndpointId);

    // Generate unique name if there are duplicates and name is being updated
    if (updates.name && updates.name.toLowerCase() !== existingAgent.name?.toLowerCase()) {
      const allAgents = await this.getAllAgents(true); // Include hidden agents
      const duplicateName = allAgents.find(
        a => a.id !== employeeId && (!options?.ignoreCodeManagedRootName || !this.isRootAgent(a.id)) && a.name?.toLowerCase() === updates.name?.toLowerCase()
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

    const updatedAgent: AgentConfig = {
      ...existingAgent,
      ...updates,
      id: employeeId, // Always preserve the original ID
      updatedAt: now,
      toolIds: normalizedToolIds,
      toolIdToAgentSpecificToolContext: this.normalizeNativeToolContexts(
        updates.toolIdToAgentSpecificToolContext ?? existingAgent.toolIdToAgentSpecificToolContext
      ),
      assets: normalizedAssets,
    };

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

    resolvedAgentCache.delete(employeeId);
    if (updates.name !== undefined && this.remoteAccessService) {
      const installed = await this.getInstalledEmployee();
      if (installed.id === employeeId) await this.remoteAccessService.refreshEmployeeRegistration();
    }
    verboseLog(`🔧 [AGENT-MANAGEMENT] Agent ${employeeId} updated and persisted to disk`);
    verboseLog('🔧 [AGENT-MANAGEMENT] Updated agent:', {
      employeeId,
      updates: Object.keys(updates),
    });

    return updatedAgent;
  }


  // Delete an agent configuration
  async deleteAgent(employeeId: string): Promise<boolean> {
    if (await isManagedEmployeeId(this.storageManager, employeeId)) {
      throw new Error(
        `Agent "${employeeId}" is managed by an Aglit pointer reference and cannot be deleted locally.`
      );
    }

    // root-agent cannot be deleted
    if (this.isRootAgent(employeeId)) {
      throw new Error('Cannot delete root-agent');
    }

    const deleted = await this.profiles.remove(employeeId);
    if (!deleted) throw new Error(`Cannot delete agent: ${employeeId} not found`);
    resolvedAgentCache.delete(employeeId);
    return true;
  }

  private validateAgentConfig(agentConfig: AgentConfig) {
    return validateEmployeeProfileConfig(agentConfig, this.requireToolsProviderService());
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


  public setPushNotificationService(service: PushNotificationService): void {
    return this.notifications.setPushNotificationService(service);
  }



  async executeAgentTool(req: Request, res: Response) {
    return this.execution.executeAgentTool(req, res);
  }


  /** Internal provider result observer: records what already executed, never executes a tool. */
  async recordProviderNativeToolResult(params: {
    employeeId: string;
    sessionId: string;
    sessionPath: string;
    executionId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    result: CallToolResult;
    metadata: Record<string, unknown>;
  }): Promise<void> {
    return this.history.recordProviderNativeToolResult(params);
  }


  public isToolExecutionActiveForSession(
    sessionId: string | undefined,
    toolExecutionId: string | null
  ): boolean {
    return this.execution.isToolExecutionActiveForSession(sessionId, toolExecutionId);
  }


  public cancelActiveToolExecutions(
    sessionId: string,
    reason = 'Tool execution cancelled',
    excludeToolExecutionId?: string
  ): number {
    return this.execution.cancelActiveToolExecutions(sessionId, reason, excludeToolExecutionId);
  }


  public async executeToolsChildRequiresApproval(params: {
    employeeId: string;
    sessionId?: string;
    toolName: string;
    args?: Record<string, any>;
  }): Promise<boolean> {
    return this.policy.executeToolsChildRequiresApproval(params);
  }


  /**
   * Send a push notification when a session completes
   *
   * Does NOT send notifications for:
   * - User-cancelled sessions (manually stopped by the user)
   *
   * @param employeeId - Agent identifier
   * @param agentName - Agent display name
   * @param sessionId - Session identifier
   * @param finalMessage - The canonical native final message (notification body)
   * @param initialUserMessage - The first user message in the session (for notification title)
   * @param imageUrl - Optional URL to an image to display in the notification (visual proof)
   */
  public async sendSessionCompletedPushNotification(
    employeeId: string,
    agentName: string,
    sessionId: string,
    finalMessage: string,
    initialUserMessage: string,
    imageUrl?: string,
    attentionKind: 'reply' | 'speak' = 'reply'
  ): Promise<void> {
    return this.notifications.sendSessionCompletedPushNotification(employeeId, agentName, sessionId, finalMessage, initialUserMessage, imageUrl, attentionKind);
  }


  public async sendTaskClarificationRequiredPushNotification(
    employeeId: string,
    agentName: string,
    sessionId: string,
    summary: string,
    imageUrl?: string,
    sourceEventId?: string
  ): Promise<'manager' | 'manager_failed' | undefined> {
    return this.notifications.sendTaskClarificationRequiredPushNotification(employeeId, agentName, sessionId, summary, imageUrl, sourceEventId);
  }


  public async sendTodoCompletedPushNotification(
    employeeId: string,
    agentName: string,
    sessionId: string,
    todoId: string,
    todoContent: string,
    completionSummary: string,
    imageUrl?: string,
    evidence?: { toolExecutionId?: string; toolName?: string }
  ): Promise<void> {
    return this.notifications.sendTodoCompletedPushNotification(employeeId, agentName, sessionId, todoId, todoContent, completionSummary, imageUrl, evidence);
  }


  public async sendAgentMessagePushNotification(
    employeeId: string,
    recipientName: string,
    sessionId: string,
    senderName: string,
    message: string
  ): Promise<void> {
    return this.notifications.sendAgentMessagePushNotification(employeeId, recipientName, sessionId, senderName, message);
  }


  public async sendTaskCreatedPushNotification(
    employeeId: string,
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
    return this.notifications.sendTaskCreatedPushNotification(employeeId, agentName, taskId, taskName, options);
  }


  public async sendTaskUpdatedPushNotification(
    employeeId: string,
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
    return this.notifications.sendTaskUpdatedPushNotification(employeeId, agentName, taskId, taskName, options);
  }


  public async sendTodoCancelledPushNotification(
    employeeId: string,
    agentName: string,
    sessionId: string,
    todoId: string,
    todoContent: string,
    cancelledReason: string,
    cancelledType?: string
  ): Promise<void> {
    return this.notifications.sendTodoCancelledPushNotification(employeeId, agentName, sessionId, todoId, todoContent, cancelledReason, cancelledType);
  }


  public async manageUserNotificationPreferences(
    context: ToolExecutionContext | undefined,
    preferences?: Record<string, boolean>
  ) {
    return this.notifications.manageUserNotificationPreferences(context, preferences);
  }


  async approvePendingTool(
    employeeId: string,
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
    return this.approvals.approvePendingTool(employeeId, toolExecutionId, manualActionId, decisionOptions, decisionGuard, userInputAnswers);
  }


  /**
   * Handle tool rejection when the pending approval entry is not found (e.g., after app restart).
   * This records the rejection and resolves the original waiting tool call.
   */
  async rejectPendingTool(
    employeeId: string,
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
    return this.approvals.rejectPendingTool(employeeId, toolExecutionId, reason, options);
  }


  public async rejectPendingApprovalsForSession(
    sessionId: string,
    reason: string = 'Session ended before the tool could run.'
  ): Promise<void> {
    return this.approvals.rejectPendingApprovalsForSession(sessionId, reason);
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
    return this.approvals.resolvePendingApprovalFromUserMessage(options);
  }
}

export { isConciseApprovalQuestion } from './employee-tool-execution';

export { buildApprovalRequest } from './employee-tool-support';

export { isExplicitHighRiskApprovalRequest } from './employee-tool-execution';
