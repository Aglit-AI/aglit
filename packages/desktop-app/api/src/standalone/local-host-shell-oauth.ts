import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  getAllowedLocalPublicApiOrigins,
  getLocalAppPublicOrigin,
  getLocalDesktopRuntimeOrigin,
} from '@aglit-ai/types';
import { createDesktopPublicApiClient } from '../utils/public-api-client';
import {
  OAuthStorageHelper,
  type UserOAuthSession,
  type UnifiedOAuthStorage,
} from '../services/core/oauth-storage-schema';
import { assertIsolatedHostProfile, type LocalHostShellOptions } from './local-host-shell';
import { readNativePhysicalHost } from '../services/user/local-host-hardware';

const LOGIN_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
];
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

export function assertUnmanagedHostShellEnvironment(): void {
  if (
    process.env.NODE_ENV !== 'development' ||
    ['AGLIT_MANAGED_DEVICE', 'AGLIT_MANAGED_RUNTIME', 'AGLIT_LOCAL_GUEST'].some(
      k => process.env[k] === '1'
    ) ||
    [
      'AGLIT_MANAGED_DEVICE_ID',
      'AGLIT_REMOTE_ACCESS_DEVICE_ID',
      'AGLIT_DEPLOY_GENERATION_ID',
      'AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT',
    ].some(k => Boolean(process.env[k])) ||
    ['AGLIT_REMOTE_ACCESS_ENABLED', 'AGLIT_REMOTE_TUNNELS_ENABLED'].some(
      k => process.env[k] !== '0'
    )
  ) {
    throw new Error('Explicit unmanaged non-production host environment required');
  }
}

/** Fresh process only. Never import/copy an installed profile or SDK credential. */
export function createFreshHostShellProfile(): string {
  assertUnmanagedHostShellEnvironment();
  if (process.env.AGLIT_USER_DATA_PATH || process.env.AGLIT_API_SDK_IPC_CONFIG_PATH) {
    throw new Error('Inherited runtime storage or SDK identity is forbidden');
  }
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-local-host-shell-'));
  fs.chmodSync(root, 0o700);
  const sdkPath = path.join(root, 'local-sdk.json');
  fs.writeFileSync(
    sdkPath,
    JSON.stringify({ token: crypto.randomBytes(32).toString('base64url') }),
    { flag: 'wx', mode: 0o600 }
  );
  process.env.AGLIT_USER_DATA_PATH = root;
  process.env.AGLIT_API_SDK_IPC_CONFIG_PATH = sdkPath;
  return root;
}

export function resolveIsolatedLoginRedirect(): URL {
  // Reuse authoritative configured dev origins; never widen public API allowlists.
  const redirect = new URL('/oauth/google/callback', getLocalDesktopRuntimeOrigin('127.0.0.1'));
  const port = Number(redirect.port);
  if (
    redirect.protocol !== 'http:' ||
    redirect.hostname !== '127.0.0.1' ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    (port >= 49100 && port <= 49399)
  ) {
    throw new Error('Dedicated non-supervisor development callback port required');
  }
  return redirect;
}

export function resolveIsolatedLoginGateway(): string {
  const configured = process.env.AGLIT_PUBLIC_API_URL;
  if (!configured) throw new Error('Explicit development Aglit public API required');
  const gateway = new URL(configured);
  const allowed = [...getAllowedLocalPublicApiOrigins(), getLocalAppPublicOrigin()];
  if (
    gateway.username ||
    gateway.password ||
    gateway.search ||
    gateway.hash ||
    gateway.pathname !== '/' ||
    !allowed.some(v => new URL(v).origin === gateway.origin)
  ) {
    throw new Error('Only the configured non-production Aglit gateway is allowed');
  }
  return gateway.origin;
}

/** Native-only coordinator. Browser controls open authUrl; no shell open/focus calls. */
export async function startIsolatedHostOwnerSignIn(options: LocalHostShellOptions) {
  assertUnmanagedHostShellEnvironment();
  assertIsolatedHostProfile(options);
  await readNativePhysicalHost();
  const existing = await options.storageManager.get<UnifiedOAuthStorage>(
    OAuthStorageHelper.STORAGE_KEY,
    'sessions'
  );
  if (existing && Object.keys(existing.userSessions).length) {
    throw new Error('Fresh empty owner storage required');
  }
  const clientId = process.env.GOOGLE_LOGIN_CLIENT_ID?.trim();
  if (!clientId || !clientId.endsWith('.apps.googleusercontent.com')) {
    throw new Error('Explicit development Google login client configuration required');
  }
  const redirect = resolveIsolatedLoginRedirect();
  const gateway = resolveIsolatedLoginGateway();
  const state = crypto.randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + LOGIN_TIMEOUT_MS;
  let consumed = false;
  let closed = false;
  const lifetime: { timer?: ReturnType<typeof setTimeout> } = {};
  let resolveCompletion!: () => void;
  let rejectCompletion!: (error: Error) => void;
  const completion = new Promise<void>((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });
  // A caller may not start awaiting until after canonical browser target provisioning.
  void completion.catch(() => undefined);
  const router = express();
  router.disable('x-powered-by');
  router.get(redirect.pathname, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const allowed = new Set(['code', 'state', 'scope', 'authuser', 'prompt']);
    const query = req.query;
    if (
      !['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '') ||
      req.headers.host !== redirect.host ||
      req.headers['transfer-encoding'] ||
      Number(req.headers['content-length'] || 0) > 0 ||
      Object.keys(query).some(k => !allowed.has(k)) ||
      Object.entries(query).some(
        ([k, v]) =>
          typeof v !== 'string' || !v || v.length > (k === 'authuser' || k === 'prompt' ? 32 : 4096)
      ) ||
      typeof query.code !== 'string' ||
      typeof query.state !== 'string'
    ) {
      res.status(400).send('Invalid sign-in callback');
      return;
    }
    const candidate = Buffer.from(query.state);
    const expected = Buffer.from(state);
    if (
      consumed ||
      Date.now() >= expiresAt ||
      candidate.length !== expected.length ||
      !crypto.timingSafeEqual(candidate, expected)
    ) {
      res.status(401).send('Sign-in state unavailable');
      return;
    }
    consumed = true; // Consume before exchange; concurrent/replayed requests cannot write.
    try {
      const response = await createDesktopPublicApiClient(gateway).request(
        '/users/create-with-oauth',
        {
          provider: 'google',
          authorizationCode: query.code,
          redirectUri: redirect.href,
          oauthClientId: clientId,
          oauthCredentialSource: 'login_explicit',
        },
        { signal: AbortSignal.timeout(10000) }
      );
      if (!response.ok) throw new Error('Public API exchange denied');
      const data = await response.json();
      const user = data.user;
      if (
        !user ||
        typeof user.id !== 'string' ||
        !user.id ||
        typeof user.email !== 'string' ||
        !user.email ||
        typeof data.accessToken !== 'string' ||
        !data.accessToken ||
        typeof data.expiresIn !== 'number' ||
        !Number.isFinite(data.expiresIn) ||
        data.expiresIn <= 0 ||
        data.expiresIn > 86400 ||
        !Array.isArray(data.scopes) ||
        data.scopes.some((s: unknown) => typeof s !== 'string')
      ) {
        throw new Error('Public API owner session unavailable');
      }
      const now = new Date().toISOString();
      const sessionId = crypto.randomUUID();
      const expiry = new Date(Date.now() + data.expiresIn * 1000).toISOString();
      const owner: UserOAuthSession = {
        sessionId,
        user: {
          id: user.id,
          userId: user.userId || user.id,
          email: user.email,
          firstName: user.firstName || '',
          lastName: user.lastName || '',
          provider: 'google',
          providerId: user.id,
        },
        // Temporary read-only shell needs no offline refresh custody.
        tokens: {
          accessToken: data.accessToken,
          tokenType: 'Bearer',
          expiresAt: expiry,
          scopes: data.scopes,
          scopeKey: 'login',
        },
        session: { createdAt: now, lastActivity: now, expiresAt: expiry, isActive: true },
      };
      if (closed || Date.now() >= expiresAt) throw new Error('Sign-in lifetime ended');
      await options.storageManager.put(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions',
        OAuthStorageHelper.addSession(OAuthStorageHelper.createEmptyStorage(), owner)
      );
      res.status(200).send('Sign-in completed. Return to the isolated host setup.');
      clearTimeout(lifetime.timer);
      resolveCompletion();
    } catch {
      res.status(502).send('Sign-in exchange unavailable');
      clearTimeout(lifetime.timer);
      rejectCompletion(new Error('Isolated sign-in exchange unavailable'));
    }
  });
  router.use((_req, res) => res.status(404).send('Route unavailable'));
  // Exclusive bind: an occupied port is an error; never stop/replace another service.
  const server = router.listen(Number(redirect.port), '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  lifetime.timer = setTimeout(() => {
    closed = true;
    consumed = true;
    rejectCompletion(new Error('Isolated sign-in expired'));
    server.close();
  }, LOGIN_TIMEOUT_MS);
  lifetime.timer.unref();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect.href,
    response_type: 'code',
    scope: LOGIN_SCOPES.join(' '),
    state,
    prompt: 'select_account',
    include_granted_scopes: 'false',
    access_type: 'online',
  });
  const dispose = async () => {
    closed = true;
    consumed = true;
    clearTimeout(lifetime.timer);
    rejectCompletion(new Error('Isolated sign-in closed'));
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  };
  return {
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?' + params,
    redirectUri: redirect.href,
    completion,
    dispose,
  };
}
