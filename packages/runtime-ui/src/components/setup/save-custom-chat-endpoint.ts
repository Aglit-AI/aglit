import { modelProxyAction } from './model-proxy-action';
import { typedApi } from '../../api/desktop-api';
import { customChatProviderSettings, type CustomEndpointState } from './custom-endpoint-config';

export async function saveCustomChatEndpoint(state: CustomEndpointState, accountSetupOnly = true, assertCurrent?: () => void) {
  assertCurrent?.();
  if (!state.headers.length) {
    await modelProxyAction({model_action:'save',endpoint_url:state.endpointUrl,model_id:state.selectedModelId,
      ...(state.endpointId ? {endpoint_id:state.endpointId} : {}),...(state.providerName ? {name:state.providerName} : {}),select_model:!accountSetupOnly});
    return;
  }
  // Credential entry retains its protected settings transport; endpoint tools never accept secrets.
  const current = await typedApi.get('/system/user-settings');
  const existing = current.settings?.providerSettings?.customEndpoints ?? [];
  const canonicalUrl = (value: string) => new URL(value).href.replace(/\/+$/, '').replace(/\/v1$/, '');
  const previous = state.endpointId ? existing.find(value => value.id === state.endpointId) :
    !state.headers.length ? existing.find(value => !value.headers?.length && canonicalUrl(value.endpointUrl) === canonicalUrl(state.endpointUrl)) : undefined;
  if (!state.endpointId && previous?.models?.chat?.some(value => value.id === state.selectedModelId)) {
    throw new Error('This model is already registered for that endpoint.');
  }
  const mergedModels = new Map<string, CustomEndpointState['models'][number]>((previous?.models?.chat ?? []).map(value => [value.id, {id:value.id,displayName:value.displayName}]));
  for (const value of state.models) mergedModels.set(value.id, value);
  const baseName = previous?.name || state.providerName || new URL(state.endpointUrl).host;
  let name = baseName, suffix = 2;
  const taken = (value: string) => existing.some(endpoint => endpoint.id !== previous?.id && endpoint.name.trim().toLowerCase() === value.trim().toLowerCase());
  while (taken(name)) name = baseName + ' (' + suffix++ + ')';
  const settings = customChatProviderSettings({ ...state, endpointId: previous?.id ?? state.endpointId,
    providerName: name, models: [...mergedModels.values()] }, existing);
  assertCurrent?.();
  await typedApi.put('/system/settings', {
    providerSettings: accountSetupOnly ? { customEndpoints: settings.customEndpoints } : settings,
  });
  assertCurrent?.();
  const saved = await typedApi.get('/system/user-settings');
  assertCurrent?.();
  const expected = settings.customEndpoints?.find(endpoint => endpoint.id === settings.chatEndpointId);
  const actual = saved.settings?.providerSettings?.customEndpoints?.find(endpoint => endpoint.id === settings.chatEndpointId);
  if (!expected || !actual || actual.endpointUrl !== expected.endpointUrl ||
      actual.name !== expected.name ||
      actual.headers?.length !== expected.headers?.length ||
      expected.headers?.some(header => !actual.headers?.some(value => value.name === header.name && value.value === header.value)) ||
      actual.models?.chat?.length !== expected.models?.chat?.length ||
      expected.models?.chat?.some(model => !actual.models?.chat?.some(value => value.id === model.id && value.displayName === model.displayName))) {
    throw new Error('Custom endpoint was not saved. Please try again.');
  }
}

