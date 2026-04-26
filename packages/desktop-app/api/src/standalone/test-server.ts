/**
 * Standalone API server for e2e testing with coverage collection.
 *
 * This server runs without Electron by mocking the electron module.
 * It initializes all required services and mounts the routers.
 *
 * Usage:
 *   NODE_V8_COVERAGE=./coverage node api/dist/standalone/test-server.js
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
          return (
            process.env.AGLIT_USER_DATA_PATH ||
            `${process.env.HOME}/Library/Application Support/Aglit AI (Dev)`
          );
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
import { container } from 'tsyringe';

// Core services
import { FileStorageManager } from '../services/core/file-storage-manager';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { AgentLearningService } from '../services/agent/agent-learning-service';
import { PausedToolService } from '../services/agent/paused-tool-service';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { FirstPartyToolsProviderService } from '../services/tool/first-party-tools-provider-service';
import { LocalToolsProviderService } from '../services/tool/local-tools-provider-service';
import { ThirdPartyMcpToolsProviderService } from '../services/tool/third-party-mcp-tools-provider-service';
import { SystemSettingsService } from '../services/system-settings-service';
import { WarmSessionManager } from '../services/core/warm-session-manager';

// Routers
import { createAgentRouter } from '../routers/agent-router';
import { createSystemRouter } from '../routers/system-router';
import { createToolProvidersRouter } from '../routers/tool-providers-router';
import { createUserToolsRouter } from '../routers/user-tools-router';

const PORT = process.env.SERVER_PORT || process.env.PORT || 49118;
const USER_DATA_PATH =
  process.env.AGLIT_USER_DATA_PATH ||
  `${process.env.HOME}/Library/Application Support/Aglit AI (Dev)`;

// Stub for streaming interceptor
const createStreamingInterceptorStub = () => ({
  onBeforeToolExecution: async () => undefined,
  onToolExecutionComplete: async (_toolId: string, result: any) => result,
  activeStreamKeys: new Map(),
  agentDesktopAccessCache: new Map(),
  pendingBeforeFrames: new Map(),
  lastCaptureTime: new Map(),
});

async function main() {
  console.log('🧪 Starting standalone test server...');
  console.log(`   Port: ${PORT}`);
  console.log(`   Data: ${USER_DATA_PATH}`);
  console.log(`   Coverage: ${process.env.NODE_V8_COVERAGE ? 'ENABLED' : 'disabled'}`);
  console.log('');

  try {
    // Initialize storage manager (auto-detects paths from env/electron)
    const storageManager = new FileStorageManager();

    // Register storage in container
    container.registerInstance(FileStorageManager, storageManager);
    container.registerInstance('FileStorageManager', storageManager);
    container.registerInstance('StorageManager', storageManager);

    // Initialize system settings
    const systemSettings = new SystemSettingsService(storageManager);
    container.registerInstance(SystemSettingsService, systemSettings);

    // Create stub for DesktopAppSecurityService
    const desktopAppSecurityService = {
      verifyToolAccess: async () => ({ allowed: true }),
      checkAppAccess: async () => true,
    };
    container.registerInstance('DesktopAppSecurityService', desktopAppSecurityService);

    // Create stub for OAuthManager
    const oauthManager = {
      getAccessToken: async () => null,
      refreshToken: async () => null,
      isAuthenticated: async () => false,
    };
    container.registerInstance('OAuthManager', oauthManager);

    // Initialize tool providers
    console.log('⏳ Initializing tool providers...');
    const firstPartyProvider = new FirstPartyToolsProviderService();
    const localProvider = container.resolve(LocalToolsProviderService);
    const thirdPartyProvider = new ThirdPartyMcpToolsProviderService(storageManager);

    // Initialize tool approval service
    const toolApprovalService = new PausedToolService(storageManager);
    container.registerInstance(PausedToolService, toolApprovalService);

    // Create streaming interceptor stub
    const streamingInterceptor = createStreamingInterceptorStub();

    // Create tools provider service (without agentManagement initially)
    const toolsProviderService = new ToolsProviderService(
      firstPartyProvider as any,
      localProvider as any,
      thirdPartyProvider as any,
      undefined as any, // Will be set after AgentManagementService is created
      streamingInterceptor as any,
      undefined
    );
    container.registerInstance(ToolsProviderService, toolsProviderService);

    // Create agent management service
    const agentManagementService = new AgentManagementService(
      toolsProviderService,
      localProvider as any,
      storageManager as any,
      toolApprovalService,
      undefined,
      undefined
    );

    // Wire circular dependency
    (toolsProviderService as any).agentManagementService = agentManagementService;
    container.registerInstance(AgentManagementService, agentManagementService);

    // Create warm session manager stub
    const warmSessionManager = {
      getOrCreateWarmSession: async () => null,
      releaseWarmSession: async () => {},
    };
    container.registerInstance(WarmSessionManager, warmSessionManager as any);

    // Initialize services
    console.log('⏳ Initializing services...');
    await agentManagementService.initializeAsync();
    const agentLearningService = container.resolve(AgentLearningService);
    container.registerInstance(AgentLearningService, agentLearningService);
    agentLearningService.start();
    if (agentManagementService?.setAgentLearningService) {
      agentManagementService.setAgentLearningService(agentLearningService);
    }
    console.log('✅ Services initialized\n');

    // Create Express app
    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use(express.urlencoded({ extended: true, limit: '50mb' }));
    app.use(cookieParser());

    // Health endpoint
    app.get('/health', (_req, res) => {
      res.json({ status: 'ok', mode: 'standalone-test' });
    });

    // Mount routers with REST-only mode
    const routerConfig = { prefix: '', mode: 'rest' as const };

    console.log('📡 Mounting routers...');

    try {
      const agentRouter = createAgentRouter(
        { agentManagementService },
        { ...routerConfig, prefix: 'agents' }
      );
      app.use('/agents', agentRouter);
      console.log('   ✓ /agents');
    } catch (e: any) {
      console.log(`   ✗ /agents: ${e.message}`);
    }

    try {
      const systemRouter = createSystemRouter(
        { storageManager },
        { ...routerConfig, prefix: 'system' }
      );
      app.use('/system', systemRouter);
      console.log('   ✓ /system');
    } catch (e: any) {
      console.log(`   ✗ /system: ${e.message}`);
    }

    try {
      const toolProvidersRouter = createToolProvidersRouter(
        { toolsProviderService },
        { ...routerConfig, prefix: 'tool-providers' }
      );
      app.use('/tool-providers', toolProvidersRouter);
      console.log('   ✓ /tool-providers');
    } catch (e: any) {
      console.log(`   ✗ /tool-providers: ${e.message}`);
    }

    try {
      const userToolsRouter = createUserToolsRouter(
        { oauthManager: oauthManager as any, toolsProviderService },
        { ...routerConfig, prefix: 'user' }
      );
      app.use('/user', userToolsRouter);
      console.log('   ✓ /user');
    } catch (e: any) {
      console.log(`   ✗ /user: ${e.message}`);
    }

    console.log('');

    // 404 handler
    app.use((_req, res) => {
      res.status(404).json({ error: 'Not found' });
    });

    // Error handler
    app.use(
      (err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        console.error('Server error:', err);
        res.status(500).json({ error: err.message || 'Internal server error' });
      }
    );

    // Start server
    const server = app.listen(PORT, () => {
      console.log(`🚀 Test server running at http://localhost:${PORT}`);
      console.log('   Press Ctrl+C to stop\n');
    });

    // Graceful shutdown
    const shutdown = () => {
      console.log('\n🛑 Shutting down...');
      server.close(() => {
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
