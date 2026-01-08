import type { ProviderModelSettings } from './generated/tool-schemas';

type Nullable<T> = {
  [K in keyof T]?: T[K] | null;
};

// Provider settings payload with nullable fields so clients can explicitly clear values.
export type NullableProviderModelSettings = Nullable<ProviderModelSettings>;

// Request shape for /system/user-settings updates.
export interface UpdateUserSettingsRequest {
  enableAnywhereAccess?: boolean;
  agentModeEnabled?: boolean;
  proactiveAgentModeEnabled?: boolean;
  wakeWordSummonEnabled?: boolean;
  providerSettings?: NullableProviderModelSettings;
}
