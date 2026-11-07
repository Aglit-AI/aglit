/**
 * dev-server.ts
 *
 * Fast development server for the API with quick reloads.
 *
 * Strategy:
 * - HTTP server stays running (no port rebinding)
 * - Services are initialized once on startup
 * - Only explicitly registered router paths accept dependency-scoped replacement
 * - Much faster than full nodemon restarts
 *
 * Usage: npx tsx api/dev-server.ts (this server owns dependency-aware watching)
 */

import '../electron/desktop-environment';
import { configureSourceDevelopmentSdkOperator } from './source-development-sdk-operator';
import { mountSourceDevelopmentModelCatalog } from './source-development-model-catalog';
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
import { getSharedRuntimeNodeDirectory } from './hmr-cache';
import { installHotSwappableHttpHandler } from './hmr-http-handler';
import { captureHotModuleGraph, planHotModuleReload, invalidateHotModules, type HotModuleGraph } from './hmr-module-graph';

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
  process.env.ELECTRON_APP_ID ||= 'ai.aglit.desktop.dev';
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

// Wrapper app that delegates to the current inner app
const wrapperApp = express();
let innerApp: Express | null = null;

class RouterHotSwapRegistry {
  private handlers = new Map<string, any>();
  private sources = new Map<string, Set<string>>();
  private sourceKey(source: string): string {
    const key = source.replace(/\\/g, '/');
    return process.platform === 'win32' ? key.toLowerCase() : key;
  }

  registerFactory(entry: import('./src/server').RouterFactoryEntry) {
    const source = this.sourceKey(entry.sourceFile);
    const paths = this.sources.get(source) ?? new Set<string>();
    for (const mountedPath of [entry.path, ...(entry.aliases ?? [])]) paths.add(mountedPath);
    this.sources.set(source, paths);
  }

  pathsForSource(source: string): string[] {
    return [...(this.sources.get(this.sourceKey(source)) ?? [])];
  }

  acceptsSource(source: string): boolean { return this.pathsForSource(source).length > 0; }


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
  await mountSourceDevelopmentModelCatalog();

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
    ignoreInitial: true,
    // Native file watching is unreliable on Windows; fall back to polling
    usePolling: isWindows,
    interval: isWindows ? 250 : undefined,
    // Windows file writes can be slower; wait for writes to stabilize
    ...(isWindows && { awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 100 } }),
  });

  let reloadTimeout: NodeJS.Timeout | null = null;
  let reloading = false;
  const pendingChanges = new Set<string>();
  const drainReloads = async () => {
    if (reloading) return;
    reloading = true;
    try {
      while (pendingChanges.size) {
        const changes = [...pendingChanges];
        pendingChanges.clear();
        try { await reloadFromChanges(changes); }
        catch (error) { console.error('[HMR] Replacement failed; waiting for the next edit:', error); }
      }
    } finally { reloading = false; }
  };

  const queueReload = (file: string) => {
    const relative = path.relative(API_SRC_DIR, file);
    console.log(`[HMR] 🔄 ${relative}`);
    pendingChanges.add(file.replace(/\\/g, '/'));

    // Debounce rapid changes
    if (reloadTimeout) clearTimeout(reloadTimeout);
    reloadTimeout = setTimeout(() => {
      void drainReloads();
    }, 100);
  };
  watcher.on('change', queueReload);
  watcher.on('add', queueReload);
  watcher.on('unlink', queueReload);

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
  sharedRuntimeWatcher.on('unlink', queueReload);

  console.log('[HMR Dev] ✅ Ready - edit api/src/* for fast reload');
}

async function loadApp(isInitial: boolean = false) {
  const startTime = Date.now();
  const skipWarmup = process.env.AGLIT_API_HMR_SKIP_WARMUP !== 'false';

  try {
    if (isInitial) {
      console.log('[HMR] Bootstrapping services (first time only)...');
      const { bootstrapServices, resetBootstrap } = require('./src/bootstrap');
      resetBootstrap();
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

  // The dependency plan already invalidated affected router modules and their
  // changed imports. Only the factory composition must also be reevaluated.
  invalidateHotModules(Object.keys(require.cache).filter(key =>
    /\/api\/src\/server\.(?:ts|js)$/.test(key.replace(/\\/g, '/'))));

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
    const replacements = new Map<string, any>();

    const { RouteRegistry } = require('./src/utils/route-registry');
    const registry = RouteRegistry.getInstance();
    const prepared = registry.prepareReplacement(routerFiles, () => {
    for (const file of routerFiles) {
      const paths = routerHotSwap.pathsForSource(file);
      if (!paths.length) {
        throw Error('Registered router source unavailable');
      }

      for (const routerPath of paths) {
        const entry = entryByPath.get(routerPath);
        if (!entry) {
          throw Error('Registered router path unavailable');
        }

        let router = builtRouters.get(entry);
        if (!router) {
          router = registry.withRegistrationOwner(entry.sourceFile, entry.build);
          builtRouters.set(entry, router);
        }

        replacements.set(routerPath, router);
        swappedPaths.push(routerPath);
      }
    }

    });

    if (swappedPaths.length > 0) {
      prepared.commit();
      for (const [routerPath, router] of replacements) routerHotSwap.swapRouter(routerPath, router);
      console.log(`[HMR] ✅ Swapped routers: ${swappedPaths.join(', ')}`);
      return true;
    }
  } catch (error) {
    console.error('[HMR] ❌ Router reload failed:', error);
  }

  return false;
}

// Retain module edges while a replacement is broken, so a corrective edit is
// still observed even though its require.cache entry was invalidated.
let servingModuleGraph: HotModuleGraph = new Map();
async function reloadFromChanges(changedFiles: string[]) {
  const startTime = Date.now();
  servingModuleGraph = captureHotModuleGraph(servingModuleGraph);
  const reloadable = (file: string) =>
    file.startsWith(API_SRC_DIR.replace(/\\/g, '/') + '/') &&
    !file.includes('/services/') && !file.includes('/runtime/') &&
    !/\/utils\/(?:base-router|route-registry)\.(?:ts|js)$/.test(file);
  const plan = planHotModuleReload(changedFiles, servingModuleGraph,
    file => routerHotSwap.acceptsSource(file), reloadable);
  if (!plan.invalidated.length && !plan.unaccepted.length) {
    console.log(`[HMR] No registered path uses these files (${plan.unused.length} unloaded files)`);
    return;
  }
  // Never replace services, the application, gateways or native control as a
  // fallback. Global code must be adopted in an explicit owned restart.
  if (plan.unaccepted.length || !plan.boundaries.length) {
    console.log('[HMR] Outside registered path boundaries; keeping all handlers and services. Explicit restart required:',
      plan.unaccepted.map(file => path.relative(API_SRC_DIR, file)).join(', '));
    return;
  }
  invalidateHotModules(plan.invalidated);
  if (!await reloadRouters(plan.boundaries)) {
    throw Error('Registered path replacement rejected; previous handlers retained');
  }
  servingModuleGraph = captureHotModuleGraph();
  console.log(`[HMR] Accepted only registered paths for ${plan.boundaries.length} source modules in ${Date.now() - startTime}ms`);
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
