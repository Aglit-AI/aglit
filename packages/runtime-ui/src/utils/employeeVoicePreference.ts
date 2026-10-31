import { OPENAI_CODEX_REALTIME_VOICES, type ProviderModelSettings } from '@aglit-ai/types';

/** An empty override restores the existing configured voice; it does not change gender or TTS. */
export function buildEmployeeVoicePreference(
  settings: ProviderModelSettings | null | undefined,
  voice: string
): ProviderModelSettings {
  if (voice !== '' && !OPENAI_CODEX_REALTIME_VOICES.some(supported => supported === voice)) {
    throw new Error('Choose a supported voice.');
  }
  return { ...settings, realtimeVoice: voice };
}