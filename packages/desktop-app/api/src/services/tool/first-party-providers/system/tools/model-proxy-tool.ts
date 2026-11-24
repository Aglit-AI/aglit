import { listConsumerVoiceProfiles, connectConsumerVoiceAccount, disconnectConsumerVoiceAccount, selectConsumerVoiceConnection } from '../../../../provider/consumer-voice-connections';
import { readAgentModelCatalog, saveAgentModelSelection } from '../../../../provider/agent-model-settings';
import { randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import { buildRemoteBrowserRoutePath, type RegisteredEndpoint } from '@aglit-ai/types';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { SystemSettingsService } from '../../../../system-settings-service';
import { currentModelOwner, userModelConnections } from '../../../../provider/user-model-connections';
import { RemoteAccessService } from '../../../../remote/remote-access-service';
import { getAppBaseUrl } from '../../../../../config/remote-config';
import { prepareSelectedUserModelConnection } from '../../../../provider/model-connection-broker';
import { projectPreferencePrincipal } from '../../../../provider/project-preference-resolution';
import { readTeamAccountPool, teamPoolHost } from '../../../../provider/team-model-account-pool';


const PROVIDER_LOGIN_PROVIDERS = ['claude', 'codex', 'grok', 'muse', 'antigravity'] as const;
const fields: Record<string, string[]> = {
  team_pool_inventory: ['team_id'], team_pool_replace: ['team_id','accounts','expected_revision'],
  team_custom_model_save: ['team_id','endpoint_url','model_id','name','expected_revision'],
  provider_login: ['provider','mode'], discover_local: [],
  voice_profiles: [], connect_voice: ['provider','browser_profile'], disconnect_voice: ['connection_id'], select_voice: ['connection_id'],
  catalog: ['employee_id','use_model_proxy','connection_id','local_only'],
  select: ['employee_id','provider','model_id','use_model_proxy','connection_id'],
  list: [], credentials: [], discover: ['endpoint_url'], save: ['endpoint_url','model_id','endpoint_id','name','select_model'],
  delete: ['connection_id','model_id','expected_revision'],
  configure: ['enabled','connection_id','expected_revision'],
  publish: ['connection_id','model_id','published','expected_revision'],
  register: ['device_id','name','identity_fingerprint','expected_revision'],
};
function endpointUrl(value: unknown) {
  if (typeof value !== 'string') throw Error('Endpoint URL required');
  const url = new URL(value);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      !['localhost','127.0.0.1','[::1]'].includes(url.hostname))
    throw Error('Custom endpoints must run locally and handle their own authentication.');
  url.pathname = url.pathname.replace(/\/+$/,'').replace(/\/v1$/,'');
  return url.href.replace(/\/+$/,'');
}
function modelId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128) throw Error('Invalid model ID');
  return value;
}
async function discover(url: string, timeoutMs = 15000) {
  const response = await fetch(url + '/v1/models', {redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
  if (!response.ok) throw Error('Unable to load endpoint models (HTTP ' + response.status + ')');
  const text = await response.text();
  if (Buffer.byteLength(text) > 262144) throw Error('Model catalog response too large');
  const catalog = JSON.parse(text);
  const source = catalog?.models?.chat ?? (catalog?.object === 'list' ? catalog.data : null);
  if (!Array.isArray(source)) throw Error('Invalid model catalog');
  const models = source.map(value => ({id:modelId(value?.id),displayName:typeof value.displayName === 'string' ? value.displayName : typeof value.name === 'string' ? value.name : value.id}));
  if (new Set(models.map(value => value.id)).size !== models.length) throw Error('Duplicate model IDs');
  return {models,name:typeof catalog.displayName === 'string' ? catalog.displayName : new URL(url).host};
}

/** Well-known loopback ports for local OpenAI-compatible model servers. */
const LOCAL_MODEL_SERVERS: { port: number; name: string }[] = [
  { port: 11434, name: 'Ollama' }, { port: 1234, name: 'LM Studio' }, { port: 8080, name: 'llama.cpp server' },
  { port: 8000, name: 'vLLM' }, { port: 1337, name: 'Jan' }, { port: 4891, name: 'GPT4All' }, { port: 5000, name: 'text-generation-webui' },
];
const LOCAL_DISCOVERY_TIMEOUT_MS = 1500;

/** Probes this device's loopback for model servers in parallel; only servers that list models are returned. */
async function discoverLocalServers(registered: RegisteredEndpoint[]) {
  const added = new Set(registered.flatMap(value => { try { return [endpointUrl(value.endpointUrl)]; } catch { return []; } }));
  const found = await Promise.all(LOCAL_MODEL_SERVERS.map(async ({ port, name }) => {
    const url = 'http://127.0.0.1:' + port;
    try {
      const catalog = await discover(url, LOCAL_DISCOVERY_TIMEOUT_MS);
      if (!catalog.models.length) return null;
      const alternate = 'http://localhost:' + port;
      return { url, name, models: catalog.models.slice(0, 200), added: added.has(url) || added.has(alternate) };
    } catch { return null; }
  }));
  return found.filter((value): value is NonNullable<typeof value> => Boolean(value));
}

/** UI and agents share this owner-scoped implementation. No endpoint secrets
 * enter the tool contract; the local endpoint owns authentication. */
async function performModelProxy(args: Record<string, any>, context?: Parameters<typeof projectPreferencePrincipal>[1]) {
  const operation = args.model_action;
  if (args.action === 'model_proxy_read' && !['list','credentials','catalog','discover','discover_local','voice_profiles','team_pool_inventory'].includes(operation)) throw Error('Read-only model action required');
  const allowed = fields[operation];
  const metadata = ['action','model_action','x_aglit_ai_tool_reason','x_aglit_ai_risk_score','x_aglit_ai_approval_request','x_aglit_ai_tool_approval_image'];
  if (!allowed || Object.keys(args).some(key => !metadata.includes(key) && !allowed.includes(key)))
    throw Error('Invalid or unknown model proxy input');
  const storage = container.resolve(FileStorageManager);
  const owner = await currentModelOwner(storage);
  const assertOwner = async () => {
    const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Model account changed');
  };
  if (operation === 'team_pool_inventory' || operation === 'team_pool_replace') {
    const teamId = args.team_id;
    if (typeof teamId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(teamId)) throw Error('Team required');
    const caller = projectPreferencePrincipal(owner, context);
    const { deviceId, pool } = await teamPoolHost(storage, caller.token, teamId);
    if (operation === 'team_pool_replace') {
      if (!pool.canManage || !Number.isSafeInteger(args.expected_revision) || !Array.isArray(args.accounts))
        throw Error('Current team administrator and pool revision required');
      const result = await readTeamAccountPool(caller.token, teamId, {
        expectedRevision: args.expected_revision, accounts: args.accounts,
      });
      return { action: 'model_proxy', team_pool: result };
    }
    await prepareSelectedUserModelConnection(storage);
    const service = await userModelConnections(storage, pool.canManage && caller.ownerId === owner.ownerId ? undefined : owner.email);
    const assigned = pool.accounts.filter(ref => ref.deviceId === deviceId).map(ref => ref.connectionId);
    const detected = pool.canManage || assigned.length ? await service.detectedAccounts(pool.canManage ? undefined : assigned) : [];
    const current = await teamPoolHost(storage, caller.token, teamId);
    const currentIds = new Set(current.pool.accounts.filter(ref => ref.deviceId === deviceId).map(ref => ref.connectionId));
    return { action: 'model_proxy', team_pool_inventory: detected
      .filter(account => currentIds.has(account.id) || current.pool.canManage && account.models.length)
      .map(account => ({
        connectionId: account.id, name: account.name, providers: [...new Set(account.models.map(model => model.provider))],
        available: account.available && (account.expiresAt ?? Infinity) > Date.now(),
        ...(account.credentialInfo?.email && !account.id.startsWith('local:custom:')
          ? { email: account.credentialInfo.email } : {}),
        ...(account.id.startsWith('local:custom:') ? { models: account.models.map(model => ({ id: model.id, name: model.name })) } : {}),
        ...(account.quota ? { quota: account.quota } : {}),
      })) };
  }
  if (operation === 'provider_login') {
    // Opens the provider's own sign-in on this device; the person completes it here.
    // Only fixed provider CLIs run, and no credential crosses the tool boundary.
    if (!(PROVIDER_LOGIN_PROVIDERS as readonly unknown[]).includes(args.provider)) throw Error('Sign-in on this device supports Claude, Codex, Grok, Muse and Antigravity.');
    if (args.mode !== undefined && args.mode !== 'login' && args.mode !== 'relogin') throw Error('Invalid sign-in mode');
    const caller = projectPreferencePrincipal(owner, context);
    if (caller.ownerId !== owner.ownerId) throw Error('The original model account owner is required for sign-in.');
    const assertLoginOwner = async () => {
      await assertOwner();
      const currentCaller = projectPreferencePrincipal(owner, context);
      if (currentCaller.ownerId !== owner.ownerId) throw Error('The model sign-in owner changed.');
    };
    await assertLoginOwner();
    // Muse and Antigravity need no CLI, and Grok uses its native browser sign-in when its CLI is absent.
    // Claude signs in through the bundled OAuth helper where available, so its models join the catalog.
    const { PathManager } = await import('../../../../../utils/path-manager');
    const oauthAccounts = await import('../../../../../../../electron/computer-use-oauth-accounts');
    const grokCli = args.provider === 'grok' && (() => { try { PathManager.getGrokCliPath(); return true; } catch { return false; } })();
    if (args.provider === 'muse' || args.provider === 'antigravity' || (args.provider === 'grok' && !grokCli) ||
        (args.provider === 'claude' && oauthAccounts.computerUseOAuthLibraryAvailable())) {
      const { startComputerUseOAuthSignIn } = oauthAccounts;
      await startComputerUseOAuthSignIn(storage, args.provider, assertLoginOwner);
    } else {
      const { launchProviderLoginTerminal } = await import('../../../../../routers/setup-router');
      await launchProviderLoginTerminal({ providerId: args.provider, requestedMode: args.mode ?? 'login',
        operator: 'owner-tool', assertOwner: assertLoginOwner, sendAuthSequence: true });
    }
    return { action: 'model_proxy', success: true, provider_login: { provider: args.provider, status: 'started' } };
  }
  if (operation === 'voice_profiles') return { action: 'model_proxy', voice_profiles: listConsumerVoiceProfiles(owner) };
  if (operation === 'connect_voice') {
    const connected = await connectConsumerVoiceAccount(storage, owner, { provider: args.provider, profileId: args.browser_profile }, assertOwner);
    return { action: 'model_proxy', native_voice_connection: connected, snapshot: await (await userModelConnections(storage)).snapshot() };
  }
  if (operation === 'select_voice') {
    if (args.connection_id !== null && typeof args.connection_id !== 'string') throw Error('Native voice account required');
    await selectConsumerVoiceConnection(storage, owner, args.connection_id, assertOwner);
    return { action: 'model_proxy', success: true };
  }
  if (operation === 'disconnect_voice') {
    if (typeof args.connection_id !== 'string') throw Error('Original native voice account required');
    await disconnectConsumerVoiceAccount(storage, owner, args.connection_id, assertOwner);
    return { action: 'model_proxy', success: true, snapshot: await (await userModelConnections(storage)).snapshot() };
  }
  const settings = container.resolve(SystemSettingsService);
  if (operation === 'catalog' || operation === 'select') {
    if (typeof args.employee_id !== 'string' || !args.employee_id) throw Error('Agent required');
    if (operation === 'catalog') return {action:'model_proxy',catalog_result:await readAgentModelCatalog(storage,args.employee_id,{
      useModelProxy:args.use_model_proxy,connectionId:args.connection_id,localOnly:args.local_only === true,
    },assertOwner)};
    const input = {provider:args.provider,model:args.model_id,useModelProxy:args.use_model_proxy,connectionId:args.connection_id};
    return {action:'model_proxy',...await saveAgentModelSelection(storage,args.employee_id,input,assertOwner,true)};
  }
  if (operation === 'discover_local') {
    const registered = (await container.resolve(SystemSettingsService).getSettings()).providerSettings?.customEndpoints ?? [];
    const local_servers = await discoverLocalServers(registered);
    await assertOwner();
    return { action: 'model_proxy', local_servers };
  }
  if (operation === 'discover') {
    const catalog = await discover(endpointUrl(args.endpoint_url));
    await assertOwner();
    return {action:'model_proxy',...catalog};
  }
  await prepareSelectedUserModelConnection(storage);
  const service = await userModelConnections(storage,owner.email);
  if (operation === 'credentials') return {action:'model_proxy',credentials:await service.credentials()};
  if (operation === 'list') {
    const config = await settings.getSettings();
    const access = await container.resolve<RemoteAccessService>('RemoteAccessService').getUserRemoteAccessInfo({repairManagedTunnel:false});
    return {action:'model_proxy',snapshot:await service.snapshot(),anywhere_access:{
      enabled:config.enableAnywhereAccess === true,connected:config.enableAnywhereAccess === true && access.enabled && Boolean(access.tunnelUrl),
      require_two_factor:await settings.isAnywhereAccessTwoFactorRequired(),
      console_url:new URL(buildRemoteBrowserRoutePath('deviceHome', { deviceId: config.remoteAccessDeviceId || undefined }),getAppBaseUrl()).href,
    }};
  }
  if (operation === 'configure') {
    if (typeof args.expected_revision !== 'number' || (typeof args.enabled === 'boolean') === ('connection_id' in args))
      throw Error('Choose either enabled or connection_id and supply expected_revision');
    if ('connection_id' in args && args.connection_id !== null && typeof args.connection_id !== 'string') throw Error('Invalid connection');
    return {action:'model_proxy',snapshot:typeof args.enabled === 'boolean' ? await service.setProxying(args.enabled,args.expected_revision) : await service.prefer(args.connection_id,args.expected_revision)};
  }
  if (operation === 'publish') {
    if (typeof args.published !== 'boolean' || typeof args.expected_revision !== 'number' || typeof args.connection_id !== 'string') throw Error('Invalid publication');
    modelId(args.model_id);
    if (args.published && !(await settings.getSettings()).enableAnywhereAccess) throw Error('Enable Anywhere Access in local settings before sharing models.');
    return {action:'model_proxy',snapshot:await service.publish({connection_id:args.connection_id,model_id:args.model_id,published:args.published,expected_revision:args.expected_revision})};
  }
  if (operation === 'register') {
    for (const key of ['device_id','name','identity_fingerprint']) if (typeof args[key] !== 'string' || !args[key]) throw Error('Invalid proxy registration');
    if (typeof args.expected_revision !== 'number') throw Error('Revision required');
    return {action:'model_proxy',snapshot:await service.register({device_id:args.device_id,name:args.name,identity_fingerprint:args.identity_fingerprint,expected_revision:args.expected_revision})};
  }
  const teamCustom = operation === 'team_custom_model_save' ? await (async () => {
    const teamId = args.team_id;
    if (typeof teamId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(teamId) || !Number.isSafeInteger(args.expected_revision))
      throw Error('Team and current model settings revision required');
    const caller = projectPreferencePrincipal(owner, context);
    const current = await teamPoolHost(storage, caller.token, teamId);
    if (!current.pool.canManage) throw Error('Current team administrator required');
    if (current.pool.revision !== args.expected_revision) throw Error('Model Account Pool changed. Refresh and try again.');
    return { teamId, token: caller.token, ...current };
  })() : undefined;
  const config = await settings.getSettings();
  const existing = config.providerSettings?.customEndpoints ?? [];
  let endpoints: RegisteredEndpoint[];
  let selection: Record<string,string> = {};
  let savedCustomId: string | undefined;
  if (operation === 'save' || teamCustom) {
    const url = endpointUrl(args.endpoint_url), id = modelId(args.model_id);
    const previous = args.endpoint_id ? existing.find(value => value.id === args.endpoint_id) :
      existing.find(value => { try { return !value.headers?.length && endpointUrl(value.endpointUrl) === url; } catch { return false; } });
    if (args.endpoint_id && !previous) throw Error('Endpoint changed. Refresh and retry.');
    if (previous?.headers?.length) throw Error('Credential endpoints must be managed through provider sign-in.');
    if (!teamCustom && !args.endpoint_id && previous?.models?.chat?.some(value => value.id === id)) throw Error('This model is already registered for that endpoint.');
    let catalog: Awaited<ReturnType<typeof discover>> | undefined;
    try { catalog = await discover(url); } catch { /* Manual model IDs are supported. */ }
    const models = new Map((previous?.models?.chat ?? []).map(value => [value.id,value]));
    for (const value of catalog?.models ?? [{id,displayName:id}]) models.set(value.id,value);
    if (!models.has(id)) models.set(id,{id,displayName:id});
    const baseName = previous?.name || args.name || catalog?.name || new URL(url).host;
    if (typeof baseName !== 'string' || !baseName.trim() || baseName.length > 200) throw Error('Invalid endpoint name');
    let name = baseName, suffix = 2;
    while (existing.some(value => value.id !== previous?.id && value.name.toLowerCase() === name.toLowerCase())) name = baseName + ' (' + suffix++ + ')';
    const endpoint: RegisteredEndpoint = {...previous,id:previous?.id ?? randomUUID(),name,endpointUrl:url,
      capabilities:[...new Set([...(previous?.capabilities ?? []),'chat' as const])],headers:[],
      models:{...previous?.models,chat:[...models.values()]},createdAt:previous?.createdAt ?? new Date().toISOString()};
    endpoints = [...existing.filter(value => value.id !== endpoint.id),endpoint];
    if (teamCustom) savedCustomId = endpoint.id;
    if (args.select_model === true) selection = {chatProvider:'custom',chatModel:id,chatEndpointId:endpoint.id};
  } else {
    if (typeof args.connection_id !== 'string' || !args.connection_id.startsWith('local:custom:') || typeof args.expected_revision !== 'number') throw Error('Invalid custom model deletion');
    const id = args.connection_id.slice('local:custom:'.length), model = modelId(args.model_id);
    const endpoint = existing.find(value => value.id === id);
    if (!endpoint?.models?.chat?.some(value => value.id === model)) throw Error('Custom model no longer exists');
    let snapshot = await service.snapshot();
    if (snapshot.revision !== args.expected_revision) throw Error('Model connections changed. Refresh and retry.');
    const models = endpoint.models.chat.filter(value => value.id !== model);
    if (!models.length && snapshot.preferred_connection_id === args.connection_id) await service.prefer(null,snapshot.revision);
    endpoints = existing.flatMap(value => {
      if (value.id !== id) return [value];
      const capabilities = models.length ? value.capabilities : value.capabilities.filter(value => value !== 'chat');
      return capabilities.length ? [{...value,capabilities,models:{...value.models,chat:models}}] : [];
    });
  }
  await assertOwner();
  await settings.updateSettings({providerSettings:{...config.providerSettings,...selection,customEndpoints:endpoints}});
  await assertOwner();
  const saved = (await settings.getSettings()).providerSettings?.customEndpoints ?? [];
  if (JSON.stringify(saved.map(value => [value.id,value.name,value.endpointUrl,value.models?.chat?.map(model => [model.id,model.displayName])])) !==
      JSON.stringify(endpoints.map(value => [value.id,value.name,value.endpointUrl,value.models?.chat?.map(model => [model.id,model.displayName])]))) throw Error('Custom model persistence could not be verified');
  if (teamCustom && savedCustomId) {
    const current = await teamPoolHost(storage, teamCustom.token, teamCustom.teamId);
    if (!current.pool.canManage || current.deviceId !== teamCustom.deviceId)
      throw Error('Team or administrator changed before sharing the custom model');
    const account = { deviceId: current.deviceId, connectionId: 'local:custom:' + savedCustomId };
    const exists = current.pool.accounts.some(ref => ref.deviceId === account.deviceId && ref.connectionId === account.connectionId);
    const teamPool = exists ? current.pool : await readTeamAccountPool(teamCustom.token, teamCustom.teamId, {
      expectedRevision: teamCustom.pool.revision, accounts: [...teamCustom.pool.accounts, account],
    });
    return { action: 'model_proxy', team_pool: teamPool };
  }
  return {action:'model_proxy',snapshot:await service.snapshot()};
}

// Serialize registry read/modify/write operations to preserve simultaneous UI and agent saves.
let pending: Promise<unknown> = Promise.resolve();
export function manageModelProxy(args: Record<string, any>, context?: Parameters<typeof projectPreferencePrincipal>[1]) {
  // Reads validate their original account independently and do not mutate registry state.
  if (args.action === 'model_proxy_read') return performModelProxy(args, context).then(result => ({...result,action:args.action}));
  const result = pending.then(async () => ({...await performModelProxy(args, context),action:args.action}));
  pending = result.catch(() => undefined);
  return result;
}
