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
import { WebSocketServer } from 'ws';
import express, { type Express } from 'express';
import chokidar from 'chokidar';

const SERVER_PORT = Number(process.env.SERVER_PORT || 49117);
// Always bind to 0.0.0.0 in dev to avoid IPv4/IPv6 issues
// (localhost can resolve to ::1 on macOS, but Electron checks 127.0.0.1)
const SERVER_HOST = '0.0.0.0';

// Disable container prewarming in HMR mode (no Podman required for API dev)
process.env.AGLIT_CONTAINER_WARM_ENABLED = '0';
const API_SRC_DIR = path.resolve(__dirname, 'src');

let httpServer: http.Server;
let wss: WebSocketServer;
let cachedServices: any = null;

// Wrapper app that delegates to the current inner app
const wrapperApp = express();
let innerApp: Express | null = null;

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

/**
 * Clear require cache for all API source files.
 * This forces Node to re-evaluate modules on next require.
 */
function clearApiCache() {
  const toDelete: string[] = [];

  for (const key of Object.keys(require.cache)) {
    // Clear API source files
    if (key.includes('/api/src/') && !key.includes('node_modules')) {
      toDelete.push(key);
    }
    // Also clear router files specifically
    if (key.includes('/routers/')) {
      toDelete.push(key);
    }
  }

  for (const key of toDelete) {
    delete require.cache[key];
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
      wss.handleUpgrade(request, socket, head, (ws) => {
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

  // Watch for changes
  const watcher = chokidar.watch(API_SRC_DIR, {
    ignored: [/node_modules/, /\.test\.ts$/, /\.e2e\.test\.ts$/],
    persistent: true,
  });

  let reloadTimeout: NodeJS.Timeout | null = null;

  watcher.on('change', (file) => {
    const relative = path.relative(API_SRC_DIR, file);
    console.log(`[HMR] 🔄 ${relative}`);

    // Debounce rapid changes
    if (reloadTimeout) clearTimeout(reloadTimeout);
    reloadTimeout = setTimeout(() => reloadApp(), 100);
  });

  console.log('[HMR Dev] ✅ Ready - edit api/src/* for fast reload');
}

async function loadApp(isInitial: boolean = false) {
  const startTime = Date.now();

  try {
    if (isInitial) {
      console.log('[HMR] Bootstrapping services (first time only)...');
      const { bootstrapServices } = require('./src/bootstrap');
      cachedServices = await bootstrapServices({ skipWarmup: false });
      console.log('[HMR] ✅ Services ready');
    }

    // Create fresh Express app with cached services
    const { createApp } = require('./src/server');
    innerApp = await createApp(cachedServices);

    // Initialize voice WebSocket
    const { voiceWebSocketService } = require('./src/services/voice/voice-websocket-service');
    voiceWebSocketService.initialize(wss);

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
    innerApp = await createApp(cachedServices);

    const duration = Date.now() - startTime;
    console.log(`[HMR] ✅ Reloaded in ${duration}ms`);
  } catch (error) {
    console.error('[HMR] ❌ Reload failed:', error);
    // Keep old app running
  }
}

// Graceful shutdown
async function shutdown() {
  console.log('[HMR Dev] Shutting down...');
  if (cachedServices?.taskScheduler) {
    cachedServices.taskScheduler.stop();
  }
  httpServer?.close();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

startDevServer().catch((err) => {
  console.error('[HMR Dev] Failed:', err);
  process.exit(1);
});
