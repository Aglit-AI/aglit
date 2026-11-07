import { ensureModelPythonRuntime } from '../../utils/model-python-runtime';
import { container } from 'tsyringe';
import { SystemSettingsService } from '../system-settings-service';
import { customModelConnections } from './custom-model-connections';
import { createLiteLLMAccountTransport } from '@aglit-ai/runtime-api/node/providers/litellm-account-transport';
import { getVenvPythonPath } from '../../utils/python-env';
import { ModelConnectionService } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import { readLocalModelConnections } from '@aglit-ai/runtime-api/node/providers/local-model-connections';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../core/oauth-storage-schema';
import type { FileStorageManager } from '../core/file-storage-manager';
import { UserOAuthRouter } from '../../routers/user-oauth-router';
import { createDesktopPublicApiClient, createBearerAuthHeaders } from '../../utils/public-api-client';
import { getPublicApiBaseUrl, getAppBaseUrl } from '../../config/remote-config';
import { requestRemoteModel } from './remote-model-connection-client';

import {currentApplicationAuthorization} from '../user/account-server-service';

export async function currentModelOwner(storage: FileStorageManager) {
  const application = await currentApplicationAuthorization(storage);
  if (application) {
    const {session: current, token} = application;
    return {ownerId: current.user.id, email: current.user.email.trim().toLowerCase(), token,
      sessionId: current.sessionId, oauthAccessToken: current.tokens.accessToken};
  }
  const token = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(storage);
  const data = await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
  const current = data && OAuthStorageHelper.getExplicitCurrentSession(data);
  // The canonical refresh owner above validates freshness; the original desktop
  // session timestamp does not revoke an explicitly active refreshed identity.
  if (!token || !current?.session.isActive || current.tokens.accessToken !== token ||
      !Number.isFinite(Date.parse(current.tokens.expiresAt)) || Date.parse(current.tokens.expiresAt) <= Date.now()) throw Error('Model account owner sign-in required');
  return { ownerId: current.user.id, email: current.user.email.trim().toLowerCase(), token, sessionId: current.sessionId, oauthAccessToken: current.tokens.accessToken };
}
export async function userModelConnections(storage: FileStorageManager, expectedEmail?: string) {
  const owner = await currentModelOwner(storage);
  if (expectedEmail && owner.email !== expectedEmail) throw Error('Model account owner required');
  const identity = async () => { const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId || current.email !== owner.email) throw Error('Model account changed'); return current; };
  const assertOwner = async () => { await identity(); };
  const client = createDesktopPublicApiClient();
  return new ModelConnectionService({ ownerId: owner.ownerId, scopeId: owner.sessionId, assertOwner,
    state: (action,payload) => storage.modelConnections(action,payload),
    dispatchCredential: async (read, body, signal) => {
      const first = await read();
      const transport = createLiteLLMAccountTransport({ ownerId: owner.ownerId, accountId: first.accountId,
        provider: first.provider, python: getVenvPythonPath('litellm'), prepare: ensureModelPythonRuntime, signal, assertOwner,
        readBinding: read });
      try {
        const result = await transport.dispatch(Buffer.from(JSON.stringify(body)), signal);
        return { response: result.response, release: async () => { try { await result.release(); } finally { transport.close(); } } };
      } catch (error) { transport.close(); throw error; }
    },
    local: async () => {
      const accounts = await readLocalModelConnections(owner.ownerId);
      const endpoints = await customModelConnections({ assertOwner,
        readEndpoints: async () => (await container.resolve(SystemSettingsService).getSettings()).providerSettings?.customEndpoints ?? [] });
      return [...accounts,...endpoints];
    },
    remote: (endpoint,path,body,signal,authentication) => requestRemoteModel({ endpoint, origin: getPublicApiBaseUrl(), consoleOrigin: getAppBaseUrl(), identity,
      assertDevice: async deviceId => {
        const account = await identity();
        const response = await fetch(client.resolveUrl('/users/me/devices', {}), { headers: createBearerAuthHeaders(account.token), redirect: 'error', signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw Error('Model device access denied');
        const data = await response.json() as { devices?: unknown };
        if (!Array.isArray(data.devices) || data.devices.length > 256 || !data.devices.some((device: any) => device.deviceId === deviceId && !device.localOnly)) throw Error('Registered model device unavailable');
      } },path,body,signal,authentication),
  });
}
