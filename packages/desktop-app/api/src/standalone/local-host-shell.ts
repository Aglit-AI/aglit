import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { RuntimeApi } from '@aglit-ai/types';
import {
  createOAuthAuthMiddleware,
  type AuthenticatedRequest,
} from '../middleware/oauth-auth-middleware';
import { requireLocalSdkHttpAuthorization } from '../middleware/local-sdk-http-authorization';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import {
  OAuthStorageHelper,
  type UnifiedOAuthStorage,
} from '../services/core/oauth-storage-schema';
import { resolveLocalSdkConfigPath } from '../services/sdk/local-sdk-authorization';
import { readNativePhysicalHost } from '../services/user/local-host-hardware';
import { assertUnmanagedHostShellEnvironment } from './local-host-shell-profile';
import {
  LocalHostShellTargetReceiver,
  LocalHostTargetError,
  parseLocalHostTargetRequest,
} from './local-host-shell-target';

export interface LocalHostShellOptions {
  /** Dedicated owner-only temporary profile; never the installed app's profile. */
  runtimeHome: string;
  rendererDirectory: string;
  storageManager: FileStorageManager;
  /** Native process-owned binding, never populated from HTTP input. */
  targetReceiver?: LocalHostShellTargetReceiver;
}

export function assertIsolatedHostProfile(options: LocalHostShellOptions): void {
  assertUnmanagedHostShellEnvironment();
  const root = path.resolve(options.runtimeHome);
  if (
    path.dirname(root) !== fs.realpathSync(os.tmpdir()) ||
    !path.basename(root).startsWith('aglit-local-host-shell-')
  ) {
    throw new Error('Host shell requires a dedicated temporary profile');
  }
  const stat = fs.lstatSync(root);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    fs.realpathSync(root) !== root ||
    (stat.mode & 0o077) !== 0 ||
    (process.getuid && stat.uid !== process.getuid())
  ) {
    throw new Error('Host shell requires a private canonical profile directory');
  }
  if (
    path.resolve(options.storageManager.userDataPath) !== root ||
    path.resolve(process.env.AGLIT_USER_DATA_PATH || '') !== root
  ) {
    throw new Error('Host shell storage must use its isolated profile');
  }
  const sdkPath = path.resolve(resolveLocalSdkConfigPath());
  if (!sdkPath.startsWith(root + path.sep)) {
    throw new Error('Host shell SDK credential must belong to its isolated profile');
  }
  const sdkStat = fs.lstatSync(sdkPath);
  if (
    !sdkStat.isFile() ||
    sdkStat.isSymbolicLink() ||
    (sdkStat.mode & 0o077) !== 0 ||
    fs.realpathSync(sdkPath) !== sdkPath ||
    (process.getuid && sdkStat.uid !== process.getuid())
  ) {
    throw new Error('Host shell SDK credential is not protected');
  }
}

/** Separate read-only composition: imports no supervisor, guest, inference or publisher startup. */
export async function createIsolatedLocalHostShell(options: LocalHostShellOptions) {
  assertIsolatedHostProfile(options);
  const host = await readNativePhysicalHost();
  const renderer = fs.realpathSync(options.rendererDirectory);
  if (!fs.statSync(path.join(renderer, 'index.html')).isFile()) {
    throw new Error('Shipped renderer entry is unavailable');
  }
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.use((req, res, next) => {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '')) {
      res.status(403).json({ error: 'local_host_required' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (
      (req.method !== 'GET' &&
        !(req.method === 'POST' && req.path === '/local-host-shell/target')) ||
      Object.keys(req.query).length ||
      (req.method === 'GET' &&
        (Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding']))
    ) {
      res.status(400).json({ error: 'read_only_shell' });
      return;
    }
    next();
  });
  // The existing consolidated boundaries authorize both API and renderer assets.
  app.use(
    requireLocalSdkHttpAuthorization,
    createOAuthAuthMiddleware({ storageManager: options.storageManager, autoRefresh: false })
  );
  app.use((req: AuthenticatedRequest, res, next) => {
    const session = req.userSession;
    const now = Date.now();
    if (
      !session?.session.isActive ||
      session.user.id !== req.userId ||
      !session.user.email ||
      !Number.isFinite(Date.parse(session.tokens.expiresAt)) ||
      Date.parse(session.tokens.expiresAt) <= now ||
      !Number.isFinite(Date.parse(session.session.expiresAt)) ||
      Date.parse(session.session.expiresAt) <= now
    ) {
      res.status(401).json({ error: 'live_local_owner_required' });
      return;
    }
    next();
  });
  app.get('/local-host-shell/metadata', (req: AuthenticatedRequest, res) => {
    const metadata: RuntimeApi.LocalHostShellMetadata = {
      surface: 'isolated-local-host',
      host,
      owner: { id: req.userSession!.user.id, email: req.userSession!.user.email },
      capabilities: {
        configuration: false,
        onDevice: false,
        guestActivation: false,
        inference: false,
        publishing: false,
      },
    };
    res.json(metadata);
  });
  // Parse only after the consolidated SDK/OAuth/live-owner boundaries. No launch
  // or target lookup occurs for unauthenticated, expired or unknown input.
  app.post(
    '/local-host-shell/target',
    express.json({ limit: '1kb', strict: true }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const request = parseLocalHostTargetRequest(req.body);
        if (!options.targetReceiver) {
          res.status(503).json({ error: 'native_target_binding_unavailable' });
          return;
        }
        const authenticated = req.userSession!;
        res.json(
          await options.targetReceiver.execute(authenticated.user.id, request, async () => {
            // Recheck inside the serialized operation, before native target effects.
            assertUnmanagedHostShellEnvironment();
            const storage = await options.storageManager.get<UnifiedOAuthStorage>(
              OAuthStorageHelper.STORAGE_KEY,
              'sessions'
            );
            const live = Object.values(storage?.userSessions || {}).filter(
              session =>
                session.user.id === authenticated.user.id &&
                session.tokens.accessToken === authenticated.tokens.accessToken &&
                session.session.isActive &&
                Boolean(session.user.email) &&
                Date.parse(session.tokens.expiresAt) > Date.now() &&
                Date.parse(session.session.expiresAt) > Date.now()
            );
            if (live.length !== 1) throw new LocalHostTargetError(401, 'live_local_owner_required');
          })
        );
      } catch (error) {
        res.status(error instanceof LocalHostTargetError ? error.status : 503).json({
          error:
            error instanceof LocalHostTargetError ? error.message : 'native_target_unavailable',
        });
      }
    }
  );
  app.get('/setup/local-employee', (_req, res) => res.sendFile(path.join(renderer, 'index.html')));
  // Assets are authenticated and limited to real shipped files; no SPA/API fallback.
  app.use(
    '/assets',
    express.static(path.join(renderer, 'assets'), { fallthrough: false, dotfiles: 'deny' })
  );
  app.use((_req, res) => res.status(404).json({ error: 'shell_route_unavailable' }));
  app.use(
    (
      _error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      res.status(400).json({ error: 'invalid_shell_request' });
    }
  );
  return app;
}

/** OS-selected loopback port; caller owns and closes this server. No fixed service takeover. */
export async function startIsolatedLocalHostShell(options: LocalHostShellOptions) {
  const app = await createIsolatedLocalHostShell(options);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
