import { Provider } from './provider-types';

// Provider settings payload with nullable fields so clients can explicitly clear values.
export interface NullableProviderModelSettings {
  chatProvider?: Provider | null;
  chatModel?: string | null;
  visionProvider?: Provider | null;
  visionModel?: string | null;
}

// Request shape for /system/user-settings updates.
export interface UpdateUserSettingsRequest {
  enableAnywhereAccess?: boolean;
  providerSettings?: NullableProviderModelSettings;
}
