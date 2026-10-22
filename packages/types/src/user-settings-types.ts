import type { ProviderModelSettings } from './generated/tool-schemas';

type Nullable<T> = {
  [K in keyof T]?: T[K] | null;
};

// Provider settings payload with nullable fields so clients can explicitly clear values.
export type NullableProviderModelSettings = Nullable<ProviderModelSettings>;

export type ToolApprovalMode = 'all' | 'read_only' | 'intelligent' | 'none';

export type WakeWordSummonMode = 'voice' | 'text';

// Request shape for /system/user-settings updates.
export interface UpdateUserSettingsRequest {
  preferredUIMode?: 'text' | 'voice';
  enableAnywhereAccess?: boolean;
  remoteAccessDeviceId?: string;
  remoteAccessDeviceName?: string;
  developerModeEnabled?: boolean;
  isDemoComputer?: boolean;
  demoModeEnabled?: boolean;
  toolApprovalMode?: ToolApprovalMode;
  /** @deprecated Proactive Autopilot is retired; legacy responses always return false. */
  proactiveAgentModeEnabled?: boolean;
  proactiveUILearningEnabled?: boolean;
  wakeWordSummonEnabled?: boolean;
  wakeWordSummonMode?: WakeWordSummonMode;
  interactiveLearningEnabled?: boolean;
  interactiveLearningDiarizationEnabled?: boolean;
  agentLearningEnabled?: boolean;
  showHiddenChats?: boolean;
  showEnterpriseExtensionSetup?: boolean;
  biometricToolApprovalEnabled?: boolean;
  speakReasoningEnabled?: boolean;
  voiceBasedApprovalsEnabled?: boolean;
  providerSettings?: NullableProviderModelSettings;
}
