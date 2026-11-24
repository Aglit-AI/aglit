'use strict';
/** Explicit native setup of the root assistant's selected model connection. */
async function setupComputerUseModel(service, settings, connectionId, provider, modelId) {
  const localOnly = connectionId.startsWith('account:') ||
    connectionId.startsWith('local:') && connectionId !== 'local:aglit-account-pool' &&
    !connectionId.startsWith('local:team-pool:');
  let view = await service.snapshot(undefined, localOnly ? { connectionId } : undefined, { localOnly });
  const connection = view.connections.find(value => value.id === connectionId && value.available);
  if (!connection?.models.length) throw Error('Choose an available model connection');
  const current = (await settings.getSettings()).providerSettings || {};
  const actualProvider = provider && provider !== 'aglit' ? provider : current.chatProvider;
  const choices = connection.models.filter(model => model.provider === actualProvider);
  const model = modelId ? connection.models.find(model => model.id === modelId && (!provider || model.provider === provider)) :
    choices.find(model => model.id === current.chatModel) || choices[0] || connection.models[0];
  if (!model) throw Error('Selected connection does not supply that model');
  if (provider && provider !== 'aglit' && model.provider !== provider) throw Error('Selected connection does not supply that provider');
  view = await service.prefer(connectionId, view.revision);
  if (view.selection.status !== 'selected' || view.selection.connection_id !== connectionId) throw Error('Selected model connection is unavailable');
  await service.assertCurrentOwner();
  await settings.updateSettings({providerSettings:{chatProvider:model.provider,chatModel:model.id,useModelProxy:true}});
  await service.assertCurrentOwner();
  return {connection_id:connectionId,provider:model.provider,model:model.id,useModelProxy:true};
}
module.exports = {setupComputerUseModel};
