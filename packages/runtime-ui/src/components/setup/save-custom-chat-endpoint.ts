import { typedApi } from '../../api/desktop-api';
import { customChatProviderSettings, type CustomEndpointState } from './custom-endpoint-config';

export async function saveCustomChatEndpoint(state: CustomEndpointState, accountSetupOnly = true) {
  const current = await typedApi.get('/system/user-settings');
  const settings = customChatProviderSettings(state, current.settings?.providerSettings?.customEndpoints ?? []);
  await typedApi.put('/system/user-settings', {
    providerSettings: accountSetupOnly ? { customEndpoints: settings.customEndpoints } : settings,
  });
}
