import { normalizeProviderReasoningEffort, type RuntimeApi } from '@aglit-ai/types';
import { resolveCodexDefaultSettings } from '@aglit-ai/runtime-api/provider/codex-config';
import { container } from 'tsyringe';
import type { EmployeeManagementService } from '../agent/employee-management-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import { SystemSettingsService } from '../system-settings-service';
import { prepareSelectedUserModelConnection, hasUserModelConnectionBroker, resolveUserModelConnectionId } from './model-connection-broker';
import { currentModelOwner, userModelConnections } from './user-model-connections';
import { selectedConsumerVoiceConnection } from './consumer-voice-connections';
import { isNativeCodexConnection } from './native-codex-connection';
import { hasCustomerModelCatalog, guestManagedPoolServesModel, readCustomerModelCatalog } from './customer-model-catalog';
import { AGLIT_ACCOUNT_POOL_CONNECTION_ID, aglitAccountPoolConnections } from './aglit-account-pool-connection';
import { validateModelOperation } from '../../routers/model-connections-router';

export async function readAgentModelCatalog(storageManager: FileStorageManager,employeeId:string,options:{useModelProxy?:boolean;connectionId?:string|null;localOnly?:boolean},assertCurrent:()=>Promise<unknown>) {
  await assertCurrent();
  const query = {useModelProxy:options.useModelProxy === undefined ? undefined : String(options.useModelProxy),connectionId:options.connectionId};
  const employeeManagementService = container.resolve<EmployeeManagementService>('EmployeeManagementService');
  const agent = await employeeManagementService.getAgent(employeeId,{skipProviderHydration:true});
  if (!agent) throw Error('Agent unavailable');
  const settings = agent.providerSettings;
  let useModelProxy = false;
  await prepareSelectedUserModelConnection(storageManager);
  let proxyingEnabled = false;
  let accounts: RuntimeApi.ModelConnectionSnapshot['connections'] | undefined;
  let voiceConnectionId: string | null = null;
  let selectedConnectionId: string | null = typeof query.connectionId === 'string'
    ? query.connectionId : settings?.chatEndpointId || null;
  const managedGuest = hasCustomerModelCatalog() && process.env.AGLIT_LOCAL_GUEST === '1';
  const [managedPool] = managedGuest && (!selectedConnectionId || selectedConnectionId === AGLIT_ACCOUNT_POOL_CONNECTION_ID)
    ? await aglitAccountPoolConnections({ userDataPath: storageManager.userDataPath, assertOwner: assertCurrent })
    : [];
  const poolModels = managedPool?.models.map(({ id, name, provider }) => ({ id, name, provider }));
  let catalog = poolModels?.length
    ? { models: poolModels, defaultModel: poolModels.find(model => model.id === settings?.chatModel)?.id ?? poolModels[0].id }
    : hasUserModelConnectionBroker() ? null : await readCustomerModelCatalog(selectedConnectionId ?? undefined);
  proxyingEnabled = Boolean(catalog);
  if (poolModels?.length) {
    selectedConnectionId = AGLIT_ACCOUNT_POOL_CONNECTION_ID;
    useModelProxy = true;
  } else if (hasUserModelConnectionBroker()) {
    const snapshot = await (await userModelConnections(storageManager)).snapshot(undefined, undefined, { localOnly: options.localOnly });
    proxyingEnabled = snapshot.proxying_enabled;
    accounts = snapshot.connections;
    const owner = await currentModelOwner(storageManager);
    voiceConnectionId = await selectedConsumerVoiceConnection(storageManager, owner);
    const eligible = accounts.filter(account => account.available && account.models.length);
    const preferred = eligible.filter(account => !settings?.chatProvider || account.models.some(model => model.provider === settings.chatProvider));
    const requested = selectedConnectionId || preferred.find(account => account.id === snapshot.selection.connection_id)?.id || preferred[0]?.id || snapshot.selection.connection_id;
    const selected = eligible.find(account => account.id === requested || account.id === 'local:custom:' + requested || account.connection_ids?.includes(requested ?? ''));
    selectedConnectionId = selected?.id ?? requested;
    useModelProxy = Boolean(selected && !isNativeCodexConnection(selected, settings?.chatModel));
    const models = [...new Map((selected ? [selected] : eligible).flatMap(account => account.models)
      .map(model => [model.provider + ':' + model.id, { id: model.id, name: model.name, provider: model.provider }])).values()];
    catalog = { models, defaultModel: models.find(model => model.id === settings?.chatModel)?.id ?? models[0]?.id ?? null };
  }
  const provider=settings?.chatProvider??null;
  await assertCurrent();
  const systemSettings = await container.resolve(SystemSettingsService).getSettings();
  await assertCurrent();
  const defaultCodexReasoningEffort = normalizeProviderReasoningEffort(settings?.reasoningEffort)
    ?? normalizeProviderReasoningEffort(systemSettings.providerSettings?.reasoningEffort)
    ?? resolveCodexDefaultSettings(process.env).reasoningEffort;
  return ({success:true,catalog,proxyingEnabled,...(accounts ? {accounts} : {}),settings:{provider,model:settings?.chatModel??null,useModelProxy,connectionId:selectedConnectionId,voiceConnectionId,defaultCodexReasoningEffort}});
}
export async function saveAgentModelSelection(storageManager:FileStorageManager,employeeId:string,input:any,assertCurrent:()=>Promise<unknown>,nativeScope:boolean) {
  validateModelOperation('updateAgentModelSelection',input);
  await assertCurrent();
  const employeeManagementService = container.resolve<EmployeeManagementService>('EmployeeManagementService');
  const agent = await employeeManagementService.getAgent(employeeId, { skipProviderHydration: true });
  if (!agent) throw Error('Agent unavailable');
  const saved = agent.providerSettings;
  const requestedConnection = input.connectionId === null ? undefined : input.connectionId ?? (saved?.chatProvider === input.provider ? saved?.chatEndpointId : undefined);
  await prepareSelectedUserModelConnection(storageManager);
  const managedPool = hasCustomerModelCatalog() && process.env.AGLIT_LOCAL_GUEST === '1'
    && requestedConnection === AGLIT_ACCOUNT_POOL_CONNECTION_ID;
  if (managedPool && !await guestManagedPoolServesModel(storageManager, input.provider, input.model))
    throw Error('Selected model is unavailable for the enrolled team');
  const connectionId = managedPool ? AGLIT_ACCOUNT_POOL_CONNECTION_ID
    : hasUserModelConnectionBroker() ? await resolveUserModelConnectionId(storageManager,input.provider,true,requestedConnection) : undefined;
  const catalog = managedPool ? null : await readCustomerModelCatalog(connectionId);
  if (catalog && !catalog.models.some(model => model.id === input.model && model.provider === input.provider))
    throw Error('Selected account model unavailable');
  if (!catalog && nativeScope && !managedPool) throw Error('Connected account model required');
  await assertCurrent();
  const connection = connectionId && !managedPool
    ? (await (await userModelConnections(storageManager)).snapshot(input.model, { connectionId, provider: input.provider }))
        .connections.find(value => value.id === connectionId)
    : undefined;
  const selection = { chatProvider: input.provider, chatModel: input.model,
    useModelProxy: managedPool || (connection ? !isNativeCodexConnection(connection, input.model) : false),
    chatEndpointId: connectionId ?? requestedConnection ?? '' };
  await employeeManagementService.updateAgent(employeeId, {
    providerSettings: { ...agent.providerSettings, ...selection },
  });
  await assertCurrent();

  const confirmed = await employeeManagementService.getAgent(employeeId,{skipProviderHydration:true});
  await assertCurrent();
  if (Object.entries(selection).some(([key,value]) => (confirmed?.providerSettings as Record<string,unknown> | undefined)?.[key] !== value))
    throw Error('Model selection persistence could not be verified');
  return { success: true, saved_selection: { provider: selection.chatProvider, model: selection.chatModel,
    useModelProxy: selection.useModelProxy, connectionId: selection.chatEndpointId || null } };
}
