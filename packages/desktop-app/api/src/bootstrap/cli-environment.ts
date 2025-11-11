import 'reflect-metadata';

import { container } from 'tsyringe';

import { AgentManagementService } from '../services/agent/agent-management-service';
import { AgentMemoryService } from '../services/agent/agent-memory-service';
import { EvaluationStorageService } from '../services/agent/evaluation-storage-service';
import { ToolApprovalService } from '../services/agent/tool-approval-service';
import { PdfConversionService } from '../services/asset/pdf-conversion-service';
import { ApiKeyOAuthProvider } from '../services/auth/api-key-oauth-provider';
import { ApiKeyService } from '../services/auth/api-key-service';
import { BrowserService } from '../services/core/browser-service';
import { ContainerBackendManager } from '../services/core/container-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { SessionManager } from '../services/core/session-manager';
import { TerminalService } from '../services/core/terminal-service';
import { WarmSessionManager } from '../services/core/warm-session-manager';
import { BrowserProfileService } from '../services/profile/browser-profile-service';
import { TerminalProfileService } from '../services/profile/terminal-profile-service';
import { DynamicClientRegistry } from '../services/remote/dynamic-client-registry';
import { OAuthCredentialService } from '../services/remote/oauth-credential-service';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import { RSAKeyManagerService } from '../services/remote/rsa-key-manager-service';
import { SessionOrchestratorService } from '../services/session/session-orchestrator-service';
import { ProviderInvocationService } from '../services/provider/provider-invocation-service';
import { SessionsService } from '../services/sessions-service';
import { SubscriptionProxyService } from '../services/subscription/subscription-proxy-service';
import { OAuthManager } from '../services/tool/auth/oauth-manager';
import { DesktopService } from '../services/core/desktop-service';
import { LocalToolsProviderService } from '../services/tool/local-tools-provider-service';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { UserInformationService } from '../services/user/user-information-service';
import { VMProfileService } from '../services/vm-profile-service';
import { VMService } from '../services/vm-service';
import { SessionReplayService } from '../services/live-stream/session-replay-service';
import { LiveStreamStateService } from '../services/live-stream/live-stream-state-service';

class RemoteAccessServiceStub {
  async getRemoteAccessMapping(): Promise<null> {
    return null;
  }

  setMainExpressApp(): void {
    // no-op for CLI usage
  }

  async updateAgentStatus(): Promise<void> {
    // no-op
  }

  async enableRemoteAccess(): Promise<void> {
    // no-op
  }

  async disableRemoteAccess(): Promise<void> {
    // no-op
  }
}

export interface CliBootstrapServices {
  storageManager: FileStorageManager;
  sessionManager: SessionManager;
  agentManagementService: AgentManagementService;
  terminalProfileService: TerminalProfileService;
  terminalService: TerminalService;
  toolsProviderService: ToolsProviderService;
  providerInvocationService: ProviderInvocationService;
  sessionOrchestratorService: SessionOrchestratorService;
  warmSessionManager: WarmSessionManager;
  browserProfileService: BrowserProfileService;
  desktopService: DesktopService;
  browserService: BrowserService;
}

let initializationPromise: Promise<CliBootstrapServices> | null = null;

function registerSingleton<T>(token: string, instance: T): void {
  if (!container.isRegistered(token)) {
    container.registerInstance(token, instance);
  }
  // If already registered, don't re-register to avoid conflicts
}

async function ensureRemoteAccessStub(): Promise<void> {
  if (!container.isRegistered('RemoteAccessService')) {
    registerSingleton('RemoteAccessService', new RemoteAccessServiceStub() as any);
  }
}

function silenceConsole<T extends keyof Console>(methods: T[]) {
  const originals = new Map<T, Console[T]>();
  methods.forEach(method => {
    originals.set(method, console[method]);
    console[method] = (() => {}) as Console[T];
  });
  return () => {
    methods.forEach(method => {
      const original = originals.get(method);
      if (original) {
        console[method] = original;
      }
    });
  };
}

export async function initializeCliEnvironment(): Promise<CliBootstrapServices> {
  if (initializationPromise) {
    return initializationPromise;
  }

  initializationPromise = (async () => {
    const restoreConsole =
      process.env.AGLIT_CLI_EMBEDDED === '1' ? silenceConsole(['log', 'info', 'warn']) : null;
    try {
      const storageManager = new FileStorageManager();
      registerSingleton('StorageManager', storageManager);
      registerSingleton('StorageInterface', storageManager);

      const remoteSessionService = container.resolve(RemoteSessionService);
      registerSingleton('RemoteSessionService', remoteSessionService);
      if (!container.isRegistered(RemoteSessionService)) {
        container.registerInstance(RemoteSessionService, remoteSessionService);
      }

      const agentMemoryService = new AgentMemoryService(storageManager);
      registerSingleton('AgentMemoryService', agentMemoryService);

      const sessionManager = container.resolve(SessionManager);
      registerSingleton('SessionManager', sessionManager);

      const containerBackendManager = container.resolve(ContainerBackendManager);
      registerSingleton('ContainerBackendManager', containerBackendManager);

      const warmSessionManager = container.resolve(WarmSessionManager);
      registerSingleton('WarmSessionManager', warmSessionManager);

      const sessionsService = container.resolve(SessionsService);
      registerSingleton('SessionService', sessionsService);

      const apiKeyService = container.resolve(ApiKeyService);
      registerSingleton('ApiKeyService', apiKeyService);

      const oauthManager = container.resolve(OAuthManager);
      registerSingleton('OAuthManager', oauthManager);

      const terminalProfileService = container.resolve(TerminalProfileService);
      registerSingleton('TerminalProfileService', terminalProfileService);

      const vmService = container.resolve(VMService);
      registerSingleton('VMService', vmService);

      const vmProfileService = container.resolve(VMProfileService);
      registerSingleton('VMProfileService', vmProfileService);

      const terminalService = container.resolve(TerminalService);
      registerSingleton('TerminalService', terminalService);

      await ensureRemoteAccessStub();

      let browserProfileService: BrowserProfileService;
      if (container.isRegistered('BrowserProfileService')) {
        browserProfileService = container.resolve<BrowserProfileService>('BrowserProfileService');
      } else {
        browserProfileService = new BrowserProfileService(storageManager);
        registerSingleton('BrowserProfileService', browserProfileService);
        if (!container.isRegistered(BrowserProfileService)) {
          container.registerInstance(BrowserProfileService, browserProfileService);
        }
      }

      let desktopService: DesktopService;
      if (container.isRegistered('DesktopService')) {
        desktopService = container.resolve<DesktopService>('DesktopService');
      } else {
        desktopService = new DesktopService(storageManager, undefined);
        registerSingleton('DesktopService', desktopService);
        if (!container.isRegistered(DesktopService)) {
          container.registerInstance(DesktopService, desktopService);
        }
      }

      const liveStreamStateService = container.isRegistered(LiveStreamStateService)
        ? container.resolve(LiveStreamStateService)
        : container.resolve(LiveStreamStateService);
      if (!container.isRegistered(LiveStreamStateService)) {
        container.registerInstance(LiveStreamStateService, liveStreamStateService);
      }
      if (!container.isRegistered('LiveStreamStateService')) {
        container.registerInstance('LiveStreamStateService', liveStreamStateService);
      }

      const sessionReplayService = container.isRegistered(SessionReplayService)
        ? container.resolve(SessionReplayService)
        : container.resolve(SessionReplayService);
      if (!container.isRegistered(SessionReplayService)) {
        container.registerInstance(SessionReplayService, sessionReplayService);
      }
      if (!container.isRegistered('SessionReplayService')) {
        container.registerInstance('SessionReplayService', sessionReplayService);
      }

      let browserService: BrowserService;
      if (container.isRegistered('BrowserService')) {
        browserService = container.resolve<BrowserService>('BrowserService');
      } else {
        browserService = new BrowserService(
          storageManager,
          browserProfileService,
          sessionManager,
          desktopService,
          sessionReplayService
        );
        registerSingleton('BrowserService', browserService);
        if (!container.isRegistered(BrowserService)) {
          container.registerInstance(BrowserService, browserService);
        }
      }

      const rsaKeyManager = new RSAKeyManagerService(storageManager as any);
      registerSingleton('RSAKeyManagerService', rsaKeyManager);

      const oauthCredentialService = container.resolve(OAuthCredentialService);
      registerSingleton('OAuthCredentialService', oauthCredentialService);

      const toolApprovalService = new ToolApprovalService(storageManager);
      registerSingleton('ToolApprovalService', toolApprovalService);

      const agentManagementService = new AgentManagementService(
        null as any,
        storageManager,
        toolApprovalService
      );
      await agentManagementService.initializeAsync();
      registerSingleton('AgentManagementService', agentManagementService);

      const allAgentIds = agentManagementService.getAllAgentIds();
      if (allAgentIds.length > 0) {
        const warmInBackground = process.env.AGLIT_CONTAINER_WARM_BACKGROUND === '1';
        const scheduleWarm = () =>
          warmSessionManager.prewarmAgents(allAgentIds).catch(error => {
            console.warn('⚠️ [CliBootstrap] Failed to prewarm agents in background:', error);
          });
        if (warmInBackground) {
          setTimeout(scheduleWarm, 0);
        } else {
          void scheduleWarm();
        }
      }

      const evaluationStorageService = new EvaluationStorageService(storageManager);
      registerSingleton('EvaluationStorageService', evaluationStorageService);

      const pdfConversionService = new PdfConversionService();
      registerSingleton('PdfConversionService', pdfConversionService);

      const dynamicClientRegistry = container.resolve(DynamicClientRegistry);
      registerSingleton('DynamicClientRegistry', dynamicClientRegistry);

      const apiKeyOAuthProvider = new ApiKeyOAuthProvider(
        apiKeyService,
        dynamicClientRegistry,
        storageManager
      );
      await apiKeyOAuthProvider.initialize();
      registerSingleton('ApiKeyOAuthProvider', apiKeyOAuthProvider);

      const userInformationService = container.resolve(UserInformationService);
      registerSingleton('UserInformationService', userInformationService);

      const subscriptionService = container.resolve(SubscriptionProxyService);
      registerSingleton('SubscriptionProxyService', subscriptionService);

      const localToolsProviderService = container.resolve(LocalToolsProviderService);
      registerSingleton('LocalToolsProviderService', localToolsProviderService);
      if (!container.isRegistered(LocalToolsProviderService)) {
        container.registerInstance(LocalToolsProviderService, localToolsProviderService);
      }

      const toolsProviderService = container.resolve(ToolsProviderService);
      registerSingleton('ToolsProviderService', toolsProviderService);
      agentManagementService.setToolsProviderService(toolsProviderService);
      await toolsProviderService.refreshToolCache();

      const providerInvocationService = new ProviderInvocationService();
      registerSingleton('ProviderInvocationService', providerInvocationService);

      const sessionOrchestratorService = new SessionOrchestratorService(
        agentManagementService,
        terminalProfileService,
        agentMemoryService,
        providerInvocationService
      );
      registerSingleton('SessionOrchestratorService', sessionOrchestratorService);

      return {
        storageManager,
        sessionManager,
        agentManagementService,
        terminalProfileService,
        terminalService,
        toolsProviderService,
        providerInvocationService,
        sessionOrchestratorService,
        warmSessionManager,
        browserProfileService,
        desktopService,
        browserService,
      } satisfies CliBootstrapServices;
    } finally {
      restoreConsole?.();
    }
  })();

  return initializationPromise;
}
