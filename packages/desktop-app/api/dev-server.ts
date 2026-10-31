/**
 * dev-server.ts
 *
 * Fast development server for the API with quick reloads.
 *
 * Strategy:
 * - HTTP server stays running (no port rebinding)
 * - Services are initialized once on startup
 * - On file changes, require cache is cleared and routers are rebuilt
 * - Much faster than full nodemon restarts
 *
 * Usage: npx tsx --watch api/dev-server.ts
 */

import { configureSourceDevelopmentSdkOperator } from './source-development-sdk-operator';
import 'reflect-metadata';
import http from 'http';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { spawn, type ChildProcess } from 'child_process';
import { WebSocketServer } from 'ws';
import express, { type Express } from 'express';
import chokidar from 'chokidar';
import { container } from 'tsyringe';
import {
  startLocalSdkServer,
  stopLocalSdkServer,
  type LocalSdkServerHandle,
} from './src/services/sdk/local-sdk-server';
import { PathManager } from './src/utils/path-manager';
import {
  clearApiCache,
  clearApiCacheForPaths,
  clearApiCacheForProviderDirs,
  isSharedDelegationContractPath,
  isSharedRuntimeApiPath,
  isDesktopRuntimePlatformPath,
  getSharedRuntimeNodeDirectory,
} from './hmr-cache';
import { installHotSwappableHttpHandler } from './hmr-http-handler';

// Source services import the same script assets as the bundled API.
for (const extension of ['.py', '.ps1', '.sh']) {
  require.extensions[extension] = (module, filename) => {
    module.exports = fs.readFileSync(filename, 'utf8');
  };
}

const SERVER_PORT = Number(process.env.SERVER_PORT || 49117);
// Default to 0.0.0.0 in dev to avoid IPv4/IPv6 issues.
// Allow SERVER_HOST override for restricted environments.
const SERVER_HOST = process.env.SERVER_HOST || '0.0.0.0';

const API_SRC_DIR = path.resolve(__dirname, 'src');
// Use PathManager for consistent path resolution
const userDataPath = PathManager.getUserDataPath();
console.log('[HMR Dev] userDataPath:', userDataPath);
const baseIpcDir = process.env.AGLIT_SDK_IPC_DIR?.trim() || path.join(userDataPath, 'ipc');
console.log('[HMR Dev] baseIpcDir:', baseIpcDir);
const apiIpcDir = process.env.AGLIT_API_SDK_IPC_DIR?.trim() || baseIpcDir;
const apiIpcConfigPath =
  process.env.AGLIT_API_SDK_IPC_CONFIG_PATH?.trim() || path.join(apiIpcDir, 'sdk-ipc.json');

process.env.AGLIT_API_SDK_IPC_DIR = apiIpcDir;
process.env.AGLIT_API_SDK_IPC_CONFIG_PATH = apiIpcConfigPath;
process.env.AGLIT_SDK_IPC_DIR = apiIpcDir;
process.env.AGLIT_SDK_IPC_CONFIG_PATH = apiIpcConfigPath;
configureSourceDevelopmentSdkOperator(userDataPath, apiIpcConfigPath);
// Set dev app ID for XPC service name
if (process.platform === 'darwin') {
  process.env.ELECTRON_APP_ID = 'ai.aglit.desktop.dev';
  // Enable XPC by default for secure SDK access
  // Electron will set up the XPC broker launch agent
  // Set AGLIT_API_SDK_USE_XPC=0 to disable XPC and use Unix sockets directly
  if (process.env.AGLIT_API_SDK_USE_XPC === '0') {
    process.env.AGLIT_SDK_XPC_ONLY = '0';
  } else {
    process.env.AGLIT_SDK_XPC_ONLY = '1';
  }
}

let httpServer: http.Server;
let wss: WebSocketServer;
let cachedServices: any = null;
let localSdkServer: LocalSdkServerHandle | null = null;
let remoteAccessHttpServer: http.Server | null = null;
let replaceRemoteAccessHttpHandler: ((next: http.RequestListener) => void) | null = null;
const STT_PREWARM_RETRY_MS = Number(process.env.AGLIT_API_STT_PREWARM_RETRY_MS || 10000);
let sttPrewarmRetryTimer: NodeJS.Timeout | null = null;
let sttPrewarmInFlight: Promise<void> | null = null;

// Wrapper app that delegates to the current inner app
const wrapperApp = express();
let innerApp: Express | null = null;

class RouterHotSwapRegistry {
  private handlers = new Map<string, any>();

  wrapRouter(path: string, router: any, _name: string) {
    this.handlers.set(path, router);
    return (req: any, res: any, next: any) => {
      const handler = this.handlers.get(path);
      if (!handler) {
        return next();
      }
      return handler(req, res, next);
    };
  }

  swapRouter(path: string, router: any) {
    this.handlers.set(path, router);
  }
}

const routerHotSwap = new RouterHotSwapRegistry();

function attachRemoteGatewayToCurrentServices(services: any, context: string): void {
  if (!remoteAccessHttpServer?.listening) {
    return;
  }

  // HTTP routers capture service instances at construction. Marking readiness
  // alone leaves the remote surface on stale authorization/history code while
  // localhost already serves the replacement graph.
  if (replaceRemoteAccessHttpHandler) {
    const { createRemoteAccessServer } = require('./src/remote-access-server');
    replaceRemoteAccessHttpHandler(createRemoteAccessServer());
  }

  const remoteAccessService = services?.remoteAccessService;
  if (typeof remoteAccessService?.markRemoteGatewayReady !== 'function') {
    console.warn(`[HMR] Remote access service missing during gateway handoff (${context})`);
    return;
  }

  remoteAccessService.markRemoteGatewayReady('ready');
  console.log(`[HMR] 🔐 Remote access gateway attached to current services (${context})`);
}

function resetHmrBootstrapState(reason: string): void {
  try {
    const {
      disposeAllPerformanceMetricsServices,
    } = require('./src/services/core/performance-metrics-service');
    disposeAllPerformanceMetricsServices?.();
  } catch (error) {
    console.warn(
      `[HMR] Failed to dispose performance monitors before ${reason}:`,
      error instanceof Error ? error.message : error
    );
  }

  try {
    const {
      disposeAllDesktopServiceInstances,
    } = require('./src/services/core/desktop-automation-service');
    disposeAllDesktopServiceInstances?.();
  } catch (error) {
    console.warn(
      `[HMR] Failed to dispose desktop services before ${reason}:`,
      error instanceof Error ? error.message : error
    );
  }

  try {
    const { resetBootstrap } = require('./src/bootstrap');
    if (typeof resetBootstrap === 'function') {
      resetBootstrap();
    }
  } catch (error) {
    console.warn(
      `[HMR] Failed to reset bootstrap state before ${reason}:`,
      error instanceof Error ? error.message : error
    );
  }

  container.clearInstances();
}

async function disposeNativeControl(reason: string): Promise<void> {
  // Finish native turn hooks before replacing their module/container graph.
  try {
    const { disposeAllCodexComputerProviders } = require('./src/services/tool/first-party-providers/codex-computer/codex-computer-provider');
    await disposeAllCodexComputerProviders();
  } catch (error) {
    console.warn(`[HMR] Native control cleanup failed during ${reason}:`, error instanceof Error ? error.message : error);
  }
}

async function disposeReplacedStorageServices(services: any, reason: string): Promise<void> {
  try {
    await services?.conversationSearchService?.close?.();
  } catch (error) {
    console.warn(
      `[HMR] Failed to close the replaced search index during ${reason}:`,
      error instanceof Error ? error.message : error
    );
  }

  try {
    await services?.storageManager?.dispose?.();
  } catch (error) {
    console.warn(
      `[HMR] Failed to close the replaced storage backend during ${reason}:`,
      error instanceof Error ? error.message : error
    );
  }
}

function scheduleSttPrewarmRetry(): void {
  if (sttPrewarmRetryTimer) {
    return;
  }
  sttPrewarmRetryTimer = setTimeout(() => {
    sttPrewarmRetryTimer = null;
    startMandatorySttPrewarm();
  }, STT_PREWARM_RETRY_MS);
}

function startMandatorySttPrewarm(): void {
  if (sttPrewarmInFlight) {
    return;
  }

  sttPrewarmInFlight = (async () => {
    const { prewarmWhisper } = require('./src/services/voice/voice-stt-service');
    await prewarmWhisper();
    console.log('[HMR] ✅ Whisper STT prewarmed');
  })()
    .catch((err: any) => {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[HMR] STT prewarm failed; retrying in ${STT_PREWARM_RETRY_MS}ms: ${message}`);
      scheduleSttPrewarmRetry();
    })
    .finally(() => {
      sttPrewarmInFlight = null;
    });
}

const ROUTER_FILE_TO_PATHS: Record<string, string[]> = {
  'agent-router.ts': ['/agents', '/api/agents'],
  'user-tools-router.ts': ['/user'],
  'tool-providers-router.ts': ['/tool-providers'],
  'user-oauth-router.ts': ['/oauth'],
  'subscription-router.ts': ['/subscriptions'],
  'user-settings-router.ts': ['/user/settings'],
  'public-api-router.ts': ['/public'],
  'remote-user-access-router.ts': ['/remote-user-access'],
  'push-notification-router.ts': ['/me/push'],
  'system-router.ts': ['/system'],
  'remote-access-management-router.ts': ['/remote-access'],
  'setup-router.ts': ['/system/setup', '/setup'],
  'desktop-session-router.ts': ['/desktop-sessions'],
  'chats-router.ts': ['/chats'],
  'bug-report-router.ts': ['/bug-reports'],
  'session-assets-router.ts': ['/session-assets'],
  'session-live-stream-router.ts': ['/session-live-streams'],
  'terminal-sessions-router.ts': ['/terminal/sessions'],
  'gemini-router.ts': ['/gemini'],
  'performance-metrics-router.ts': ['/performance'],
  'workspaces-router.ts': ['/workspaces'],
};

// Health endpoint that responds immediately (before full app loads)
// This allows Electron to detect the API is starting
wrapperApp.get('/health', (req, res, next) => {
  if (innerApp) {
    // Once app is loaded, delegate to inner app's health endpoint
    next();
  } else {
    // Before app loads, return minimal health response
    res.json({
      status: 'starting',
      timestamp: new Date().toISOString(),
      mode: 'standalone-hmr',
    });
  }
});

wrapperApp.use((req, res, next) => {
  if (innerApp) {
    innerApp(req, res, next);
  } else {
    res.status(503).json({ error: 'Server loading...' });
  }
});

let sharedRuntimeCompiler: ChildProcess | undefined;
function stopSharedRuntimeCompiler(): void {
  sharedRuntimeCompiler?.kill('SIGTERM');
  sharedRuntimeCompiler = undefined;
}

async function startDevServer() {
  console.log('[HMR Dev] Starting...');

  // Create HTTP server with wrapper app
  httpServer = http.createServer(wrapperApp);

  // WebSocket for voice
  wss = new WebSocketServer({ noServer: true });
  httpServer.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url || '', `http://${request.headers.host}`);
    if (url.pathname === '/voice/ws') {
      wss.handleUpgrade(request, socket, head, ws => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  // Start listening
  await new Promise<void>((resolve, reject) => {
    httpServer.listen(SERVER_PORT, SERVER_HOST, () => resolve());
    httpServer.on('error', reject);
  });

  console.log(`[HMR Dev] Listening on http://${SERVER_HOST}:${SERVER_PORT}`);

  // Initial load
  await loadApp(true);

  const disableWatch = process.env.AGLIT_API_HMR_DISABLE_WATCH === '1';
  if (disableWatch) {
    console.log('[HMR Dev] File watching disabled (AGLIT_API_HMR_DISABLE_WATCH=1)');
    console.log('[HMR Dev] ⚠️  Code changes will NOT hot-reload in this mode.');
    return;
  }

  // One owned compiler keeps typed runtime services in the normal API HMR loop.
  const runtimePackage = path.resolve(__dirname, '../../runtime-api');
  sharedRuntimeCompiler = spawn(process.execPath, [
    require.resolve('typescript/bin/tsc'), '-p', path.join(runtimePackage, 'tsconfig.node.json'),
    '--watch', '--preserveWatchOutput',
  ], { cwd: runtimePackage, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  sharedRuntimeCompiler.stdout?.on('data', chunk => process.stdout.write(`[RuntimeApi] ${chunk}`));
  sharedRuntimeCompiler.stderr?.on('data', chunk => process.stderr.write(`[RuntimeApi] ${chunk}`));
  sharedRuntimeCompiler.on('error', error => console.error('[RuntimeApi] Compiler could not start:', error));

  const isWindows = process.platform === 'win32';
  const watcher = chokidar.watch([API_SRC_DIR], {
    ignored: [/node_modules/, /\.test\.ts$/, /\.e2e\.test\.ts$/, /dist\//, /generated\//],
    persistent: true,
    // Native file watching is unreliable on Windows; fall back to polling
    usePolling: isWindows,
    interval: isWindows ? 250 : undefined,
    // Windows file writes can be slower; wait for writes to stabilize
    ...(isWindows && { awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 100 } }),
  });

  let reloadTimeout: NodeJS.Timeout | null = null;
  const pendingChanges = new Set<string>();

  const queueReload = (file: string) => {
    const relative = path.relative(API_SRC_DIR, file);
    console.log(`[HMR] 🔄 ${relative}`);
    pendingChanges.add(file.replace(/\\/g, '/'));

    // Debounce rapid changes
    if (reloadTimeout) clearTimeout(reloadTimeout);
    reloadTimeout = setTimeout(() => {
      const changes = Array.from(pendingChanges);
      pendingChanges.clear();
      void reloadFromChanges(changes);
    }, 100);
  };
  watcher.on('change', queueReload);

  // Shared contracts and provider code live outside api/src. Refresh their
  // CommonJS imports together with the services that consume them.
  const sharedRuntimeWatcher = chokidar.watch(
    [
      path.resolve(__dirname, '../../types/dist/employee-task-delegation.js'),
      path.resolve(__dirname, '../../runtime-api/provider'),
      getSharedRuntimeNodeDirectory(),
    ],
    {
      ignored: [/\.d\.(?:cts|ts)$/],
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 250, pollInterval: 100 },
      usePolling: isWindows,
      interval: isWindows ? 250 : undefined,
    }
  );
  sharedRuntimeWatcher.on('change', queueReload);
  sharedRuntimeWatcher.on('add', queueReload);

  console.log('[HMR Dev] ✅ Ready - edit api/src/* for fast reload');
}

async function loadApp(isInitial: boolean = false) {
  const startTime = Date.now();
  const skipWarmup = process.env.AGLIT_API_HMR_SKIP_WARMUP !== 'false';

  try {
    if (isInitial) {
      console.log('[HMR] Bootstrapping services (first time only)...');
      resetHmrBootstrapState('initial bootstrap');
      const { bootstrapServices } = require('./src/bootstrap');
      cachedServices = await bootstrapServices({ skipWarmup });
      console.log('[HMR] ✅ Services ready');
      try {
        const remoteAccessPort = Number.parseInt(
          process.env.REMOTE_ACCESS_SERVER_PORT || '49118',
          10
        );
        const remoteAccessHost = process.env.REMOTE_ACCESS_HOST || '127.0.0.1';
        const { startRemoteAccessServer } = require('./src/remote-access-server');
        const remoteAccessResult = await startRemoteAccessServer({
          port: remoteAccessPort,
          host: remoteAccessHost,
        });
        remoteAccessHttpServer = remoteAccessResult?.server ?? remoteAccessResult ?? null;
        if (remoteAccessHttpServer) {
          replaceRemoteAccessHttpHandler = installHotSwappableHttpHandler(remoteAccessHttpServer);
        }
        console.log(
          `[HMR] 🔐 Remote access gateway ready at http://${remoteAccessHost}:${remoteAccessPort}`
        );
      } catch (error) {
        console.error('[HMR] ❌ Failed to start remote access gateway:', error);
      }
    }

    // Create fresh Express app with cached services
    const { createApp } = require('./src/server');
    innerApp = await createApp(cachedServices, { hotSwap: routerHotSwap });

    // Initialize voice WebSocket
    const { voiceWebSocketService } = require('./src/services/voice/voice-websocket-service');
    voiceWebSocketService.initialize(wss);
    await reloadRemoteChatServerIfRunning('services reload');

    if (isInitial) {
      startMandatorySttPrewarm();
      try {
        const { prewarmStreamingSTT } = require('./src/services/streaming-stt-bridge');
        prewarmStreamingSTT().catch((err: any) => {
          console.warn('[HMR] Streaming STT prewarm failed:', err.message);
        });
      } catch (err) {
        console.warn('[HMR] Failed to import streaming STT bridge:', err);
      }
    }

    if (isInitial) {
      try {
        localSdkServer = startLocalSdkServer();
        if (localSdkServer?.config?.endpoint) {
          console.log(`[HMR] 🔐 Local SDK IPC ready at ${localSdkServer.config.endpoint}`);
        }
      } catch (error) {
        console.warn('[HMR] ⚠️ Local SDK IPC server failed to start:', error);
      }
    }

    const duration = Date.now() - startTime;
    console.log(`[HMR] ✅ ${isInitial ? 'Loaded' : 'Reloaded'} in ${duration}ms`);
  } catch (error) {
    console.error('[HMR] ❌ Failed:', error);
  }
}

async function reloadApp() {
  const startTime = Date.now();

  try {
    // Clear require cache for API modules
    const cleared = clearApiCache();
    console.log(`[HMR] Cleared ${cleared} cached modules`);

    // Reload the app (services stay cached)
    const { createApp } = require('./src/server');
    innerApp = await createApp(cachedServices, { hotSwap: routerHotSwap });
    await reloadRemoteChatServerIfRunning('app reload');
    attachRemoteGatewayToCurrentServices(cachedServices, 'app reload');

    if (localSdkServer?.config?.transport === 'xpc') {
      const forceXpc = process.env.AGLIT_SDK_XPC_ONLY?.trim() === '1';
      const shouldPreferSocket = !forceXpc && process.env.NODE_ENV !== 'production';
      if (shouldPreferSocket) {
        try {
          stopLocalSdkServer(localSdkServer.server);
          localSdkServer = startLocalSdkServer();
          if (localSdkServer?.config?.endpoint) {
            console.log(`[HMR] 🔐 Local SDK IPC reloaded at ${localSdkServer.config.endpoint}`);
          }
        } catch (error) {
          console.warn('[HMR] ⚠️ Local SDK IPC server failed to restart:', error);
        }
      }
    }

    const duration = Date.now() - startTime;
    console.log(`[HMR] ✅ Reloaded in ${duration}ms`);
  } catch (error) {
    console.error('[HMR] ❌ Reload failed:', error);
    // Keep old app running
  }
}

async function reloadRemoteChatServerIfRunning(context: string): Promise<void> {
  try {
    const { reloadRemoteChatServerSingleton } = require('./src/remote-chat-server');
    const handle = await reloadRemoteChatServerSingleton();
    if (handle) {
      console.log(`[HMR] Remote chat server handlers refreshed (${context})`);
    }
  } catch (error) {
    console.warn(
      `[HMR] Remote chat server refresh failed (${context}):`,
      error instanceof Error ? error.message : error
    );
  }
}

async function reloadRouters(changedFiles: string[]): Promise<boolean> {
  const routerFiles = changedFiles.filter(file => file.includes('/routers/'));
  if (!routerFiles.length) {
    return false;
  }

  // Clear cache for router files - use basename matching for tsx compatibility
  const routerBasenames = routerFiles.map(f => path.basename(f).replace(/\.ts$/, ''));
  const toDelete: string[] = [];
  for (const key of Object.keys(require.cache)) {
    if (routerBasenames.some(basename => key.includes(basename))) {
      toDelete.push(key);
    }
    // Also clear server.ts since it imports router factories at the top level
    // Without this, the old router factory references are used
    if (key.includes('/api/src/server.ts') || key.includes('/api/src/server.js')) {
      toDelete.push(key);
    }
  }
  for (const key of toDelete) {
    delete require.cache[key];
  }
  console.log(`[HMR] Cleared ${toDelete.length} cached router modules (including server.ts)`);

  try {
    const { buildRouterFactories } = require('./src/server');
    const entries = buildRouterFactories(cachedServices);
    const entryByPath = new Map<string, any>();
    entries.forEach((entry: any) => {
      entryByPath.set(entry.path, entry);
      if (entry.aliases) {
        entry.aliases.forEach((alias: string) => entryByPath.set(alias, entry));
      }
    });

    const builtRouters = new Map<any, any>();
    const swappedPaths: string[] = [];

    for (const file of routerFiles) {
      const basename = path.basename(file);
      const paths = ROUTER_FILE_TO_PATHS[basename];
      if (!paths) {
        return false;
      }

      for (const routerPath of paths) {
        const entry = entryByPath.get(routerPath);
        if (!entry) {
          return false;
        }

        let router = builtRouters.get(entry);
        if (!router) {
          router = entry.build();
          builtRouters.set(entry, router);
        }

        routerHotSwap.swapRouter(routerPath, router);
        swappedPaths.push(routerPath);
      }
    }

    if (swappedPaths.length > 0) {
      console.log(`[HMR] ✅ Swapped routers: ${swappedPaths.join(', ')}`);
      await reloadRemoteChatServerIfRunning('router reload');
      attachRemoteGatewayToCurrentServices(cachedServices, 'router reload');
      return true;
    }
  } catch (error) {
    console.error('[HMR] ❌ Router reload failed:', error);
  }

  return false;
}

async function reloadFirstPartyTools(changedFiles: string[]): Promise<boolean> {
  const toolFiles = changedFiles.filter(file =>
    file.includes('/services/tool/first-party-providers/')
  );
  if (!toolFiles.length) {
    return false;
  }

  // Extract unique provider directories from changed files
  // e.g., /services/tool/first-party-providers/custom/custom-tool.ts -> custom
  const providerDirs = new Set<string>();
  for (const file of toolFiles) {
    const match = file.match(/\/first-party-providers\/([^/]+)\//);
    if (match) {
      providerDirs.add(match[1]);
    }
  }

  // Clear cache for ALL files in affected provider directories, not just the changed files
  // This ensures the provider module that imports the tool is also reloaded
  const providerPatterns = Array.from(providerDirs).map(dir => `/first-party-providers/${dir}/`);
  const clearCount = clearApiCacheForProviderDirs(providerPatterns);
  console.log(
    `[HMR] Cleared ${clearCount} cached modules for providers: ${Array.from(providerDirs).join(', ')}`
  );

  try {
    const toolsProviderService = cachedServices?.toolsProviderService;
    if (!toolsProviderService?.reloadFirstPartyProvidersForPaths) {
      return false;
    }

    const reloaded = await toolsProviderService.reloadFirstPartyProvidersForPaths(toolFiles);
    if (reloaded.length > 0) {
      console.log(`[HMR] ✅ Reloaded tool providers: ${reloaded.join(', ')}`);
      return true;
    }
  } catch (error) {
    console.error('[HMR] ❌ Tool provider reload failed:', error);
  }

  return false;
}

async function reloadServices(changedFiles: string[]): Promise<boolean> {
  const serviceFiles = changedFiles.filter(
    file => isSharedDelegationContractPath(file) || isSharedRuntimeApiPath(file) || isDesktopRuntimePlatformPath(file) ||
      (file.includes('/services/') && !file.includes('/services/tool/first-party-providers/'))
  );
  if (!serviceFiles.length) {
    return false;
  }

  const startTime = Date.now();
  const skipWarmup = process.env.AGLIT_API_HMR_SKIP_WARMUP !== 'false';
  const relativeServices = serviceFiles.map(file =>
    path.relative(API_SRC_DIR, file.replace(/\\/g, '/'))
  );
  console.log(
    `[HMR] 🔄 Services changed (${serviceFiles.length}) - rebooting services: ${relativeServices.join(
      ', '
    )}`
  );

  // Keep the current scheduler alive until the replacement service graph is fully bootstrapped.
  // Stopping it before clearing the module/container caches creates a permanent scheduling gap
  // whenever service HMR fails partway through: the dev-server process remains healthy, but the
  // only scheduler timer has already been disposed.
  const previousTaskScheduler = cachedServices?.taskScheduler;
  const previousDesktopCapturerService = cachedServices?.desktopCapturerService;
  const previousServices = cachedServices;
  let replacementTaskScheduler: any = null;

  // This helper is a module-level singleton rather than a container service. Clear it before
  // evicting the module cache, otherwise every service edit leaves the previous native process
  // alive and the replacement graph starts another one.
  try {
    const {
      shutdownMacWebRtcInputWorker,
    } = require('./src/services/core/desktop/macos-webrtc-input-worker');
    await shutdownMacWebRtcInputWorker?.();
    const {
      shutdownWinWebRtcInputWorker,
    } = require('./src/services/core/desktop/windows-webrtc-input-worker');
    await shutdownWinWebRtcInputWorker?.();
  } catch (error) {
    console.warn(
      '[HMR] Failed to stop macOS input helper before service reload:',
      error instanceof Error ? error.message : error
    );
  }

  await disposeNativeControl('service reload');
  const cleared = clearApiCache();
  console.log(`[HMR] Cleared ${cleared} cached modules for service reload`);

  try {
    resetHmrBootstrapState('service reload');
    const { bootstrapServices } = require('./src/bootstrap');
    const nextServices = await bootstrapServices({ skipWarmup });
    replacementTaskScheduler = nextServices.taskScheduler;

    const { createApp } = require('./src/server');
    const nextApp = await createApp(nextServices, { hotSwap: routerHotSwap });

    // bootstrapServices({ skipWarmup: true }) schedules start() ten seconds later. Start the
    // replacement explicitly once its app graph is ready, before retiring the current scheduler,
    // so service HMR never leaves the healthy dev-server process without a ticking scheduler.
    replacementTaskScheduler?.start();
    cachedServices = nextServices;
    innerApp = nextApp;
    // The remote HTTP server survives service HMR. Its original RemoteAccessService instance
    // does not: resetHmrBootstrapState() clears the dependency container and bootstrapServices()
    // creates a replacement whose gateway readiness starts as `initializing`. Explicitly attach
    // the still-listening gateway to the replacement graph so remote routes do not remain on a
    // permanent 503 after an unrelated source edit.
    attachRemoteGatewayToCurrentServices(nextServices, 'service reload');
    if (previousTaskScheduler && previousTaskScheduler !== nextServices.taskScheduler) {
      previousTaskScheduler.stop('service_handoff');
    }
    if (
      previousDesktopCapturerService &&
      previousDesktopCapturerService !== nextServices.desktopCapturerService
    ) {
      await previousDesktopCapturerService.shutdown();
    }
    if (previousServices && previousServices !== nextServices) {
      await disposeReplacedStorageServices(previousServices, 'service handoff');
    }

    const { voiceWebSocketService } = require('./src/services/voice/voice-websocket-service');
    voiceWebSocketService.initialize(wss);

    // Skip prewarm on HMR reloads - only run on initial server startup
    // (prewarm creates new Gemini sessions which burns API quota)

    const duration = Date.now() - startTime;
    console.log(`[HMR] ✅ Services reloaded in ${duration}ms`);
    return true;
  } catch (error) {
    if (replacementTaskScheduler && replacementTaskScheduler !== previousTaskScheduler) {
      replacementTaskScheduler.stop('service_handoff_failed');
    }
    console.error('[HMR] ❌ Service reload failed:', error);
    return false;
  }
}

async function reloadFromChanges(changedFiles: string[]) {
  const startTime = Date.now();

  const serviceHandled = await reloadServices(changedFiles);
  if (serviceHandled) {
    return;
  }

  const routerHandled = await reloadRouters(changedFiles);
  const toolHandled = await reloadFirstPartyTools(changedFiles);

  const unhandled = changedFiles.filter(file => {
    const isRouter = file.includes('/routers/');
    const isTool = file.includes('/services/tool/first-party-providers/');
    const isService = file.includes('/services/') || isDesktopRuntimePlatformPath(file);
    return !isRouter && !isTool && !isService;
  });

  if (unhandled.length > 0) {
    await reloadApp();
    return;
  }

  if (!routerHandled && !toolHandled) {
    await reloadApp();
    return;
  }

  const duration = Date.now() - startTime;
  console.log(`[HMR] ✅ Granular reload finished in ${duration}ms`);
}

// Graceful shutdown
async function shutdown() {
  console.log('[HMR Dev] Shutting down...');
  stopSharedRuntimeCompiler();
  await disposeNativeControl('dev server shutdown');
  if (cachedServices?.taskScheduler) {
    cachedServices.taskScheduler.stop();
  }
  if (cachedServices?.desktopCapturerService) {
    try {
      await cachedServices.desktopCapturerService.shutdown();
    } catch (error) {
      console.warn('[HMR Dev] Failed to shutdown WindowRecordingService:', error);
    }
  }
  await disposeReplacedStorageServices(cachedServices, 'dev server shutdown');
  stopLocalSdkServer(localSdkServer?.server ?? null);
  remoteAccessHttpServer?.close();
  httpServer?.close();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('uncaughtException', error => {
  console.error('[HMR Dev] ❌ Uncaught exception:', error);
});
process.on('unhandledRejection', error => {
  console.error('[HMR Dev] ❌ Unhandled rejection:', error);
});
process.on('exit', code => {
  stopSharedRuntimeCompiler();
  console.log(`[HMR Dev] 🧹 Process exit (${code ?? 0})`);
});

startDevServer().catch(err => {
  console.error('[HMR Dev] Failed:', err);
  process.exit(1);
});
