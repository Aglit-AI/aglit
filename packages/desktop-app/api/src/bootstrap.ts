/**
 * bootstrap.ts
 *
 * Centralized service initialization for the API server.
 * This module can run independently of Electron, enabling Vite HMR for the backend.
 */

// Filter console logs based on AGLIT_LOG_LEVEL (must be first import)
import './utils/console-log-filter';

import 'reflect-metadata';
import { container } from 'tsyringe';

// Fix Python venv configs for cross-platform compatibility (macOS venvs on Windows, etc.)

// Service imports - using correct paths from index.ts
import { ApiKeyService } from './services/auth/api-key-service';
import { OAuthManager } from './services/tool/auth/oauth-manager';
import { FacebookOAuthProvider } from './services/tool/auth/facebook-oauth-provider';
import { LinkedInOAuthProvider } from './services/tool/auth/linkedin-oauth-provider';
import { MicrosoftOAuthProvider } from './services/tool/auth/microsoft-oauth-provider';
import { OAuthCredentialService } from './services/remote/oauth-credential-service';
import { DynamicClientRegistry } from './services/remote/dynamic-client-registry';
import { ApiKeyOAuthProvider } from './services/auth/api-key-oauth-provider';

import { FileStorageManager } from './services/core/file-storage-manager';
import { SessionManager } from './services/core/session-manager';
import { BrowserProfileService } from './services/profile/browser-profile-service';
import { TerminalProfileService } from './services/profile/terminal-profile-service';
import { DesktopAppProfileService } from './services/profile/desktop-app-profile-service';
import { SystemSettingsService } from './services/system-settings-service';
import { DesktopService } from './services/core/desktop-automation-service';
import { BrowserService } from './services/core/browser/browser-automation-service';
import { ChromeExtensionService } from './services/core/browser/chrome-extension-service';
import { BrowserProvider } from './services/tool/first-party-providers/browser/browser-provider';
import { WindowRecordingService } from './services/core/window';
import { TerminalService } from './services/core/terminal/terminal-automation-service';
import { ContainerBackendManager } from './services/core/container-service';
import { WarmSessionManager } from './services/core/warm-session-manager';
import { DesktopAppSecurityService } from './services/core/desktop/desktop-app-security-service';

import { ChatHistoryService } from './services/chat/chat-history-service';
import { ConversationSearchService } from './services/chat/conversation-search-service';

import { AgentManagementService } from './services/agent/agent-management-service';
import { EvaluationStorageService } from './services/agent/evaluation-storage-service';
import { PdfConversionService } from './services/asset/pdf-conversion-service';
import { isManagedAgentId } from './services/workspace/workspace-service';

import { LiveStreamEventStore } from './services/live-stream/live-stream-event-store';
import { StreamStateRepository } from './services/live-stream/stream-state-repository';
import { LiveStreamControllerService } from './services/live-stream/live-stream-controller-service';

import { PausedToolService } from './services/agent/paused-tool-service';
import { TaskEmailApprovalNotifier } from './services/agent/tool-approval-notifier';
import { ToolsProviderService } from './services/tool/tools-provider-service';
import { ToolMetricsService } from './services/tool/tool-metrics-service';
import { LocalToolsProviderService } from './services/tool/local-tools-provider-service';
import { AgentSyncService } from './services/default/agent-sync-service';

import { ProviderProcessManagerService } from './services/provider/provider-process-manager-service';

import { RemoteAccessService } from './services/remote/remote-access-service';
import { RemoteSessionService } from './services/remote/remote-session-service';
import { RSAKeyManagerService } from './services/remote/rsa-key-manager-service';

import { UserInformationService } from './services/user/user-information-service';
import { PushNotificationService } from './services/remote/push-notification-service';
import { SubscriptionProxyService as SubscriptionService } from './services/subscription/subscription-proxy-service';

import { DefaultConfigurationService } from './services/default-configuration-service';
import { BugReportService } from './services/bug/bug-report-service';
import { TaskService } from './services/task/task-service';
import { TaskSchedulerService } from './services/task/task-scheduler-service';
import { TaskSlackSocketModeService } from './services/task/task-slack-socket-mode-service';
import { WorkspaceStartStreamHeartbeatService } from './services/workspace/workspace-start-stream-heartbeat-service';
import { SemanticMatchingService } from './services/tool/semantic-matching-service';
import {
  prewarmRandomPhotoRailAssets,
  prewarmRandomPhotoSampler,
} from './services/tool/first-party-providers/app/shared/random-photo-sampler';

export interface BootstrapOptions {
  /**
   * URL for the Electron bridge server (for calling Electron-only APIs)
   * If not provided, Electron features will be stubbed/disabled
   */
  electronBridgeUrl?: string;

  /**
   * Skip warmup tasks (tool cache, TTS, STT) for faster startup
   */
  skipWarmup?: boolean;

  /**
   * Callback when services are ready
   */
  onReady?: () => void;
}

export interface BootstrapResult {
  storageManager: FileStorageManager;
  sessionManager: SessionManager;
  agentManagementService: AgentManagementService;
  toolsProviderService: ToolsProviderService;
  systemSettingsService: SystemSettingsService;
  remoteAccessService: RemoteAccessService;
  oauthManager: OAuthManager;
  terminalService: TerminalService;
  browserService: BrowserService;
  chromeExtensionService: ChromeExtensionService;
  desktopService: DesktopService;
  liveStreamControllerService: LiveStreamControllerService;
  chatHistoryService: ChatHistoryService;
  conversationSearchService: ConversationSearchService;
  userInformationService: UserInformationService;
  pushNotificationService: PushNotificationService;
  providerProcessManager: ProviderProcessManagerService;
  toolMetricsService: ToolMetricsService;
  desktopCapturerService: WindowRecordingService;
  taskService: TaskService;
  taskScheduler: TaskSchedulerService;
  taskSlackSocketModeService: TaskSlackSocketModeService;
}

let bootstrapResult: BootstrapResult | null = null;
let isInitialized = false;

/**
 * Initialize all API services.
 * This function is idempotent - calling it multiple times returns the same result.
 */
export async function bootstrapServices(options: BootstrapOptions = {}): Promise<BootstrapResult> {
  if (isInitialized && bootstrapResult) {
    console.log('[Bootstrap] Services already initialized, returning cached result');
    return bootstrapResult;
  }

  console.log('[Bootstrap] Initializing services...');
  const startTime = Date.now();

  // Initialize default configurations
  DefaultConfigurationService.initializeDefaults();

  // Create and register StorageManager first (required by all other services)
  const storageManager = new FileStorageManager();
  container.registerInstance('StorageManager', storageManager);
  container.registerInstance('StorageInterface', storageManager);
  container.registerInstance('FileStorageManager', storageManager);
  console.log('[Bootstrap] StorageManager registered');

  // Initialize SessionManager
  const sessionManager = container.resolve<SessionManager>(SessionManager);
  container.registerInstance('SessionManager', sessionManager);

  // Initialize live stream services before container/session backends. Several backends depend on
  // DesktopService, which resolves the live-stream controller during construction.
  const liveStreamEventStore = container.resolve(LiveStreamEventStore);
  if (!container.isRegistered(LiveStreamEventStore)) {
    container.registerInstance(LiveStreamEventStore, liveStreamEventStore);
  }

  const liveStreamStateService = new StreamStateRepository(storageManager);
  container.registerInstance('StreamStateRepository', liveStreamStateService);
  container.registerInstance(StreamStateRepository, liveStreamStateService);

  const liveStreamControllerService = new LiveStreamControllerService(
    liveStreamStateService,
    liveStreamEventStore,
    storageManager
  );
  container.registerInstance('LiveStreamControllerService', liveStreamControllerService);
  container.registerInstance(LiveStreamControllerService, liveStreamControllerService);

  // Initialize container and warm session managers
  const containerBackendManager = container.resolve(ContainerBackendManager);
  container.registerInstance('ContainerBackendManager', containerBackendManager);
  const warmSessionManager = container.resolve(WarmSessionManager);
  container.registerInstance('WarmSessionManager', warmSessionManager);

  // Initialize chat services
  const chatHistoryService = container.resolve<ChatHistoryService>(ChatHistoryService);
  container.registerInstance('SessionService', chatHistoryService);
  container.registerInstance('ChatHistoryService', chatHistoryService);

  const conversationSearchService =
    container.resolve<ConversationSearchService>(ConversationSearchService);
  container.registerInstance('ConversationSearchService', conversationSearchService);

  // Initialize profile services
  const browserProfileService = container.resolve<BrowserProfileService>(BrowserProfileService);
  container.registerInstance('BrowserProfileService', browserProfileService);

  // Initialize desktop services
  const desktopService = new DesktopService(storageManager, liveStreamControllerService);
  container.registerInstance('DesktopService', desktopService);
  container.registerInstance(DesktopService, desktopService);

  const browserService = container.resolve<BrowserService>(BrowserService);
  container.registerInstance('BrowserService', browserService);
  const chromeExtensionService = container.resolve<ChromeExtensionService>(ChromeExtensionService);
  container.registerInstance('ChromeExtensionService', chromeExtensionService);

  const desktopAppProfileService =
    container.resolve<DesktopAppProfileService>(DesktopAppProfileService);
  container.registerInstance('DesktopAppProfileService', desktopAppProfileService);

  const desktopCapturerService = container.resolve<WindowRecordingService>(WindowRecordingService);
  container.registerInstance('WindowRecordingService', desktopCapturerService);

  // ScreenCaptureKit is effectively a shared machine resource. Eagerly warming
  // it in packaged prod and local dev at the same time can wedge both runtimes
  // on constrained managed Macs. Capture remains lazy by default; explicit
  // performance experiments can opt back into the old startup warmup.
  if (process.env.AGLIT_WARM_SCREEN_CAPTURE_HELPER === '1') {
    desktopCapturerService.warmScreenshotWorker();
  }

  // Initialize auth services
  const apiKeyService = container.resolve<ApiKeyService>(ApiKeyService);
  container.registerInstance('ApiKeyService', apiKeyService);

  const oauthManager = container.resolve<OAuthManager>(OAuthManager);
  const terminalProfileService = container.resolve<TerminalProfileService>(TerminalProfileService);

  // Initialize terminal support services
  const { TerminalSecurityService } =
    await import('./services/core/terminal/terminal-security-service');
  const { TerminalBacklogService } =
    await import('./services/core/terminal/terminal-backlog-service');
  const terminalSecurityService =
    container.resolve<InstanceType<typeof TerminalSecurityService>>(TerminalSecurityService);
  const terminalBacklogService =
    container.resolve<InstanceType<typeof TerminalBacklogService>>(TerminalBacklogService);
  container.registerInstance('TerminalSecurityService', terminalSecurityService);
  container.registerInstance('TerminalBacklogService', terminalBacklogService);

  const terminalService = container.resolve<TerminalService>(TerminalService);
  const systemSettingsService = container.resolve<SystemSettingsService>(SystemSettingsService);

  container.registerInstance('OAuthManager', oauthManager);
  // Register local tool OAuth providers.
  try {
    const facebookOAuthProvider = new FacebookOAuthProvider();
    oauthManager.registerProvider(facebookOAuthProvider);
    if (facebookOAuthProvider.isConfigured()) {
      console.log('[Bootstrap] Registered Facebook OAuth provider for tools');
    } else {
      console.log(
        '[Bootstrap] Registered Facebook OAuth provider in setup-required mode (missing app id)'
      );
    }
  } catch (error) {
    console.warn('[Bootstrap] Failed to initialize Facebook OAuth provider:', error);
  }
  try {
    const linkedInOAuthProvider = new LinkedInOAuthProvider();
    oauthManager.registerProvider(linkedInOAuthProvider);
    if (linkedInOAuthProvider.isConfigured()) {
      console.log('[Bootstrap] Registered LinkedIn OAuth provider for tools');
    } else {
      console.log(
        '[Bootstrap] Registered LinkedIn OAuth provider in setup-required mode (missing client id or client secret)'
      );
    }
  } catch (error) {
    console.warn('[Bootstrap] Failed to initialize LinkedIn OAuth provider:', error);
  }
  try {
    const microsoftOAuthProvider = new MicrosoftOAuthProvider();
    oauthManager.registerProvider(microsoftOAuthProvider);
    if (microsoftOAuthProvider.isConfigured()) {
      console.log('[Bootstrap] Registered Microsoft OAuth provider for tools');
    } else {
      console.log(
        '[Bootstrap] Registered Microsoft OAuth provider in setup-required mode (missing client id or client secret)'
      );
    }
  } catch (error) {
    console.warn('[Bootstrap] Failed to initialize Microsoft OAuth provider:', error);
  }
  container.registerInstance('TerminalProfileService', terminalProfileService);
  container.registerInstance('TerminalService', terminalService);
  container.registerInstance('SystemSettingsService', systemSettingsService);
  container.registerInstance(SystemSettingsService, systemSettingsService);

  // Stamp install date on first ever launch
  await systemSettingsService.ensureInstalledAt();

  // Initialize browser provider
  const browserProvider = container.resolve<BrowserProvider>(BrowserProvider);
  container.registerInstance('BrowserProvider', browserProvider);

  // Initialize tool approval service
  const toolApprovalService = new PausedToolService(
    storageManager,
    new TaskEmailApprovalNotifier()
  );
  container.registerInstance('PausedToolService', toolApprovalService);
  container.registerInstance(PausedToolService, toolApprovalService);

  // Initialize dynamic client registry
  const dynamicClientRegistry = container.resolve<DynamicClientRegistry>(DynamicClientRegistry);
  container.registerInstance('DynamicClientRegistry', dynamicClientRegistry);

  // Initialize OAuth provider
  const oauthProvider = new ApiKeyOAuthProvider(
    apiKeyService,
    dynamicClientRegistry,
    storageManager
  );
  await oauthProvider.initialize();
  container.registerInstance('ApiKeyOAuthProvider', oauthProvider);

  // Initialize remote access services
  const remoteAccessService = container.resolve<RemoteAccessService>(RemoteAccessService);
  container.registerInstance('RemoteAccessService', remoteAccessService);

  const remoteSessionService = container.resolve(RemoteSessionService);
  container.registerInstance('RemoteSessionService', remoteSessionService);
  container.registerInstance(RemoteSessionService, remoteSessionService);

  // Register services needed by local/first-party tool providers BEFORE they are resolved.
  const desktopAppSecurityService =
    container.resolve<DesktopAppSecurityService>(DesktopAppSecurityService);
  container.registerInstance('DesktopAppSecurityService', desktopAppSecurityService);
  container.registerInstance(DesktopAppSecurityService, desktopAppSecurityService);

  const localToolsProviderService =
    container.resolve<LocalToolsProviderService>(LocalToolsProviderService);
  container.registerInstance('LocalToolsProviderService', localToolsProviderService);
  container.registerInstance(LocalToolsProviderService, localToolsProviderService);

  // Initialize agent management service
  const agentManagementService = new AgentManagementService(
    null as any,
    localToolsProviderService,
    storageManager,
    toolApprovalService,
    liveStreamControllerService,
    remoteAccessService,
    sessionManager,
    systemSettingsService
  );
  await agentManagementService.initializeAsync();
  container.registerInstance('AgentManagementService', agentManagementService);
  container.registerInstance(AgentManagementService, agentManagementService);
  console.log('[Bootstrap] Agent management service initialized');

  // AgentSyncService is needed by SystemToolsProvider
  const agentSyncService = container.resolve<AgentSyncService>(AgentSyncService);
  container.registerInstance('AgentSyncService', agentSyncService);
  container.registerInstance(AgentSyncService, agentSyncService);

  // Initialize tools provider service early (needed for system agent validation)
  console.log('[Bootstrap] Preparing ToolsProviderService...');
  const toolsProviderService = container.resolve<ToolsProviderService>(ToolsProviderService);
  container.registerInstance('ToolsProviderService', toolsProviderService);
  agentManagementService.setToolsProviderService(toolsProviderService);

  // Register AgentLearningService before agent validation or tool-cache construction.
  // System agent registration validates tool ids, which can resolve SystemToolsProvider.
  const { AgentLearningService } = await import('./services/agent/agent-learning-service');
  const agentLearningService =
    container.resolve<InstanceType<typeof AgentLearningService>>(AgentLearningService);
  container.registerInstance('AgentLearningService', agentLearningService);
  agentLearningService.start();
  if (agentManagementService?.setAgentLearningService) {
    agentManagementService.setAgentLearningService(agentLearningService);
  }

  // Register system agents (voice intent classifier, vision analysis)
  const { getSystemAgents } = await import('./services/agent/system-agents');
  const systemAgents = getSystemAgents();
  for (const agent of systemAgents) {
    const existing = await agentManagementService.getAgent(agent.id);
    if (existing) {
      if (await isManagedAgentId(storageManager, agent.id)) {
        console.log(`[Bootstrap] Skipping managed system agent update: ${agent.id}`);
      } else {
        await agentManagementService.updateAgent(agent.id, agent);
      }
    } else {
      await agentManagementService.createAgent(agent);
    }
  }
  console.log(`[Bootstrap] Registered ${systemAgents.length} system agent(s)`);

  // Prewarm containers for agents (limit to 2 to conserve memory)
  const MAX_PREWARM_AGENTS = 2;
  const allAgentIds = agentManagementService.getAllAgentIds();
  const startupAgentPrewarmEnabled =
    String(process.env.AGLIT_ENABLE_AGENT_PREWARM_ON_STARTUP ?? '').trim() === '1';
  if (allAgentIds.length > 0 && !options.skipWarmup && startupAgentPrewarmEnabled) {
    const agentsToWarm = allAgentIds.slice(0, MAX_PREWARM_AGENTS);
    console.log(
      `[Bootstrap] Scheduling warm containers for ${agentsToWarm.length}/${allAgentIds.length} agent(s)`
    );
    void warmSessionManager.prewarmAgents(agentsToWarm);
  } else if (!options.skipWarmup && allAgentIds.length > 0) {
    console.log(
      '[Bootstrap] Skipping startup agent prewarm; sessions will warm lazily on first user request'
    );
  }

  if (!options.skipWarmup) {
    const prewarmPhotosOnStartup =
      String(process.env.AGLIT_PREWARM_PHOTOS_ON_STARTUP ?? '').trim() === '1';
    if (prewarmPhotosOnStartup) {
      setTimeout(() => {
        void prewarmRandomPhotoSampler({
          discoveryMaxDirectories: 240,
          discoveryMaxCandidates: 120,
        })
          .then(() => {
            console.log('[Bootstrap] Photo sampler cache prewarmed');
          })
          .catch(error => {
            console.warn('[Bootstrap] Photo sampler prewarm failed:', error);
          });

        void prewarmRandomPhotoRailAssets({
          count: 8,
          discoveryMaxDirectories: 240,
          discoveryMaxCandidates: 120,
        })
          .then(() => {
            console.log('[Bootstrap] Photo rail assets prewarmed');
          })
          .catch(error => {
            console.warn('[Bootstrap] Photo rail asset prewarm failed:', error);
          });
      }, 1500);
    } else {
      console.log(
        '[Bootstrap] Skipping startup photo prewarm; p1_photos will initialize lazily on first use'
      );
    }
  }

  // Initialize evaluation and PDF services
  const evaluationStorageService = new EvaluationStorageService(storageManager);
  container.registerInstance('EvaluationStorageService', evaluationStorageService);

  const pdfConversionService = new PdfConversionService();
  container.registerInstance('PdfConversionService', pdfConversionService);

  // Initialize RSA key manager
  const rsaKeyManager = new RSAKeyManagerService(storageManager as any);
  container.registerInstance('RSAKeyManagerService', rsaKeyManager);

  // Configure remote access worker mode
  try {
    const settings = await systemSettingsService.getSettings();
    const workerEnabled = settings?.vmExecutionConfig?.workerMode !== false;
    void remoteAccessService.setWorkerModeEnabled(workerEnabled).catch(error => {
      console.warn(
        '[Bootstrap] Failed to configure remote access worker mode in background:',
        error
      );
    });
  } catch (error) {
    console.warn('[Bootstrap] Failed to configure remote access worker mode:', error);
  }

  // Initialize OAuth credential service
  const oauthCredentialService = container.resolve<OAuthCredentialService>(OAuthCredentialService);
  container.registerInstance('OAuthCredentialService', oauthCredentialService);

  const toolMetricsService = container.resolve<ToolMetricsService>(ToolMetricsService);
  container.registerInstance('ToolMetricsService', toolMetricsService);

  const providerProcessManager = container.resolve<ProviderProcessManagerService>(
    ProviderProcessManagerService
  );
  container.registerInstance('ProviderProcessManagerService', providerProcessManager);
  container.registerInstance('ProviderInvocationService', providerProcessManager);
  container.registerInstance(ProviderProcessManagerService, providerProcessManager);

  // Pre-initialize semantic matching service (8+ seconds on first use)
  // This moves the heavy model loading to startup rather than first request
  if (!options.skipWarmup) {
    console.log('[Bootstrap] Pre-initializing semantic matching service...');
    const semanticService = container.resolve<SemanticMatchingService>(SemanticMatchingService);
    try {
      await semanticService.initialize();
      console.log('[Bootstrap] Semantic matching service initialized');
    } catch (err) {
      console.warn('[Bootstrap] Semantic service initialization failed:', err);
    }
  }

  // Refresh tool cache (can be slow)
  if (!options.skipWarmup) {
    console.log('[Bootstrap] Refreshing tools provider cache...');
    await toolsProviderService.refreshToolCache();
    console.log('[Bootstrap] Tools provider cache primed');

    // Warm up tool catalog cache for root agent (most common)
    try {
      const { ChatContextBuilder } = await import('./services/chat/chat-context-builder');
      const chatContextBuilder = container.resolve(ChatContextBuilder);
      const rootAgent = await agentManagementService.getAgent('root-agent');
      if (rootAgent) {
        await chatContextBuilder.buildToolCatalogSection(rootAgent);
        console.log('[Bootstrap] Tool catalog cache warmed for root-agent');
      }
    } catch (warmupError) {
      console.warn('[Bootstrap] Tool catalog warmup failed:', warmupError);
    }
  }

  // Initialize user information service
  const userInformationService = container.resolve<UserInformationService>(UserInformationService);
  container.registerInstance('UserInformationService', userInformationService);
  if (agentManagementService?.setUserInformationService) {
    agentManagementService.setUserInformationService(userInformationService);
  }

  // Initialize push notification service
  const pushNotificationService =
    container.resolve<PushNotificationService>(PushNotificationService);
  container.registerInstance('PushNotificationService', pushNotificationService);
  if (agentManagementService?.setPushNotificationService) {
    agentManagementService.setPushNotificationService(pushNotificationService);
  }

  // Initialize subscription service
  const subscriptionProxyService = container.resolve<SubscriptionService>(SubscriptionService);
  container.registerInstance('SubscriptionProxyService', subscriptionProxyService);

  // Initialize task services
  const taskService = container.resolve<TaskService>(TaskService);
  const taskScheduler = container.resolve(TaskSchedulerService);
  const taskSlackSocketModeService = container.resolve(TaskSlackSocketModeService);
  const workspaceStartStreamHeartbeatService = container.resolve(
    WorkspaceStartStreamHeartbeatService
  );

  // Every managed generation starts the scheduler, while TaskSchedulerService's shared PID
  // lease elects exactly one owner. Disabling it in every supervised generation leaves managed
  // deployments with no scheduler at all because the lightweight supervisor does not host app
  // services.
  const disableTaskScheduler = process.env.AGLIT_DISABLE_TASK_SCHEDULER === '1';
  const disableSlackSocketMode =
    process.env.AGLIT_DISABLE_SLACK_SOCKET_MODE === '1' ||
    process.env.AGLIT_SUPERVISED_GENERATION === '1';

  // Keep supervised generation children focused on remote access and active chat/tool
  // work. Scheduled background tasks can still be launched explicitly through task
  // APIs, but they should not compete with the always-available desktop stream host.
  if (disableTaskScheduler) {
    taskScheduler.start({ deliveryOnly: true });
  } else {
    if (!options.skipWarmup) {
      taskScheduler.start();
    } else {
      setTimeout(() => taskScheduler.start(), 10000);
    }
  }
  if (!disableSlackSocketMode) {
    void taskSlackSocketModeService.start().catch(error => {
      console.warn('[Bootstrap] Failed to start Slack Socket Mode bridge:', error);
    });
  }
  if (process.env.AGLIT_DISABLE_WORKSPACE_START_STREAM_HEARTBEAT !== '1') {
    workspaceStartStreamHeartbeatService.start();
  }

  // STT/TTS are disabled by default while voice is not in active use.
  if (!options.skipWarmup && process.env.AGLIT_ENABLE_VOICE_STARTUP === '1') {
    try {
      const { sttCorrectionsService } = await import('./services/voice/stt-corrections-service');
      await sttCorrectionsService.initializeDefaults();
      console.log('[Bootstrap] STT corrections initialized');
    } catch (error) {
      console.warn('[Bootstrap] Failed to initialize STT corrections:', error);
    }
  }

  // Install Chrome native messaging host manifest (always install, idempotent)
  try {
    const result = await chromeExtensionService.installNativeMessagingHost();
    if (result.success) {
      console.log('[Bootstrap] Chrome native messaging host manifest installed');
    } else if (result.error && !result.error.includes('only supported on macOS')) {
      console.warn('[Bootstrap] Failed to install native messaging host:', result.error);
    }
  } catch (error) {
    console.warn('[Bootstrap] Failed to install native messaging host:', error);
  }

  const elapsed = Date.now() - startTime;
  console.log(`[Bootstrap] Services initialized in ${elapsed}ms`);

  isInitialized = true;
  bootstrapResult = {
    storageManager,
    sessionManager,
    agentManagementService,
    toolsProviderService,
    systemSettingsService,
    remoteAccessService,
    oauthManager,
    terminalService,
    browserService,
    chromeExtensionService,
    desktopService,
    liveStreamControllerService,
    chatHistoryService,
    conversationSearchService,
    userInformationService,
    pushNotificationService,
    providerProcessManager,
    toolMetricsService,
    desktopCapturerService,
    taskService,
    taskScheduler,
    taskSlackSocketModeService,
  };

  options.onReady?.();

  return bootstrapResult;
}

/**
 * Get the current bootstrap result.
 * Returns null if services haven't been initialized yet.
 */
export function getBootstrapResult(): BootstrapResult | null {
  return bootstrapResult;
}

/**
 * Check if services have been initialized.
 */
export function isBootstrapped(): boolean {
  return isInitialized;
}

/**
 * Reset bootstrap state (for HMR).
 * This allows re-initialization when modules are hot-reloaded.
 */
export function resetBootstrap(): void {
  isInitialized = false;
  bootstrapResult = null;
}
