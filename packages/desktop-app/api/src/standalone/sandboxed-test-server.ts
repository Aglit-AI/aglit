/**
 * Sandboxed standalone API server for E2E tests.
 *
 * Runs without Electron, uses a temp user data dir, and skips LLM follow-up
 * for shortcut matches (AGLIT_TEST_SERVER_MODE=sandboxed).
 *
 * Usage:
 *   AGLIT_TEST_SERVER_MODE=sandboxed SERVER_PORT=49219 npx tsx api/src/standalone/sandboxed-test-server.ts
 */

// Mock electron BEFORE any other imports
const mockIpcMain = {
  handle: () => {},
  removeHandler: () => {},
  on: () => {},
};

// @ts-ignore - Mocking electron for standalone mode
require('module').Module._cache['electron'] = {
  exports: {
    ipcMain: mockIpcMain,
    app: {
      getPath: (name: string) => {
        const tmpdir = require('os').tmpdir();
        if (name === 'userData')
          return process.env.AGLIT_USER_DATA_PATH || require('path').join(tmpdir, 'aglit-sandbox');
        if (name === 'logs') return require('path').join(tmpdir, 'aglit-logs');
        return tmpdir;
      },
      isPackaged: false,
    },
    BrowserWindow: class {},
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
    nativeImage: { createFromPath: () => ({}) },
    shell: { openExternal: async () => {} },
  },
};

import 'reflect-metadata';
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { container } from 'tsyringe';

import { FileStorageManager } from '../services/core/file-storage-manager';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { AgentLearningService } from '../services/agent/agent-learning-service';
import { PausedToolService } from '../services/agent/paused-tool-service';
import { PendingUserMessageService } from '../services/chat/pending-user-message-service';
import { SessionTodoService } from '../services/chat/session-todo-service';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { FirstPartyToolsProviderService } from '../services/tool/first-party-tools-provider-service';
import { LocalToolsProviderService } from '../services/tool/local-tools-provider-service';
import { ThirdPartyMcpToolsProviderService } from '../services/tool/third-party-mcp-tools-provider-service';
import { SessionManager } from '../services/core/session-manager';
import { DesktopService } from '../services/core/desktop-service';
import { SystemSettingsService } from '../services/system-settings-service';
import { WarmSessionManager } from '../services/core/warm-session-manager';
import { createToolProvidersRouter } from '../routers/tool-providers-router';
import { createUserToolsRouter } from '../routers/user-tools-router';
import { createProviderRequestHandler } from '../services/provider/provider-request-handler';

const PORT = process.env.SERVER_PORT || process.env.PORT || '49219';
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sandbox-'));
process.env.AGLIT_USER_DATA_PATH = tempRoot;
process.env.AGLIT_TEST_SERVER_MODE = 'sandboxed';

const createStreamingInterceptorStub = () => ({
  onBeforeToolExecution: async () => undefined,
  onToolExecutionComplete: async (_toolId: string, result: any) => result,
  activeStreamKeys: new Map(),
  agentDesktopAccessCache: new Map(),
  pendingBeforeFrames: new Map(),
  lastCaptureTime: new Map(),
});

async function main() {
  console.log('🧪 Starting sandboxed test server...');
  console.log(`   Port: ${PORT}`);
  console.log(`   Data: ${tempRoot}`);
  console.log('');

  try {
    const storageManager = new FileStorageManager();

    container.registerInstance(FileStorageManager, storageManager);
    container.registerInstance('FileStorageManager', storageManager);
    container.registerInstance('StorageManager', storageManager);

    const systemSettings = new SystemSettingsService(storageManager);
    container.registerInstance(SystemSettingsService, systemSettings);

    const desktopAppSecurityService = {
      verifyToolAccess: async () => ({ allowed: true }),
      checkAppAccess: async () => true,
    };
    container.registerInstance('DesktopAppSecurityService', desktopAppSecurityService);

    const oauthManager = {
      getAccessToken: async () => null,
      refreshToken: async () => null,
      isAuthenticated: async () => false,
      getConnection: () => null,
    };
    container.registerInstance('OAuthManager', oauthManager);

    const apiKeyService = {
      validateApiKey: async () => true,
    };
    container.registerInstance('ApiKeyService', apiKeyService);

    console.log('⏳ Initializing tool providers...');
    const firstPartyProvider = new FirstPartyToolsProviderService();
    const localProvider = container.resolve(LocalToolsProviderService);
    const thirdPartyProvider = new ThirdPartyMcpToolsProviderService(storageManager);

    const toolApprovalService = new PausedToolService(storageManager);
    container.registerInstance(PausedToolService, toolApprovalService);

    const streamingInterceptor = createStreamingInterceptorStub();

    const toolsProviderService = new ToolsProviderService(
      firstPartyProvider as any,
      localProvider as any,
      thirdPartyProvider as any,
      undefined as any,
      streamingInterceptor as any,
      undefined
    );
    container.registerInstance(ToolsProviderService, toolsProviderService);
    container.registerInstance('ToolsProviderService', toolsProviderService);

    const agentManagementService = new AgentManagementService(
      toolsProviderService,
      localProvider as any,
      storageManager as any,
      toolApprovalService,
      undefined,
      undefined
    );
    (toolsProviderService as any).agentManagementService = agentManagementService;
    container.registerInstance(AgentManagementService, agentManagementService);

    const desktopService = {
      getWindows: async () => [],
      getRunningApplications: async () => [],
    };
    container.registerInstance(DesktopService, desktopService as any);

    const sessionManager = new SessionManager(storageManager as any);
    container.registerInstance(SessionManager, sessionManager);
    container.registerInstance('SessionManager', sessionManager);

    const sessionTodoService = new SessionTodoService(sessionManager);
    container.registerInstance(SessionTodoService, sessionTodoService);

    const pendingUserMessageService = new PendingUserMessageService();
    container.registerInstance(PendingUserMessageService, pendingUserMessageService);

    const warmSessionManager = {
      getOrCreateWarmSession: async () => null,
      releaseWarmSession: async () => {},
    };
    container.registerInstance(WarmSessionManager, warmSessionManager as any);

    console.log('⏳ Initializing services...');
    await agentManagementService.initializeAsync();
    const agentLearningService = container.resolve(AgentLearningService);
    container.registerInstance(AgentLearningService, agentLearningService);
    agentLearningService.start();
    if (agentManagementService?.setAgentLearningService) {
      agentManagementService.setAgentLearningService(agentLearningService);
    }
    console.log('✅ Services initialized\n');

    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use(express.urlencoded({ extended: true, limit: '50mb' }));
    app.use(cookieParser());

    app.get('/health', (_req, res) => {
      res.json({ status: 'ok', mode: 'sandboxed-test' });
    });

    app.get('/system/health', (_req, res) => {
      res.json({ status: 'ok', mode: 'sandboxed-test' });
    });

    app.post('/agents/:agentId/tools/execute', (req, res) => {
      return agentManagementService.executeAgentTool(req as any, res as any);
    });

    try {
      const toolProvidersRouter = createToolProvidersRouter(
        { toolsProviderService },
        { prefix: 'tool-providers', mode: 'rest' }
      );
      app.use('/tool-providers', toolProvidersRouter);
    } catch (e: any) {
      console.log(`   ✗ /tool-providers: ${e.message}`);
    }

    try {
      const userToolsRouter = createUserToolsRouter(
        { oauthManager: oauthManager as any, toolsProviderService },
        { prefix: 'user', mode: 'rest' }
      );
      app.use('/user', userToolsRouter);
    } catch (e: any) {
      console.log(`   ✗ /user: ${e.message}`);
    }

    const sessionOrchestratorService = {
      startInvocation: async () => {
        throw new Error('LLM invocation not supported in sandboxed mode');
      },
      getAdapter: () => null,
      handleStreamEvent: () => null,
    };

    const liveStreamStateService = {} as any;
    const liveStreamEventStore = {} as any;
    const { handler: executeInvocationHandler } = createProviderRequestHandler({
      agentManagementService,
      sessionOrchestratorService: sessionOrchestratorService as any,
      storageManager,
      toolApprovalService,
      toolsProviderService,
      apiKeyService: apiKeyService as any,
      liveStreamStateService,
      liveStreamEventStore,
      sessionTodoService,
      pendingUserMessageService,
      systemSettingsService: systemSettings,
    });

    app.post('/chats/:agentId/stream', (req, res) =>
      executeInvocationHandler(req as any, res as any)
    );

    app.post('/chats/stream', (req, res) => {
      const agentIdQuery = req.query?.agentId;
      const agentId = Array.isArray(agentIdQuery) ? agentIdQuery[0] : agentIdQuery;
      if (!agentId || typeof agentId !== 'string' || !agentId.trim()) {
        return res.status(400).json({ error: 'agentId is required' });
      }
      (req as any).params = { ...(req as any).params, agentId: agentId.trim() };
      return executeInvocationHandler(req as any, res as any);
    });

    app.use((_req, res) => {
      res.status(404).json({ error: 'Not found' });
    });

    app.use(
      (err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        console.error('Server error:', err);
        res.status(500).json({ error: err.message || 'Internal server error' });
      }
    );

    const server = app.listen(PORT, () => {
      console.log(`🚀 Sandboxed test server running at http://localhost:${PORT}`);
      console.log('   Auto-shutdown on SIGTERM/SIGINT\n');
    });

    const shutdown = () => {
      console.log('\n🛑 Shutting down...');
      server.close(() => {
        try {
          fs.rmSync(tempRoot, { recursive: true, force: true });
        } catch {
          // ignore cleanup errors
        }
        console.log('✅ Server stopped');
        process.exit(0);
      });
    };

    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  } catch (err: any) {
    console.error('❌ Initialization failed:', err.message);
    console.error(err.stack);
    process.exit(1);
  }
}

main();
