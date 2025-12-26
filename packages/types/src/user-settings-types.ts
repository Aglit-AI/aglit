import { Provider, STTProvider, TTSProvider } from './provider-types';

// Provider settings payload with nullable fields so clients can explicitly clear values.
export interface NullableProviderModelSettings {
  // LLM Provider settings
  chatProvider?: Provider | null;
  chatModel?: string | null;
  visionProvider?: Provider | null;
  visionModel?: string | null;

  // TTS (Text-to-Speech) settings - Kokoro only for now
  ttsProvider?: TTSProvider | null;
  ttsModel?: string | null;
  ttsVoice?: string | null;

  // STT (Speech-to-Text) settings - Local Whisper only for now
  sttProvider?: STTProvider | null;
  sttModel?: string | null;

  // Avatar settings
  avatarModel?: string | null;
}

// Request shape for /system/user-settings updates.
export interface UpdateUserSettingsRequest {
  enableAnywhereAccess?: boolean;
  providerSettings?: NullableProviderModelSettings;
}
