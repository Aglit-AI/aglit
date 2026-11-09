import { selectProviderRealtimeVoice, type ProviderModelSettings } from '@aglit-ai/types';

/** Voice uses the employee gender flag. Retain saved team preferences without applying customization. */
export async function resolveTeamRealtimeVoiceSettings(
  settings: ProviderModelSettings | null | undefined,
  _teamId: string | null | undefined,
  _read: (teamId: string) => Promise<{ realtimeVoice: string | null }>
): Promise<ProviderModelSettings | null | undefined> {
  selectProviderRealtimeVoice(settings);
  return settings;
}
