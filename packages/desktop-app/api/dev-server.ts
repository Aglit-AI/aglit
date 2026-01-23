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

import 'reflect-metadata';
import http from 'http';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { exec } from 'child_process';
import { promisify } from 'util';
import { WebSocketServer } from 'ws';
import express, { type Express } from 'express';
import chokidar from 'chokidar';
import {
  startLocalSdkServer,
  stopLocalSdkServer,
  type LocalSdkServerHandle,
} from './src/services/sdk/local-sdk-server';
import { PathManager } from './src/utils/path-manager';

const execAsync = promisify(exec);

const SERVER_PORT = Number(process.env.SERVER_PORT || 49117);
// Always bind to 0.0.0.0 in dev to avoid IPv4/IPv6 issues
// (localhost can resolve to ::1 on macOS, but Electron checks 127.0.0.1)
const SERVER_HOST = '0.0.0.0';

// Disable container prewarming in HMR mode (no Podman required for API dev)
process.env.AGLIT_CONTAINER_WARM_ENABLED = '0';
const API_SRC_DIR = path.resolve(__dirname, 'src');
const PUBLISHED_AGENTS_SRC_DIR = path.resolve(__dirname, '../../published-agents/src');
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
process.env.AGLIT_STT_OWNER = '1';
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

const HMR_PERSISTENT_MODULE_MATCHES = [
  '/api/src/services/stt-bridge',
  '/api/src/services/tool/first-party-providers/system/tools/kokoro-bridge',
  '/api/src/services/tool/first-party-providers/system/tools/kokoro-mlx-bridge',
];

const shouldPersistModule = (modulePath: string): boolean =>
  HMR_PERSISTENT_MODULE_MATCHES.some(match => modulePath.includes(match));

/**
 * Clear require cache for all API source files.
 * This forces Node to re-evaluate modules on next require.
 */
function clearApiCache() {
  const toDelete: string[] = [];

  for (const key of Object.keys(require.cache)) {
    // Clear API source files
    if (key.includes('/api/src/') && !key.includes('node_modules') && !shouldPersistModule(key)) {
      toDelete.push(key);
    }
    // Also clear router files specifically
    if (key.includes('/routers/') && !shouldPersistModule(key)) {
      toDelete.push(key);
    }
  }

  for (const key of toDelete) {
    delete require.cache[key];
  }

  return toDelete.length;
}

function clearApiCacheForPaths(paths: string[]): number {
  if (!paths.length) {
    return 0;
  }

  const normalized = paths.map(entry => entry.replace(/\\/g, '/'));
  const toDelete: string[] = [];

  for (const key of Object.keys(require.cache)) {
    if (!key.includes('/api/src/')) {
      continue;
    }

    if (normalized.some(entry => key.includes(entry)) && !shouldPersistModule(key)) {
      toDelete.push(key);
    }
  }

  for (const key of toDelete) {
    delete require.cache[key];
  }

  return toDelete.length;
}

/**
 * Clear require cache for published-agents modules.
 * This includes both the published-agents dist modules AND
 * desktop-app modules that re-export from published-agents.
 */
function clearPublishedAgentsCache(): number {
  const toDelete: string[] = [];

  for (const key of Object.keys(require.cache)) {
    // Clear published-agents dist modules (both symlink path and resolved path)
    if (
      key.includes('@aglit-ai/published-agents') ||
      key.includes('published-agents/dist') ||
      key.includes('published-agents/src') ||
      key.includes('/packages/published-agents/')
    ) {
      toDelete.push(key);
    }
    // Clear desktop-app modules that import from published-agents
    if (key.includes('/api/src/services/agent/')) {
      toDelete.push(key);
    }
    // Also clear the default-agent-service and any agent-related modules
    if (key.includes('default-agent') || key.includes('root-agent')) {
      toDelete.push(key);
    }
  }

  for (const key of toDelete) {
    delete require.cache[key];
  }

  // Log sample of cleared paths for debugging
  if (toDelete.length > 0) {
    const samples = toDelete.slice(0, 5).map(k => k.split('/').slice(-3).join('/'));
    console.log(`[HMR] Cache sample: ${samples.join(', ')}${toDelete.length > 5 ? '...' : ''}`);
  }

  return toDelete.length;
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

  // Watch for changes in API src and published-agents
  const watcher = chokidar.watch([API_SRC_DIR, PUBLISHED_AGENTS_SRC_DIR], {
    ignored: [/node_modules/, /\.test\.ts$/, /\.e2e\.test\.ts$/, /dist\//, /generated\//],
    persistent: true,
  });

  let reloadTimeout: NodeJS.Timeout | null = null;
  const pendingChanges = new Set<string>();

  watcher.on('change', file => {
    const isPublishedAgents = file.includes('published-agents/src');
    const baseDir = isPublishedAgents ? PUBLISHED_AGENTS_SRC_DIR : API_SRC_DIR;
    const prefix = isPublishedAgents ? 'published-agents/' : '';
    const relative = prefix + path.relative(baseDir, file);
    console.log(`[HMR] 🔄 ${relative}`);
    pendingChanges.add(file.replace(/\\/g, '/'));

    // Debounce rapid changes
    if (reloadTimeout) clearTimeout(reloadTimeout);
    reloadTimeout = setTimeout(() => {
      const changes = Array.from(pendingChanges);
      pendingChanges.clear();
      void reloadFromChanges(changes);
    }, 100);
  });

  console.log('[HMR Dev] ✅ Ready - edit api/src/* or published-agents/src/* for fast reload');
}

async function loadApp(isInitial: boolean = false) {
  const startTime = Date.now();
  const skipWarmup = process.env.AGLIT_API_HMR_SKIP_WARMUP !== 'false';

  try {
    if (isInitial) {
      console.log('[HMR] Bootstrapping services (first time only)...');
      const { bootstrapServices } = require('./src/bootstrap');
      cachedServices = await bootstrapServices({ skipWarmup });
      console.log('[HMR] ✅ Services ready');
    }

    // Create fresh Express app with cached services
    const { createApp } = require('./src/server');
    innerApp = await createApp(cachedServices, { hotSwap: routerHotSwap });

    // Initialize voice WebSocket
    const { voiceWebSocketService } = require('./src/services/voice/voice-websocket-service');
    voiceWebSocketService.initialize(wss);

    if (isInitial) {
      try {
        const { prewarmAgentSessions } = require('./src/services/chat/prewarm-session-service');
        prewarmAgentSessions({
          agentManagementService: cachedServices.agentManagementService,
          storageManager: cachedServices.storageManager,
        }).catch((error: any) => {
          console.warn('[HMR] Prewarm sessions failed:', error);
        });
      } catch (error) {
        console.warn('[HMR] Failed to start prewarm sessions:', error);
      }
    }

    if (isInitial && process.env.AGLIT_API_HMR_SKIP_STT_WARMUP !== 'true') {
      try {
        const { prewarmWhisper } = require('./src/services/stt-bridge');
        prewarmWhisper().catch((err: any) => {
          console.warn('[HMR] STT prewarm failed:', err.message);
        });
      } catch (err) {
        console.warn('[HMR] Failed to import STT bridge:', err);
      }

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

/**
 * Clear require cache for all files in specified provider directories.
 * This ensures both tool files AND provider files that import them are cleared.
 */
function clearApiCacheForProviderDirs(patterns: string[]): number {
  if (!patterns.length) {
    return 0;
  }

  const toDelete: string[] = [];

  for (const key of Object.keys(require.cache)) {
    if (!key.includes('/api/src/')) {
      continue;
    }

    const normalizedKey = key.replace(/\\/g, '/');
    if (patterns.some(pattern => normalizedKey.includes(pattern))) {
      toDelete.push(key);
    }
  }

  for (const key of toDelete) {
    delete require.cache[key];
  }

  return toDelete.length;
}

async function reloadServices(changedFiles: string[]): Promise<boolean> {
  const serviceFiles = changedFiles.filter(
    file => file.includes('/services/') && !file.includes('/services/tool/first-party-providers/')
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

  if (cachedServices?.taskScheduler) {
    cachedServices.taskScheduler.stop();
  }

  const cleared = clearApiCache();
  console.log(`[HMR] Cleared ${cleared} cached modules for service reload`);

  try {
    const { bootstrapServices } = require('./src/bootstrap');
    cachedServices = await bootstrapServices({ skipWarmup });

    const { createApp } = require('./src/server');
    innerApp = await createApp(cachedServices, { hotSwap: routerHotSwap });

    const { voiceWebSocketService } = require('./src/services/voice/voice-websocket-service');
    voiceWebSocketService.initialize(wss);

    // Re-seed prewarm pool after service reloads (service singletons reset)
    try {
      const { prewarmAgentSessions } = require('./src/services/chat/prewarm-session-service');
      prewarmAgentSessions({
        agentManagementService: cachedServices.agentManagementService,
        storageManager: cachedServices.storageManager,
      }).catch((error: any) => {
        console.warn('[HMR] Prewarm sessions failed:', error);
      });
    } catch (error) {
      console.warn('[HMR] Failed to start prewarm sessions:', error);
    }
    // Prewarm only runs on initial server startup

    const duration = Date.now() - startTime;
    console.log(`[HMR] ✅ Services reloaded in ${duration}ms`);
    return true;
  } catch (error) {
    console.error('[HMR] ❌ Service reload failed:', error);
    return false;
  }
}

async function reloadPublishedAgents(changedFiles: string[]): Promise<boolean> {
  const agentFiles = changedFiles.filter(file => file.includes('published-agents/src'));
  if (!agentFiles.length) {
    return false;
  }

  const startTime = Date.now();
  const skipWarmup = process.env.AGLIT_API_HMR_SKIP_WARMUP !== 'false';
  const relativeFiles = agentFiles.map(file =>
    path.relative(PUBLISHED_AGENTS_SRC_DIR, file.replace(/\\/g, '/'))
  );
  console.log(
    `[HMR] 🔄 Published agents changed (${agentFiles.length}) - rebuilding: ${relativeFiles.join(', ')}`
  );

  // Rebuild published-agents package first (TypeScript -> dist)
  const publishedAgentsDir = path.resolve(__dirname, '../../published-agents');
  try {
    console.log('[HMR] Building @aglit-ai/published-agents...');
    await execAsync('pnpm run build', { cwd: publishedAgentsDir });
    console.log('[HMR] ✅ Build complete');
  } catch (buildError: any) {
    console.error('[HMR] ❌ Build failed:', buildError.stderr || buildError.message);
    return false;
  }

  if (cachedServices?.taskScheduler) {
    cachedServices.taskScheduler.stop();
  }

  // Clear both published-agents cache AND api/src cache
  const agentCleared = clearPublishedAgentsCache();
  const apiCleared = clearApiCache();
  console.log(`[HMR] Cleared ${agentCleared} published-agents + ${apiCleared} api modules`);

  // Clear the resolved agent config cache to ensure fresh configs are loaded
  try {
    const { clearResolvedAgentCache } = require('./src/services/agent/agent-management-service');
    clearResolvedAgentCache();
  } catch (e) {
    console.warn('[HMR] Could not clear agent cache:', e);
  }

  try {
    const { bootstrapServices } = require('./src/bootstrap');
    cachedServices = await bootstrapServices({ skipWarmup });

    const { createApp } = require('./src/server');
    innerApp = await createApp(cachedServices, { hotSwap: routerHotSwap });

    const { voiceWebSocketService } = require('./src/services/voice/voice-websocket-service');
    voiceWebSocketService.initialize(wss);

    // Re-seed prewarm pool after published-agent reloads (service singletons reset)
    try {
      const { prewarmAgentSessions } = require('./src/services/chat/prewarm-session-service');
      prewarmAgentSessions({
        agentManagementService: cachedServices.agentManagementService,
        storageManager: cachedServices.storageManager,
      }).catch((error: any) => {
        console.warn('[HMR] Prewarm sessions failed:', error);
      });
    } catch (error) {
      console.warn('[HMR] Failed to start prewarm sessions:', error);
    }

    const duration = Date.now() - startTime;
    console.log(`[HMR] ✅ Published agents reloaded in ${duration}ms`);
    return true;
  } catch (error) {
    console.error('[HMR] ❌ Published agents reload failed:', error);
    return false;
  }
}

async function reloadFromChanges(changedFiles: string[]) {
  const startTime = Date.now();

  // Check for published-agents changes first
  const publishedAgentsHandled = await reloadPublishedAgents(changedFiles);
  if (publishedAgentsHandled) {
    return;
  }

  const serviceHandled = await reloadServices(changedFiles);
  if (serviceHandled) {
    return;
  }

  const routerHandled = await reloadRouters(changedFiles);
  const toolHandled = await reloadFirstPartyTools(changedFiles);

  const unhandled = changedFiles.filter(file => {
    const isRouter = file.includes('/routers/');
    const isTool = file.includes('/services/tool/first-party-providers/');
    const isService = file.includes('/services/');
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
  stopLocalSdkServer(localSdkServer?.server ?? null);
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
  console.log(`[HMR Dev] 🧹 Process exit (${code ?? 0})`);
});

startDevServer().catch(err => {
  console.error('[HMR Dev] Failed:', err);
  process.exit(1);
});
