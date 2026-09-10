import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { FileStorageManager } from '../core/file-storage-manager';

const MODEL_PROXY_TOKEN_PREFIX = 'aglit_model_proxy_v1';

export type AglitModelProxyTokenSource =
  | 'request-scoped'
  | 'env'
  | 'managed-device-identity'
  | 'desktop-oauth'
  | 'local-dev-worker-identity';

export type AglitModelProxyTokenResolution = {
  token: string | null;
  source: AglitModelProxyTokenSource | null;
  diagnostics: {
    hasRequestScopedToken: boolean;
    hasEnvToken: boolean;
    hasManagedDeviceIdentityToken: boolean;
    managedDeviceSigningSecretSource: 'env' | 'managed-secret-file' | null;
    hasDesktopOAuthToken: boolean;
    hasLocalDevWorkerIdentityKey: boolean;
    managedDeviceId: string | null;
    localDevIdentitySource: string | null;
    localDevIdentityEmailDomain: string | null;
    unavailableReasons: string[];
  };
};

export const normalizeRequestScopedAccessToken = (
  value: string | null | undefined
): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.replace(/^Bearer\s+/i, '');
};

const getEmailDomainForDiagnostics = (email: string | null | undefined): string | null => {
  const normalized = email?.trim().toLowerCase();
  const at = normalized?.lastIndexOf('@') ?? -1;
  if (!normalized || at < 0 || at === normalized.length - 1) {
    return null;
  }
  return normalized.slice(at + 1);
};

const base64UrlEncode = (input: string | Buffer): string =>
  Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

const resolveManagedModelProxyDeviceId = (): string | null => {
  const deviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim();
  return deviceId || null;
};

const readManagedModelProxySigningSecret = (): {
  secret: string | null;
  unavailableReason: string | null;
} => {
  if (process.platform === 'win32' || process.env.AGLIT_MANAGED_DEVICE !== '1') {
    return { secret: null, unavailableReason: 'managed_secret_file_not_applicable' };
  }

  const configuredPath = process.env.AGLIT_CODEX_SIGNED_PROXY_ENV_FILE?.trim();
  const secretPath =
    configuredPath || path.join(os.homedir(), '.aglit-ai', 'codex-proxy-secrets.env');
  let secretFileDescriptor: number | null = null;
  try {
    secretFileDescriptor = fs.openSync(secretPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(secretFileDescriptor);
    const currentUid = typeof process.getuid === 'function' ? process.getuid() : null;
    if (
      !stat.isFile() ||
      (stat.mode & 0o077) !== 0 ||
      (currentUid !== null && stat.uid !== currentUid)
    ) {
      return { secret: null, unavailableReason: 'managed_secret_file_permissions_invalid' };
    }
    const line = fs
      .readFileSync(secretFileDescriptor, 'utf8')
      .split(/\r?\n/)
      .find(candidate => candidate.startsWith('AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY='));
    const secret = line?.slice(line.indexOf('=') + 1).trim() || null;
    return secret
      ? { secret, unavailableReason: null }
      : { secret: null, unavailableReason: 'managed_secret_file_key_missing' };
  } catch {
    return { secret: null, unavailableReason: 'managed_secret_file_unavailable' };
  } finally {
    if (secretFileDescriptor !== null) {
      fs.closeSync(secretFileDescriptor);
    }
  }
};

export const createLocalDevModelProxyAccessToken = (params: {
  secretMaterial?: string | null;
  email?: string | null;
  userId?: string | null;
  deviceId?: string | null;
}): string | null => {
  const secret = params.secretMaterial?.trim();
  const email = params.email?.trim().toLowerCase() || null;
  const deviceId = params.deviceId?.trim() || null;
  if (!secret || secret.length < 32 || (!email && !deviceId)) {
    return null;
  }

  const payload = {
    scope: 'model-proxy',
    ...(email ? { email } : {}),
    ...(params.userId?.trim() ? { userId: params.userId.trim() } : {}),
    ...(deviceId ? { deviceId } : {}),
    nonce: crypto.randomUUID(),
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = crypto.createHmac('sha256', secret).update(encodedPayload).digest();
  return `${MODEL_PROXY_TOKEN_PREFIX}.${encodedPayload}.${base64UrlEncode(signature)}`;
};

const resolveLocalDevModelProxyIdentity = async (
  storageManager: FileStorageManager
): Promise<{ email: string; userId?: string; source: string } | null> => {
  const envEmail =
    process.env.AGLIT_DEV_MODEL_PROXY_EMAIL?.trim() ||
    process.env.AGLIT_MODEL_PROXY_DEV_EMAIL?.trim() ||
    process.env.AGLIT_PUBLIC_MODEL_PROXY_EMAIL?.trim();
  if (envEmail) {
    return {
      email: envEmail,
      ...(process.env.AGLIT_DEV_MODEL_PROXY_USER_ID?.trim()
        ? { userId: process.env.AGLIT_DEV_MODEL_PROXY_USER_ID.trim() }
        : {}),
      source: 'env',
    };
  }

  try {
    const oauthStorage = await storageManager.get<{
      userSessions?: Record<
        string,
        {
          user?: { email?: string; userId?: string };
          session?: { isActive?: boolean; lastActivity?: string; createdAt?: string };
        }
      >;
    }>('oauth', 'sessions');
    const sessions = Object.values(oauthStorage?.userSessions ?? {}).filter(session =>
      Boolean(session?.user?.email?.trim())
    );
    const activeSessions = sessions.filter(session => session.session?.isActive === true);
    const candidates = activeSessions.length > 0 ? activeSessions : sessions;
    const sortedCandidates = [...candidates].sort((left, right) => {
      const leftTime = Date.parse(left.session?.lastActivity ?? left.session?.createdAt ?? '') || 0;
      const rightTime =
        Date.parse(right.session?.lastActivity ?? right.session?.createdAt ?? '') || 0;
      return rightTime - leftTime;
    });
    const session = sortedCandidates[0];
    const email = session?.user?.email?.trim();
    if (email) {
      return {
        email,
        ...(session.user?.userId?.trim() ? { userId: session.user.userId.trim() } : {}),
        source: activeSessions.length > 0 ? 'active-oauth-session' : 'stored-oauth-session',
      };
    }
  } catch {}

  return { email: 'local@aglit.ai', source: 'default-local-user' };
};

export const resolveAglitPublicModelProxyAccessToken = async (
  storageManager: FileStorageManager,
  requestScopedAccessToken?: string | null,
  options?: {
    allowDesktopTokenFallback?: boolean;
  }
): Promise<AglitModelProxyTokenResolution> => {
  const diagnostics: AglitModelProxyTokenResolution['diagnostics'] = {
    hasRequestScopedToken: false,
    hasEnvToken: false,
    hasManagedDeviceIdentityToken: false,
    managedDeviceSigningSecretSource: null,
    hasDesktopOAuthToken: false,
    hasLocalDevWorkerIdentityKey: false,
    managedDeviceId: null,
    localDevIdentitySource: null,
    localDevIdentityEmailDomain: null,
    unavailableReasons: [],
  };
  const requestToken = normalizeRequestScopedAccessToken(requestScopedAccessToken);
  if (requestToken) {
    diagnostics.hasRequestScopedToken = true;
    return { token: requestToken, source: 'request-scoped', diagnostics };
  }
  diagnostics.unavailableReasons.push('missing_request_scoped_model_proxy_token');

  if (options?.allowDesktopTokenFallback === false) {
    diagnostics.unavailableReasons.push('desktop_token_fallback_disabled');
    return { token: null, source: null, diagnostics };
  }

  const envToken = process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim();
  if (envToken) {
    diagnostics.hasEnvToken = true;
    return { token: envToken.replace(/^Bearer\s+/i, ''), source: 'env', diagnostics };
  }
  diagnostics.unavailableReasons.push('missing_aglit_public_api_access_token_env');

  // Automatic task/report wakes have no request token. Refresh the desktop's
  // existing user credential before considering legacy local signing material,
  // which may no longer match the worker after trust-key rotation.
  try {
    const { UserOAuthRouter } = await import('../../routers/user-oauth-router');
    const desktopOAuthToken =
      await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(storageManager);
    if (desktopOAuthToken) {
      diagnostics.hasDesktopOAuthToken = true;
      return { token: desktopOAuthToken, source: 'desktop-oauth', diagnostics };
    }
    diagnostics.unavailableReasons.push('missing_active_desktop_oauth_session');
  } catch {
    diagnostics.unavailableReasons.push('desktop_oauth_token_unavailable');
  }

  const managedDeviceId = resolveManagedModelProxyDeviceId();
  diagnostics.managedDeviceId = managedDeviceId;
  const envManagedDeviceSigningSecret =
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim() || null;
  const fileManagedDeviceSigningSecret = envManagedDeviceSigningSecret
    ? { secret: null, unavailableReason: null }
    : readManagedModelProxySigningSecret();
  const managedDeviceSigningSecret =
    envManagedDeviceSigningSecret ?? fileManagedDeviceSigningSecret.secret;
  if (managedDeviceId && managedDeviceSigningSecret) {
    const token = createLocalDevModelProxyAccessToken({
      secretMaterial: managedDeviceSigningSecret,
      deviceId: managedDeviceId,
    });
    if (token) {
      diagnostics.hasManagedDeviceIdentityToken = true;
      diagnostics.managedDeviceSigningSecretSource = envManagedDeviceSigningSecret
        ? 'env'
        : 'managed-secret-file';
      return { token, source: 'managed-device-identity', diagnostics };
    }
    diagnostics.unavailableReasons.push('managed_device_model_proxy_token_create_failed');
  } else if (managedDeviceId) {
    diagnostics.unavailableReasons.push(
      fileManagedDeviceSigningSecret.unavailableReason ||
        'missing_managed_device_model_proxy_signing_secret'
    );
  } else {
    diagnostics.unavailableReasons.push('missing_managed_device_model_proxy_device_id');
  }

  if (process.env.NODE_ENV !== 'production') {
    const workerIdentitySecret = process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim();
    diagnostics.hasLocalDevWorkerIdentityKey = Boolean(workerIdentitySecret);
    if (!workerIdentitySecret) {
      diagnostics.unavailableReasons.push('missing_local_dev_worker_identity_secret');
      return { token: null, source: null, diagnostics };
    }

    const identity = await resolveLocalDevModelProxyIdentity(storageManager);
    diagnostics.localDevIdentitySource = identity?.source ?? null;
    diagnostics.localDevIdentityEmailDomain = getEmailDomainForDiagnostics(identity?.email);
    const token = createLocalDevModelProxyAccessToken({
      secretMaterial: workerIdentitySecret,
      email: identity?.email,
      userId: identity?.userId,
    });
    if (token) {
      return { token, source: 'local-dev-worker-identity', diagnostics };
    }
    diagnostics.unavailableReasons.push('local_dev_model_proxy_token_create_failed');
  }

  return { token: null, source: null, diagnostics };
};
