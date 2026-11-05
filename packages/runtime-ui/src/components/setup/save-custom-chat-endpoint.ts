import { typedApi } from '../../api/desktop-api';
import { customChatProviderSettings, type CustomEndpointState } from './custom-endpoint-config';

export async function saveCustomChatEndpoint(state: CustomEndpointState, accountSetupOnly = true) {
  const current = await typedApi.get('/system/user-settings');
  const settings = customChatProviderSettings(state, current.settings?.providerSettings?.customEndpoints ?? []);
  await typedApi.put('/system/settings', {
    providerSettings: accountSetupOnly ? { customEndpoints: settings.customEndpoints } : settings,
  });
  const saved = await typedApi.get('/system/user-settings');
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

