import type { ProviderModelSettings } from './generated/tool-schemas';
type Nullable<T> = {
  [K in keyof T]?: T[K] | null;
};
export type NullableProviderModelSettings = Nullable<ProviderModelSettings>;
export type ToolApprovalMode = 'all' | 'read_only' | 'none';
export interface UpdateUserSettingsRequest {
  enableAnywhereAccess?: boolean;
  toolApprovalMode?: ToolApprovalMode;
  proactiveAgentModeEnabled?: boolean;
  wakeWordSummonEnabled?: boolean;
  interactiveLearningEnabled?: boolean;
  interactiveLearningDiarizationEnabled?: boolean;
  providerSettings?: NullableProviderModelSettings;
}
export {};
