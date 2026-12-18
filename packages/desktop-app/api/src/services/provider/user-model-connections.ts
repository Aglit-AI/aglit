import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import { localGrantModels, localGrantedCredential, publishProviderAccountsChanged, syncProviderGrants } from './provider-account-grants';
import { providerCatalogFolder } from './provider-catalog-folder';
import { restoreConsumerVoiceAccounts, selectedConsumerVoiceConnection, prepareConsumerVoiceConnection } from './consumer-voice-connections';
import { container } from 'tsyringe';
import { SystemSettingsService } from '../system-settings-service';
import type { EmployeeManagementService } from '../agent/employee-management-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { customModelConnections } from './custom-model-connections';
import { AGLIT_ACCOUNT_POOL_CONNECTION_ID, aglitAccountPoolConnections } from './aglit-account-pool-connection';
import { ModelConnectionService, localAccountHandling, type ModelAccessCredential } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { RuntimeApi } from '@aglit-ai/types';
import { readLocalModelConnections } from '@aglit-ai/runtime-api/node/providers/local-model-connections';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../core/oauth-storage-schema';
import type { FileStorageManager } from '../core/file-storage-manager';
import { UserOAuthRouter } from '../../routers/user-oauth-router';
import { accountModelEndpoints, privateAccountDeviceChannel } from '../remote/private-account-device-channel';
import { requestPrivateDevice, requestRemoteModel } from './remote-model-connection-client';
import { createLiteLLMAccountTransport } from '@aglit-ai/runtime-api/node/providers/litellm-account-transport';
import { getVenvPythonPath } from '../../utils/python-env';
import { ensureModelPythonRuntime } from '../../utils/model-python-runtime';

import { createTeamPoolConnection, migrateTeamAccountPool } from './team-model-account-pool';
import {currentApplicationAuthorization} from '../user/account-server-service';

// A second broker can hold a Codex refresh lock for its entire lifetime. A failed
// two-second wait is only a scheduling hint for the same mounted pool, never a grant.
const busyCodex = new WeakMap<FileStorageManager, {
  ownerId: string; sessionId: string; signal: AbortSignal; retryAt: Map<string, number>;
}>();
export function registerCodexPoolReads(storage: FileStorageManager, owner: { ownerId: string; sessionId: string }, signal: AbortSignal) {
  const retryAt = new Map<string, number>();
  busyCodex.set(storage, { ownerId: owner.ownerId, sessionId: owner.sessionId, signal, retryAt });
  return (id: string, error?: unknown) => {
    if ((error as { code?: string } | undefined)?.code === 'AGLIT_CODEX_REFRESH_BUSY')
      retryAt.set(id, performance.now() + 30_000);
    else retryAt.delete(id);
  };
}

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
      !Number.isFinite(Date.parse(current.tokens.expiresAt)) || Date.parse(current.tokens.expiresAt) <= Date.now()) throw Object.assign(
        Error('Model account owner sign-in required'), { code: 'MODEL_OWNER_SIGN_IN_REQUIRED' }
      );
  return { ownerId: current.user.id, email: current.user.email.trim().toLowerCase(), token, sessionId: current.sessionId, oauthAccessToken: current.tokens.accessToken };
}
export async function userModelConnections(storage: FileStorageManager, expectedEmail?: string) {
  const owner = await currentModelOwner(storage);
  void import('./codex-memory-backend-server')
    .then(({ ensureCodexNativeMemoryBackend }) => ensureCodexNativeMemoryBackend(storage)).catch(() => undefined);
  if (expectedEmail && owner.email !== expectedEmail) throw Error('Model account owner required');
  const identity = async () => { const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId || current.email !== owner.email) throw Error('Model account changed'); return current; };
  const assertOwner = async () => { await identity(); };
  const employees=container.resolve<EmployeeManagementService>('EmployeeManagementService');
  const installed=await employees.getInstalledEmployeeScope(getLocalSessionDeviceId());
  const employee=installed?await employees.getAgent(installed.employeeId,{skipProviderHydration:true}):null;
  await assertOwner();
  const migrateLegacyPool = () => migrateTeamAccountPool(storage, owner, assertOwner, async (poolIds, poolId) => {
    await employees.migrateModelPoolSelections(poolIds, poolId, assertOwner);
    const system = container.resolve(SystemSettingsService);
    const settings = await system.getSettings();
    const current = settings.providerSettings?.chatEndpointId;
    if (current && poolIds.includes(current)) {
      await assertOwner();
      await system.updateSettings({ providerSettings: { ...settings.providerSettings, chatEndpointId: poolId, useModelProxy: true } });
    }
  });
  const local = async (connectionIds?: readonly string[], codexModel?: string, options?: { deviceOnly?: boolean }) => {
    // An exact managed grant cannot use a browser Voice profile or a custom endpoint.
    // Keep the ordinary account lookup, owner checks and device-signed grant below.
    const managedOnly = !options?.deviceOnly && connectionIds?.length === 1 && connectionIds[0] === AGLIT_ACCOUNT_POOL_CONNECTION_ID;
    if (!managedOnly) await restoreConsumerVoiceAccounts(storage, owner, assertOwner);
    const accounts = await readLocalModelConnections(owner.ownerId, connectionIds, codexModel);
    const endpoints = managedOnly ? [] : await customModelConnections({ assertOwner,ownerEmail:owner.email,ownerId:owner.ownerId,connectionIds,
      readEndpoints: async () => (await container.resolve(SystemSettingsService).getSettings()).providerSettings?.customEndpoints ?? [] });
    const aglitPool = options?.deviceOnly ? [] : await aglitAccountPoolConnections({ userDataPath: storage.userDataPath, assertOwner, connectionIds });
    return [...accounts, ...endpoints, ...aglitPool];
  };
  // Pool membership follows the declared provider row: a Claude Code login never joins a pool.
  const poolLocal: typeof local = async (...args) => (await local(...args)).filter(connection => localAccountHandling(connection).pool);
  const catalogFolder = providerCatalogFolder(storage, owner.ownerId, owner.sessionId, undefined, {
    deviceId: getLocalSessionDeviceId(),
    changed: async () => publishProviderAccountsChanged((await identity()).token),
  });
  const dispatchCredential = async (body: RuntimeApi.ModelResponseRequest, signal: AbortSignal, readBinding: () => Promise<ModelAccessCredential>) => {
    const binding = await readBinding();
    const transport = createLiteLLMAccountTransport({ ownerId: owner.ownerId, accountId: binding.accountId,
      provider: binding.provider, python: getVenvPythonPath('litellm'), prepare: ensureModelPythonRuntime,
      signal, assertOwner, readBinding });
    try {
      const result = await transport.dispatch(Buffer.from(JSON.stringify(body)), signal);
      return { response: result.response, release: async () => { try { await result.release(); } finally { transport.close(); } } };
    } catch (error) { transport.close(); throw error; }
  };
  const service: ModelConnectionService = new ModelConnectionService({ ownerId: owner.ownerId, employee:{name:employee?.name??'This computer',email:owner.email}, scopeId: owner.sessionId, assertOwner,
    syncGrants: (endpoint, onEmptyLease) => syncProviderGrants(storage, owner, endpoint, assertOwner,
      body => requestPrivateDevice({...privateAccountDeviceChannel(storage,endpoint), identity}, 'syncProviderAccountFolder', body, AbortSignal.timeout(15000)),
      undefined, onEmptyLease),
    grantModels: endpoint => localGrantModels(storage, owner, endpoint),
    readGrant: (endpoint, account, model) => localGrantedCredential(storage, owner, endpoint, account, model, assertOwner),
    catalogFolder,
    originalEndpoint: async () => {
      const device = getLocalSessionDeviceId();
      const { fingerprint } = await readRemoteDeviceIdentity(storage.userDataPath);
      await assertOwner();
      return { id: 'remote:' + device, device_id: device, name: 'This computer', identity_fingerprint: fingerprint };
    },
    state: (action,payload) => storage.modelConnections(action,payload),
    dispatchCredential,
    nativeVoiceConnection: async () => { await assertOwner(); return selectedConsumerVoiceConnection(storage, owner); },
    prepareNativeVoice: id => prepareConsumerVoiceConnection(storage, owner, id, assertOwner),
    syncTeamCatalogs: async () => {
      await migrateLegacyPool().catch(async () => { await assertOwner(); });
      await createTeamPoolConnection({ storage, owner, assertOwner, local: poolLocal, syncCatalogs: true, acquireNativeVoice: id => service.acquireNativeVoiceAccount(id), readOwnerToken: async () => (await identity()).token });
    },
    endpoints: async () => { await assertOwner();const endpoints=await accountModelEndpoints(storage, 'owner');await assertOwner();return endpoints; },
    local,
    teamPool: async (connectionId, requestedModel) => {
      // Browser Voice bindings have no text models. Avoid a browser account check
      // on every text lookup and again at dispatch. Keep general and Voice discovery intact.
      const localMembers: typeof poolLocal = async ids => {
        if (!requestedModel || !ids) return poolLocal(ids);
        const text = ids.filter(id => !/^local:voice:(claude|gemini):[a-f0-9]{32}$/.test(id));
        const busy = busyCodex.get(storage);
        if (!busy || busy.signal.aborted || busy.ownerId !== owner.ownerId || busy.sessionId !== owner.sessionId ||
            !busy.retryAt.size || text.length < 2) return poolLocal(text);
        const ready = text.filter(id => (busy.retryAt.get(id) ?? 0) <= performance.now());
        if (ready.length !== text.length && ready.some(id => /^local:codex(?::[a-f0-9]{24})?$/.test(id))) {
          const candidates = await poolLocal(ready);
          if (!busy.signal.aborted && candidates.some(account =>
              /^local:codex(?::[a-f0-9]{24})?$/.test(account.id) && account.available && account.shareable !== false &&
              (account.expiresAt ?? Infinity) > Date.now() &&
              account.models.some(model => model.provider === 'codex' && model.id === requestedModel))) return candidates;
        }
        // No fully admitted alternative. Keep the ordinary lock wait and error path.
        return poolLocal(text);
      };
      try { return await createTeamPoolConnection({ storage, owner, assertOwner, local: localMembers, connectionId, readOwnerToken: async () => (await identity()).token,
        requestedModel, dispatchCredential, acquireNativeVoice: id => service.acquireNativeVoiceAccount(id) }); }
      catch {
        await assertOwner();
        return undefined;
      }
    },
    remote: async (endpoint,path,body,signal,authentication) => {
      await assertOwner();
      return requestRemoteModel({...privateAccountDeviceChannel(storage,endpoint),identity},path,body,signal,authentication);
    },
  });
  return service;
}
